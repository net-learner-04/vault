// ---- Selection ----------------------------------------------------------
function resetSelection() {
  selectMode = false;
  selected.clear();
  qs("#btnSelect").textContent = "Select";
  qs("#btnSelect").setAttribute("aria-pressed", "false");
  qs("#selectionBar").hidden = true;
}

function enterSelectMode() {
  selectMode = true;
  qs("#btnSelect").textContent = "Done";
  qs("#btnSelect").setAttribute("aria-pressed", "true");
  renderFiles();
}

function exitSelectMode() {
  resetSelection();
  renderFiles();
}

function onItemClick(id) {
  if (!selectMode) { openFile(id); return; }
  const marked = !selected.has(id);
  if (marked) selected.add(id);
  else selected.delete(id);
  const item = qs(`.file-item[data-id="${id}"]`);
  item.classList.toggle("selected", marked);
  qs(".file-open", item).setAttribute("aria-pressed", String(marked));
  qs(".selection-check", item).textContent = marked ? "✓" : "";
  updateSelectionBar();
}

function updateSelectionBar() {
  qs("#selectionBar").hidden = !selectMode;
  const bytes = files.reduce((sum, file) => selected.has(file.id) ? sum + file.file_size : sum, 0);
  qs("#selCount").textContent = `${selected.size} of ${files.length} selected · ${formatSize(bytes)}` + (files.some(file => file.is_folder && selected.has(file.id)) ? " (files only)" : "");
  qs("#btnSelectAll").textContent = selected.size && selected.size === files.length ? "Clear all" : "Select all";
  qs("#btnSelectAll").disabled = !files.length;
  qs("#btnBatchMove").disabled = !selected.size;
  qs("#btnBatchDelete").disabled = !selected.size;
  qs("#btnBatchDownload").disabled = !selected.size;
}

function batchDownloadSelected() {
  if (!selected.size) return;
  const form = document.createElement("form");
  form.method = "post";
  form.action = "/api/file/selection.zip";
  for (const id of selected) {
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = "file_ids";
    field.value = id;
    form.appendChild(field);
  }
  document.body.appendChild(form);
  form.submit();
  form.remove();
}

async function batchDeleteSelected() {
  const ids = Array.from(selected);
  if (!ids.length) return;
  confirmText(`Delete ${ids.length} item(s)?`, async () => {
    const res = await apiFetch("/api/file/batch-delete", {method: "DELETE", body: JSON.stringify({file_ids: ids})});
    if (res && res.ok) { toast("Moved to trash.", "success"); exitSelectMode(); loadFiles(); }
  });
}
async function openBatchMove() {
  moveAction = "batch-move";
  qs("#moveTitle").textContent = "Move selected";
  qs("#moveSubmitBtn").textContent = "Move Here";
  hideAlert(qs("#moveAlert"));
  await loadFolderOptions();
  openModal("moveModal");
}

// ---- Context menu -------------------------------------------------------
let renameFileId = null;

function buildCtxMenu() {
  let menu = qs("#ctxMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "ctxMenu";
    menu.className = "win-window";
    menu.style.cssText = "position:fixed;z-index:850;min-width:170px;padding:3px;display:none;";
    document.body.appendChild(menu);
  }
  return menu;
}

function openCtx(e, id, source) {
  e.preventDefault();
  e.stopPropagation();
  if (selectMode) return;
  const ctxFile = files.find(x => x.id === id);
  if (!ctxFile) return;
  const items = [
    {label: "Open", act: () => openFile(id)},
    {label: "Download", act: () => { window.location.href = ctxFile.is_folder ? folderZipUrl(id) : downloadUrl(id); }},
    {label: ctxFile.is_starred ? "Unstar" : "Star", act: () => toggleStar(id)},
    {label: "Rename", act: () => openRename(id)},
  ];
  if (!ctxFile.is_folder) items.push({label: "Share", act: () => openShare(id)});
  items.push({label: "Move", act: () => openMove(id)});
  items.push({label: "Copy", act: () => openCopy(id)});
  items.push({label: "Properties", act: () => showProperties(ctxFile)});
  items.push({label: "Delete", act: () => deleteItem(id), danger: true});

  const menu = buildCtxMenu();
  menu.innerHTML = items.map(it => `<button class="menu-item" style="${it.danger ? "color:var(--danger);" : ""}">${it.label}</button>`).join("");
  menu.style.display = "block";
  const anchor = source.getBoundingClientRect();
  const x = e.type === "click" ? anchor.right - menu.offsetWidth : e.clientX;
  const y = e.type === "click" ? anchor.bottom : e.clientY;
  menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + "px";
  menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + "px";
  qs("button", menu).focus();
  qsa(".menu-item", menu).forEach((b, i) => b.addEventListener("click", () => { closeCtx(); items[i].act(); }));
  setTimeout(() => document.addEventListener("click", closeCtx, {once: true}), 0);
}
function closeCtx() { const m = qs("#ctxMenu"); if (m) m.style.display = "none"; }

// ---- New folder / rename ------------------------------------------------
function openNewFolder() {
  hideAlert(qs("#newFolderAlert"));
  qs("#newFolderName").value = "";
  openModal("newFolderModal");
  setTimeout(() => qs("#newFolderName").focus(), 50);
}
async function submitNewFolder() {
  const name = qs("#newFolderName").value.trim();
  if (!name) { showAlert(qs("#newFolderAlert"), "Enter a folder name."); return; }
  const res = await apiFetch("/api/file/folder", {method: "POST", body: JSON.stringify({folder_name: name, parent_id: currentFolderId})});
  if (res && res.ok) { closeModal("newFolderModal"); toast("Folder created.", "success"); loadFiles(); }
  else if (res) { const d = await res.json().catch(() => ({})); showAlert(qs("#newFolderAlert"), d.detail || "Failed."); }
}

function openRename(id) {
  const f = files.find(x => x.id === id);
  if (!f) return;
  hideAlert(qs("#renameAlert"));
  qs("#renameName").value = f.file_name;
  renameFileId = id;
  openModal("renameModal");
  setTimeout(() => qs("#renameName").select(), 50);
}
async function submitRename() {
  const name = qs("#renameName").value.trim();
  if (!name) { showAlert(qs("#renameAlert"), "Enter a name."); return; }
  const res = await apiFetch(`/api/file/rename/${renameFileId}`, {method: "PATCH", body: JSON.stringify({new_name: name})});
  if (res && res.ok) { closeModal("renameModal"); toast("Renamed.", "success"); loadFiles(); }
  else if (res) { const d = await res.json().catch(() => ({})); showAlert(qs("#renameAlert"), d.detail || "Failed."); }
}

// ---- Star / delete ------------------------------------------------------
async function toggleStar(id) {
  const res = await apiFetch(`/api/file/star/${id}`, {method: "PATCH"});
  if (!res?.ok) return;
  const item = files.find(file => file.id === id);
  if (!item || !canBrowseFiles()) return;
  item.is_starred = (await res.json()).is_starred;
  if (mode === "starred" && !item.is_starred) files = files.filter(file => file !== item);
  renderFiles();
}
function deleteItem(id) {
  const f = files.find(x => x.id === id);
  confirmText(`Delete "${f ? f.file_name : "item"}"?`, async () => {
    const res = await apiFetch(`/api/file/delete/${id}`, {method: "DELETE"});
    if (res && res.ok) { toast("Moved to trash.", "success"); loadFiles(); }
  });
}
function restoreFile(id) {
  apiFetch(`/api/file/trash/restore/${id}`, {method: "PATCH"}).then(res => { if (res && res.ok) { toast("Restored.", "success"); loadFiles(); } });
}
function permanentDelete(id) {
  confirmText("Permanently delete this item? This cannot be undone.", async () => {
    const res = await apiFetch(`/api/file/trash/permanent/${id}`, {method: "DELETE"});
    if (res && res.ok) { toast("Deleted.", "success"); loadFiles(); }
  });
}
function emptyTrash() {
  confirmText("Permanently delete everything in the trash?", async () => {
    const res = await apiFetch("/api/file/trash/empty", {method: "DELETE"});
    if (res && res.ok) { toast("Trash emptied.", "success"); loadFiles(); }
  });
}

function confirmText(text, cb) {
  qs("#confirmText").textContent = text;
  confirmCallback = cb;
  openModal("confirmModal");
}
function confirmAction() {
  const cb = confirmCallback;
  closeModal("confirmModal");
  if (cb) cb();
}

// ---- Move / copy --------------------------------------------------------
async function openMove(id) {
  moveAction = "move"; moveFileId = id;
  qs("#moveTitle").textContent = "Move";
  qs("#moveSubmitBtn").textContent = "Move Here";
  hideAlert(qs("#moveAlert"));
  await loadFolderOptions();
  openModal("moveModal");
}
async function openCopy(id) {
  moveAction = "copy"; moveFileId = id;
  qs("#moveTitle").textContent = "Copy";
  qs("#moveSubmitBtn").textContent = "Copy Here";
  hideAlert(qs("#moveAlert"));
  await loadFolderOptions();
  openModal("moveModal");
}
async function loadFolderOptions() {
  const sel = qs("#moveTarget");
  const res = await apiFetch("/api/file/folders");
  const folders = res?.ok ? await res.json() : [];
  const byParent = {};
  folders.forEach(f => { (byParent[f.parent_id] = byParent[f.parent_id] || []).push(f); });
  const opts = [];
  (function walk(parentId, depth) {
    (byParent[parentId] || []).forEach(f => {
      opts.push(`<option value="${f.id}">${"&nbsp;&nbsp;".repeat(depth)}${escapeHtml(f.file_name)}</option>`);
      walk(f.id, depth + 1);
    });
  })(null, 0);
  sel.innerHTML = `<option value="">My Drive (root)</option>` + opts.join("");
}
async function submitMove() {
  const button = qs("#moveSubmitBtn");
  const alert = qs("#moveAlert");
  if (button.disabled) return;
  const target = qs("#moveTarget").value;
  const action = moveAction;
  const batch = action === "batch-move";
  const body = {
    ...(batch ? {file_ids: Array.from(selected)} : {file_id: moveFileId}),
    new_parent_id: target === "" ? null : Number(target)
  };
  const fallback = action === "copy" ? "Could not copy the item." : "Could not move the selection.";
  button.disabled = true;
  hideAlert(alert);
  try {
    const res = await apiFetch(`/api/file/${action}`, {
      method: action === "copy" ? "POST" : "PATCH",
      body: JSON.stringify(body)
    });
    if (!res) return;
    if (!res.ok) {
      showAlert(alert, await responseMessage(res, fallback));
      return;
    }
    closeModal("moveModal");
    toast(action === "copy" ? "Copied." : "Moved.", "success");
    if (batch) exitSelectMode();
    loadFiles();
  } catch {
    showAlert(alert, fallback);
  } finally {
    button.disabled = false;
  }
}

// ---- Share --------------------------------------------------------------
function openShare(id) {
  shareFileId = id;
  hideAlert(qs("#shareAlert"));
  qs("#shareResult").style.display = "none";
  qs("#shareExpire").value = "24";
  qs("#shareCreateBtn").style.display = "";
  openModal("shareModal");
}
async function submitShare() {
  const hours = Number(qs("#shareExpire").value);
  const res = await apiFetch("/api/file/share", {method: "POST", body: JSON.stringify({file_id: shareFileId, expire_hours: hours})});
  if (!res) return;
  const d = await res.json();
  if (res && res.ok) {
    qs("#shareCreateBtn").style.display = "none";
    qs("#shareResult").style.display = "block";
    qs("#shareUrl").value = `${API}${d.url}`;
  } else {
    showAlert(qs("#shareAlert"), d.detail || "Failed.");
  }
}
function copyShare(token) {
  navigator.clipboard.writeText(`${API}/api/file/shared/${token}`).then(() => toast("Link copied.", "success"));
}
function openShared(token) { window.open(`${API}/api/file/shared/${token}`, "_blank"); }
async function revokeShare(token) {
  const res = await apiFetch(`/api/file/share/${token}`, {method: "DELETE"});
  if (res && res.ok) { toast("Link revoked.", "success"); loadFiles(); }
}
