// ---- Settings -----------------------------------------------------------
function openSettings() {
  hideAlert(qs("#settingsAlert"));
  qs("#setName").value = user?.name || "";
  qs("#setEmail").value = user?.email || "";
  openModal("settingsModal");
}
async function submitName() {
  const new_name = qs("#setName").value.trim();
  const password = qs("#setNamePw").value;
  const res = await apiFetch("/api/user/settings/name", {method: "PATCH", body: JSON.stringify({new_name, password})});
  if (!res) return;
  const d = await res.json();
  if (res && res.ok) {
    qs("#setNamePw").value = "";
    showAlert(qs("#settingsAlert"), "Username updated.", "success");
    loadMe();
  } else showAlert(qs("#settingsAlert"), d.detail || "Failed.");
}
async function submitEmail() {
  const new_email = qs("#setEmail").value.trim();
  const password = qs("#setEmailPw").value;
  const res = await apiFetch("/api/user/settings/email", {method: "PATCH", body: JSON.stringify({new_email, password})});
  if (!res) return;
  const d = await res.json();
  if (res?.ok) { qs("#setEmailPw").value = ""; loadMe(); showAlert(qs("#settingsAlert"), "Email updated.", "success"); }
  else showAlert(qs("#settingsAlert"), d.detail || "Failed.");
}
async function submitPassword() {
  const cur = qs("#setCurPw").value, np = qs("#setNewPw").value, np2 = qs("#setNewPw2").value;
  if (!cur || !np || !np2) { showAlert(qs("#settingsAlert"), "Fill in all password fields."); return; }
  if (np !== np2) { showAlert(qs("#settingsAlert"), "New passwords do not match."); return; }
  const res = await apiFetch("/api/user/settings/password", {method: "PATCH", body: JSON.stringify({current_password: cur, new_password: np, new_password2: np2})});
  if (!res) return;
  const d = await res.json();
  if (res?.ok) { alert("Password updated. Please sign in again."); auth.clear(); }
  else showAlert(qs("#settingsAlert"), d.detail || "Failed.");
}
function deleteAccount() {
  const password = qs("#delPw").value;
  if (!password) { showAlert(qs("#settingsAlert"), "Enter your password."); return; }
  confirmText("Delete your account and all files? This cannot be undone.", async () => {
    const res = await apiFetch("/api/user/settings/delete", {method: "DELETE", body: JSON.stringify({password})});
    if (res && res.ok) auth.logout();
    else { const d = await res.json(); showAlert(qs("#settingsAlert"), d.detail || "Failed."); }
  });
}
