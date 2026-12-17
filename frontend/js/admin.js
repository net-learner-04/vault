// ---- Admin --------------------------------------------------------------
async function renderAdmin() {
  qs("#crumbs").textContent = "Admin Console";
  const list = qs("#fileList");
  list.className = "";
  list.innerHTML = `
    <div class="win-tabs">
      <button class="win-tab ${adminTab === "users" ? "active" : ""}" data-action="setAdminTab" data-text="users">Users</button>
      <button class="win-tab ${adminTab === "requests" ? "active" : ""}" data-action="setAdminTab" data-text="requests">Account Requests</button>
      <button class="win-tab ${adminTab === "activity" ? "active" : ""}" data-action="setAdminTab" data-text="activity">Activity</button>
      <button class="win-tab ${adminTab === "links" ? "active" : ""}" data-action="setAdminTab" data-text="links">Links</button>
    </div>
    <div id="adminBody"></div>`;
  qs("#statusItems").textContent = "Admin";
  if (adminTab === "users") loadUsers(); else if (adminTab === "requests") loadRequests(); else loadLog(adminTab);
}
function setAdminTab(t) { adminTab = t; renderAdmin(); }

async function loadUsers() {
  const body = qs("#adminBody");
  const [usersRes, cfgRes] = await Promise.all([apiFetch("/api/admin/users"), apiFetch("/api/admin/config")]);
  if (!usersRes?.ok || !body?.isConnected) return;
  const users = await usersRes.json();
  const cfg = cfgRes?.ok ? await cfgRes.json() : {max_account: 0};
  if (!body.isConnected) return;
  adminUsers = users;
  const slots = Math.max(0, cfg.max_account - users.filter(u => !u.is_admin).length);
  body.innerHTML = `
    <div style="margin-bottom:10px;font-size:12px;">${slots} of ${cfg.max_account} member slots available</div>
    <div class="health">Online · ${formatSize(cfg.free)} free of ${formatSize(cfg.capacity)}
      <label>Trash retention <input class="win-input" type="number" id="days" min="1" max="3650" value="${cfg.trash_days}"/> days</label>
      <button class="win-btn" data-action="saveRetention">Apply</button>
    </div>
    <div class="win-table-wrap"><table class="win-table">
      <thead><tr><th>User</th><th>Email</th><th>Storage</th><th>Role</th><th>Status</th><th>Last login</th><th>Actions</th></tr></thead>
      <tbody>${users.map(u => adminUserRow(u)).join("")}</tbody>
    </table></div>`;
}

function adminUserRow(u) {
  const self = u.name === user?.name;
  let status = `<span class="badge badge-active">Active</span>`;
  if (u.is_dormant) status = `<span class="badge badge-dormant">Dormant</span>`;
  if (u.locked_until && new Date(u.locked_until) > new Date()) status = `<span class="badge badge-locked">Locked</span>`;
  const role = u.is_admin ? `<span class="badge badge-admin">Admin</span>` : `<span class="badge badge-member">Member</span>`;
  const actions = [];
  actions.push(`<button class="win-btn win-btn-sm" data-action="openStorageModal" data-value="${u.id}">Limit</button>`);
  if (!u.is_admin && !self) {
    if (u.is_dormant) actions.push(`<button class="win-btn win-btn-sm" data-action="adminDormantUnlock" data-value="${u.id}">Reactivate</button>`);
    else if (u.locked_until && new Date(u.locked_until) > new Date()) actions.push(`<button class="win-btn win-btn-sm" data-action="adminUnlock" data-value="${u.id}">Unlock</button>`);
    else actions.push(`<button class="win-btn win-btn-sm" data-action="adminLock" data-value="${u.id}">Lock</button>`);
    actions.push(`<button class="win-btn win-btn-sm win-btn-danger" data-action="adminDeleteUser" data-value="${u.id}">Delete</button>`);
  }
  return `<tr>
    <td>${escapeHtml(u.name)}</td>
    <td>${escapeHtml(u.email || "")}</td>
    <td>${formatSize(u.used_bytes)} / ${u.storage_limit ? formatSize(u.storage_limit) : "Unlimited"}</td>
    <td>${role}</td>
    <td>${status}</td>
    <td>${formatDateTime(u.last_login)}</td>
    <td><div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;">${actions.join("")}</div></td>
  </tr>`;
}

async function loadRequests() {
  const body = qs("#adminBody");
  const res = await apiFetch("/api/admin/requests");
  if (!res?.ok || !body.isConnected) return;
  const reqs = await res.json();
  if (!reqs.length) { body.innerHTML = `<div class="empty"><h3>No pending requests</h3><p>New account requests will appear here.</p></div>`; return; }
  body.innerHTML = reqs.map(r => `
    <div class="win-window" style="margin-bottom:8px;">
      <div class="modal-body" style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap;">
        <div style="flex:1;min-width:200px;">
          <div style="font-weight:bold;">${escapeHtml(r.name)}</div>
          <div style="font-size:11px;color:var(--text-dim);">${escapeHtml(r.email)}</div>
          ${r.message ? `<div style="font-size:11px;margin-top:4px;padding:4px;background:#fff;box-shadow:inset -1px -1px 0 #fff, inset 1px 1px 0 #808080;">${escapeHtml(r.message)}</div>` : ""}
        </div>
        <div style="display:flex;gap:6px;">
          <button class="win-btn win-btn-sm" data-action="approveRequest" data-value="${r.id}">Approve</button>
          <button class="win-btn win-btn-sm win-btn-danger" data-action="rejectRequest" data-value="${r.id}">Reject</button>
        </div>
      </div>
    </div>`).join("");
}

async function approveRequest(id) {
  const res = await apiFetch(`/api/admin/requests/${id}/approve`, {method: "POST"});
  if (res && res.ok) { toast("Account approved.", "success"); loadRequests(); }
  else { const d = await res.json(); toast(d.detail || "Failed.", "error"); }
}
async function rejectRequest(id) {
  const res = await apiFetch(`/api/admin/requests/${id}/reject`, {method: "DELETE"});
  if (res && res.ok) { toast("Request rejected.", "success"); loadRequests(); }
}
async function adminLock(id) { await apiFetch(`/api/admin/users/${id}/lock`, {method: "PATCH"}); loadUsers(); }
async function adminUnlock(id) { await apiFetch(`/api/admin/users/${id}/unlock`, {method: "PATCH"}); loadUsers(); }
async function adminDormantUnlock(id) { await apiFetch(`/api/admin/users/${id}/dormant-unlock`, {method: "PATCH"}); loadUsers(); }
function adminDeleteUser(id) {
  const target = adminUsers.find(member => member.id === id);
  if (!target) return;
  confirmText(`Delete user "${target.name}" and all their files?`, async () => {
    const res = await apiFetch(`/api/admin/users/${id}`, {method: "DELETE"});
    if (res && res.ok) { toast("User deleted.", "success"); loadUsers(); }
  });
}
function openStorageModal(id) {
  const target = adminUsers.find(member => member.id === id);
  if (!target) return;
  storageTargetId = id;
  qs("#storageTargetName").textContent = `Set storage limit for "${target.name}"`;
  qs("#storageLimitInput").value = target.storage_limit ? target.storage_limit / 1073741824 : "";
  qs("#uploadLimitInput").value = target.upload_limit ? target.upload_limit / 1073741824 : "";
  hideAlert(qs("#storageAlert"));
  openModal("storageModal");
}
async function submitStorageLimit() {
  const val = qs("#storageLimitInput").value.trim();
  const limitGb = val === "" ? null : Number(val);
  if (limitGb !== null && (!Number.isFinite(limitGb) || limitGb <= 0 || limitGb >= 2 ** 33)) {
    showAlert(qs("#storageAlert"), "Enter a valid number of GB."); return;
  }
  const values = new URLSearchParams();
  if (limitGb !== null) values.set("limit_gb", limitGb);
  const upload = qs("#uploadLimitInput").value;
  if (upload) values.set("upload_gb", upload);
  const params = "?" + values;
  const res = await apiFetch(`/api/admin/users/${storageTargetId}/storage-limit${params}`, {method: "PATCH"});
  if (!res) return;
  if (res.ok) { closeModal("storageModal"); toast("Storage limit updated.", "success"); loadUsers(); }
  else showAlert(qs("#storageAlert"), await responseMessage(res, "Could not update the storage limit."));
}


async function saveRetention() {
  const days = Number(qs("#days").value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return toast("Enter 1–3650 days.", "error");
  confirmText("Apply a " + days + "-day retention period to all users? Older trash will be permanently deleted during cleanup.", async () => {
    const res = await apiFetch("/api/admin/retention?days=" + days, {method:"PATCH"});
    if (res?.ok) { trashDays = days; toast("Retention saved.", "success"); }
  });
}

async function loadLog(tab) {
  const body = qs("#adminBody");
  const res = await apiFetch("/api/admin/" + tab);
  if (!res?.ok || !body.isConnected) return;
  const rows = await res.json();
  body.innerHTML = rows.map(row => tab === "activity"
    ? `<div class="log-line">${formatDateTime(row.created)} · ${escapeHtml(row.actor)} · ${escapeHtml(row.action)}</div>`
    : `<div class="log-line">${escapeHtml(row.name)} · Link #${row.id} · ${new Date(row.expire_at) < new Date() ? "Expired" : "Expires"} ${formatDateTime(row.expire_at)}
      <button class="win-btn" data-action="removeLink" data-value="${row.id}">Revoke</button></div>`).join("") || "No entries.";
}

function removeLink(id) {
  confirmText("Revoke this link?", async () => {
    const res = await apiFetch("/api/admin/links/" + id, {method: "DELETE"});
    if (res?.ok && mode === "admin" && adminTab === "links") loadLog("links");
  });
}
