// ---- State ---------------------------------------------------------------
let user = null;
let mode = "drive";
let view = localStorage.getItem("vault_view") || "grid";
let currentFolderId = null;
let breadcrumb = [];
let files = [];
let selected = new Set();
let selectMode = false;
let confirmCallback = null;
let moveAction = "move";
let moveFileId = null;
let shareFileId = null;
let adminTab = "users";
let adminUsers = [];
let storageTargetId = null;
let fileRequest = 0;
let searchTimer = null;
let uploading = false;
let trashDays = 30;
let visibleCount = 120;
let sortedFiles = [];
let sortOrder = localStorage.getItem("vault_sort") || "name";
let previewRequest = 0;
const modalOrigins = new WeakMap();

// ---- Modal helpers ------------------------------------------------------
function activeModal() { return qs("#duplicateDialog[open]") || qs("#confirmModal.open") || qs(".modal-overlay.open"); }

function updateModalInteraction() {
  const active = activeModal();
  qs(".desktop").inert = Boolean(active);
  qsa(".modal-overlay").forEach(overlay => { overlay.inert = overlay !== active; });
}

function openModal(id) {
  const overlay = qs("#" + id);
  const dialog = qs(".modal", overlay);
  if (!overlay.classList.contains("open")) modalOrigins.set(overlay, document.activeElement);
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", qs(".title-text", dialog).textContent);
  dialog.setAttribute("aria-modal", "true");
  overlay.classList.add("open");
  updateModalInteraction();
  qs("vault-window-controls button", dialog)?.focus();
}
function closeModal(id) {
  const overlay = qs("#" + id);
  if (id === "previewModal") stopPreview();
  if (id === "confirmModal") confirmCallback = null;
  qsa('input[type="password"]', overlay).forEach(field => { field.value = ""; });
  overlay.classList.remove("open");
  updateModalInteraction();
  modalOrigins.get(overlay)?.focus();
  modalOrigins.delete(overlay);
}
function closeAllModals() {
  stopPreview();
  confirmCallback = null;
  qsa(".modal-overlay.open").forEach(overlay => {
    qsa('input[type="password"]', overlay).forEach(field => { field.value = ""; });
    overlay.classList.remove("open");
    modalOrigins.delete(overlay);
  });
  updateModalInteraction();
}
function stopPreview() {
  previewRequest++;
  const body = qs("#previewBody");
  if (!body) return;
  const video = body.querySelector("video,audio");
  if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
  body.innerHTML = "";
}
function toggleSidebar(force) {
  const sb = qs("#sidebar");
  const show = force !== undefined ? force : !sb.classList.contains("open");
  sb.classList.toggle("open", show);
  qs("#btnMenu").setAttribute("aria-expanded", String(show));
  qs("#sidebarBackdrop").style.display = show ? "block" : "none";
}

// ---- Boot ---------------------------------------------------------------
async function init() {
  if (!auth.require()) return;
  try {
    await loadMe();
  } catch {
    qs("#statusItems").textContent = "Connection failed";
    qs("#fileList").innerHTML = '<div class="empty"><h3>Could not connect to Vault</h3><button class="win-btn" data-action="reloadPage">Try again</button></div>';
    return;
  }
  if (!user) return;
  bindEvents();
  qs("#sortFiles").value = sortOrder;
  if (!qs("#sortFiles").value) qs("#sortFiles").value = sortOrder = "name";
  updateViewButton();
  if (!history.state?.vault) {
    const entry = {key: String(Date.now()), index: 0, mode: "drive", path: []};
    history.replaceState({vault: entry}, "");
    rememberHistoryEnd(entry);
  }
  showLocation(history.state.vault);
}

async function loadMe() {
  const res = await apiFetch("/api/user/me");
  if (!res) return;
  if (!res.ok) throw new Error();
  user = await res.json();
  qs("#winTitle").textContent = "Vault Drive";
  qs("#statusUser").textContent = user.name + (user.is_admin ? " (Admin)" : "");
  if (user.is_admin) qs("#navAdmin").style.display = "flex";
}

// ---- Loading + rendering ------------------------------------------------
function canBrowseFiles() { return mode === "drive" || mode === "starred"; }

async function loadFiles() {
  const request = ++fileRequest;
  const search = canBrowseFiles() ? qs("#searchInput").value.trim() : "";
  const paths = {
    drive: `/api/file/list${currentFolderId ? `?parent_id=${currentFolderId}` : ""}`,
    starred: "/api/file/starred",
    trash: "/api/file/trash",
    shares: "/api/file/shares"
  };
  const path = search ? `/api/file/search?q=${encodeURIComponent(search)}` : paths[mode];
  if (!path) return;
  try {
    const res = await apiFetch(path);
    if (!res) return;
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (request !== fileRequest) return;
    files = search && mode === "starred" ? data.filter(file => file.is_starred) : data;
    renderFiles();
    if (search) qs("#crumbs").textContent = "Search results";
    else renderBreadcrumb();
    loadStats();
  } catch {
    if (request !== fileRequest) return;
    files = [];
    resetSelection();
    qs("#fileList").innerHTML = '<div class="empty"><h3>Could not load files</h3><button class="win-btn" data-action="loadFiles">Try again</button></div>';
    qs("#statusItems").textContent = "Load failed";
  }
}

function renderBreadcrumb() {
  const crumbs = qs("#crumbs");
  if (mode !== "drive") {
    crumbs.textContent = qs(`.menu-item[data-mode="${mode}"]`).textContent;
    return;
  }
  const path = [{name: "My Drive"}, ...breadcrumb];
  crumbs.innerHTML = path.map((part, index) => {
    const name = escapeHtml(part.name);
    if (index === path.length - 1) return `<strong aria-current="page">${name}</strong>`;
    return `<button class="crumb" data-action="jumpTo" data-value="${index - 1}">${name}</button><span class="crumb-sep" aria-hidden="true">›</span>`;
  }).join("");
}

const names = new Intl.Collator(undefined, {numeric: true, sensitivity: "base"});
function compareFiles(a, b) {
  if (a.is_folder !== b.is_folder) return a.is_folder ? -1 : 1;
  const order = sortOrder;
  const byName = names.compare(a.file_name, b.file_name);
  if (order === "reverse") return -byName;
  if (order === "size" || order === "small") return (order === "size" ? b.file_size - a.file_size : a.file_size - b.file_size) || byName;
  if (order === "newest" || order === "oldest") {
    const byDate = (a.create_date || "").localeCompare(b.create_date || "");
    return (order === "newest" ? -byDate : byDate) || byName;
  }
  return byName;
}

function renderFiles() {
  const list = qs("#fileList");
  qs("#columnSort").hidden = !canBrowseFiles() || view !== "list" || !files.length;
  pageObserver.disconnect();
  list.className = "file-grid";
  list.classList.toggle("list-view", !canBrowseFiles() || view === "list");
  if (mode === "shares") { renderShares(list); return; }
  if (mode === "trash") { renderTrash(list); return; }
  const visibleIds = new Set(files.map(file => file.id));
  for (const id of selected) {
    if (!visibleIds.has(id)) selected.delete(id);
  }
  updateSelectionBar();
  sortedFiles = [...files].sort(compareFiles);
  list.innerHTML = sortedFiles.length ? "" : emptyHtml();
  appendPage(0);
  qs("#statusItems").textContent = `${files.length} item${files.length === 1 ? "" : "s"}`;
}

function appendPage(start) {
  const list = qs("#fileList");
  const html = sortedFiles.slice(start, visibleCount).map(fileItemHtml).join("");
  list.insertAdjacentHTML("beforeend", html);
  if (visibleCount < sortedFiles.length) {
    list.insertAdjacentHTML("beforeend", '<button id="showMore" class="win-btn" data-action="showMore">Show more</button>');
    pageObserver.observe(qs("#showMore"));
  }
}

function fileItemHtml(file) {
  const isList = view === "list";
  const name = escapeHtml(file.file_name);
  const marked = selected.has(file.id);
  const size = file.is_folder ? "Folder" : formatSize(file.file_size);
  const star = file.is_starred ? '<span class="star" aria-label="Starred">★</span>' : "";
  const action = selectMode
    ? `<span class="selection-check" aria-hidden="true">${marked ? "✓" : ""}</span>`
    : `<button class="file-more" aria-label="Actions for ${name}" title="More actions" data-action="openCtx" data-value="${file.id}">•••</button>`;
  return `<div class="file-item ${isList ? "file-row" : "file-tile"}${marked ? " selected" : ""}" data-id="${file.id}" draggable="true">
    <button class="file-open" title="${name}" data-action="onItemClick" data-value="${file.id}" ${selectMode ? `aria-pressed="${marked}"` : ""}>
      <span class="file-thumb">${thumbnail(file, isList)}</span>
      <span class="file-name">${star}${name}</span>
      <span class="file-meta">${size}</span>
      ${isList ? `<span class="file-meta file-date">${formatDate(file.create_date)}</span>` : ""}
    </button>
    ${action}
  </div>`;
}

function renderTrash(list) {
  if (!files.length) { list.innerHTML = emptyHtml(); qs("#statusItems").textContent = "0 items"; return; }
  list.innerHTML = files.map(f => `
    <div class="file-row">
      <div class="file-thumb">${fileIcon(f, 18)}</div>
      <div class="file-name">${escapeHtml(f.file_name)}</div>
      <div class="file-meta">${f.is_folder ? "Folder" : formatSize(f.file_size)}</div>
      <div class="file-meta">${formatDate(f.deleted_at || f.create_date)}</div>
      <div class="file-row-actions">
        <button class="win-btn win-btn-sm" data-action="restoreFile" data-value="${f.id}">Restore</button>
        <button class="win-btn win-btn-sm win-btn-danger" data-action="permanentDelete" data-value="${f.id}">Delete</button>
      </div>
    </div>`).join("");
  qs("#statusItems").textContent = `${files.length} item${files.length === 1 ? "" : "s"}`;
}

function renderShares(list) {
  if (!files.length) { list.innerHTML = emptyHtml(); qs("#statusItems").textContent = "0 links"; return; }
  list.innerHTML = files.map(s => `
    <div class="file-row">
      <div class="file-thumb">LINK</div>
      <div class="file-name">/shared/${escapeHtml(s.token.slice(0, 10))}…</div>
      <div class="file-meta">${new Date(s.expire_at) < new Date() ? "Expired" : "Expires"} ${formatDate(s.expire_at)}</div>
      <div class="file-meta"></div>
      <div class="file-row-actions">
        <button class="win-btn win-btn-sm" data-action="copyShare" data-text="${escapeHtml(s.token)}">Copy</button>
        <button class="win-btn win-btn-sm" data-action="openShared" data-text="${escapeHtml(s.token)}">Open</button>
        <button class="win-btn win-btn-sm win-btn-danger" data-action="revokeShare" data-text="${escapeHtml(s.token)}">Revoke</button>
      </div>
    </div>`).join("");
  qs("#statusItems").textContent = `${files.length} link${files.length === 1 ? "" : "s"}`;
}

function emptyHtml() {
  if (canBrowseFiles() && qs("#searchInput").value.trim()) {
    return '<div class="empty"><h3>No matching files</h3><p>Try a different search.</p></div>';
  }
  const map = {
    drive: ["This folder is empty", "Upload files or create a new folder"],
    starred: ["No starred files", "Star files to find them quickly"],
    trash: ["Trash is empty", `Deleted files are kept for ${trashDays} days`],
    shares: ["No shared links", "Share a file to generate a link"]
  };
  const [h, p] = map[mode] || map.drive;
  if (mode === "drive") {
      return `<div class="empty">
      <h3>${h}</h3><p>Drop files here or choose them from your device.</p>
      <button class="win-btn" data-action="openUpload">Choose files</button></div>`;
  }
  return `<div class="empty"><h3>${h}</h3><p>${p}</p></div>`;
}

function updateViewButton() {
  const button = qs("#btnView");
  const nextView = view === "grid" ? "list" : "grid";
  button.title = nextView === "list" ? "List View" : "Grid View";
  button.setAttribute("aria-label", button.title);
  qs(".toolbar-icon", button).className = `toolbar-icon toolbar-icon--${nextView}`;
}

function toggleView() {
  view = view === "grid" ? "list" : "grid";
  localStorage.setItem("vault_view", view);
  updateViewButton();
  if (mode !== "admin") renderFiles();
}

// ---- Stats --------------------------------------------------------------
async function loadStats() {
  try {
    const res = await apiFetch("/api/file/stats");
    if (!res?.ok) return;
    const s = await res.json();
    trashDays = s.trash_days || 30;
    qs("#sidebar").classList.toggle("has-trash", s.trash_count > 0);
    if (mode === "trash" && !files.length && qs("#fileList .empty p")) qs("#fileList").innerHTML = emptyHtml();
    const limit = s.storage_limit;
    qs(".storage-bar").hidden = !limit;
    if (limit) qs("#storageBarFill").style.width = Math.min(100, s.total_size / limit * 100) + "%";
    qs("#storageText").textContent = limit ? `${formatSize(s.total_size)} / ${formatSize(limit)}` : `${formatSize(s.total_size)} used`;
  } catch {
    qs("#storageText").textContent = "Storage unavailable";
    qs(".storage-bar").hidden = true;
  }
}

function onSearchInput() {
  clearTimeout(searchTimer);
  fileRequest++;
  resetSelection();
  files = [];
  visibleCount = 120;
  qs("#fileList").textContent = "Searching...";
  qs("#statusItems").textContent = "Searching...";
  qs("#content").scrollTop = 0;
  searchTimer = setTimeout(loadFiles, 250);
}

// ---- Events -------------------------------------------------------------
function bindWallpaper() {
  const picker = qs("#wallpaperFile"), menu = qs("#wallpaper");
  const key = "vault_wallpaper_" + user.id;
  const apply = () => {
    const picture = localStorage.getItem(key);
    qs('option[value="custom"]', menu).disabled = !picture;
    if (menu.value === "custom" && !picture) menu.value = "clouds";
    document.body.style.backgroundImage = menu.value === "custom" ? 'url("' + picture + '")' : "";
  };
  menu.addEventListener("change", apply);
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 1048576) {
      return toast("Choose a PNG, JPEG or WebP up to 1 MB.", "error");
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        localStorage.setItem(key, reader.result);
        menu.value = "custom";
        menu.dispatchEvent(new Event("change"));
      } catch { toast("Browser storage is full.", "error"); }
    };
    reader.readAsDataURL(file);
  };
  apply();
}

function bindEvents() {
  bindDesktop();
  bindWallpaper();
  qs("#folderInput").onchange = e => { uploadFiles(e.target.files); e.target.value = ""; };
  qs("#btnMenu").addEventListener("click", () => toggleSidebar());
  qs("#btnBack").addEventListener("click", () => history.back());
  qs("#btnForward").addEventListener("click", () => history.forward());
  window.addEventListener("popstate", event => {
    if (event.state?.vault) showLocation(event.state.vault);
  });
  window.addEventListener("pageshow", () => {
    if (auth.require() && history.state?.vault) updateHistoryButtons();
  });
  qs("#btnSignOut").addEventListener("click", () => auth.logout());
  qs("#btnNewFolder").addEventListener("click", openNewFolder);
  qs("#btnUpload").addEventListener("click", openUpload);
  qs("#uploadDismiss").addEventListener("click", () => {
    qs("#uploadStatus").hidden = true;
    qs("#uploadRetry").onclick = null;
    qs("#uploadErrors").replaceChildren();
  });
  qs("#sortFiles").addEventListener("change", event => {
    sortOrder = event.target.value;
    localStorage.setItem("vault_sort", sortOrder);
    renderFiles();
  });
  qs("#btnSelectAll").addEventListener("click", () => {
    selected = selected.size === files.length ? new Set() : new Set(files.map(file => file.id));
    renderFiles();
  });
  qs("#btnSelect").addEventListener("click", () => { if (selectMode) exitSelectMode(); else enterSelectMode(); });
  qs("#btnBatchDownload").addEventListener("click", batchDownloadSelected);
  qs("#btnEmptyTrash").addEventListener("click", emptyTrash);
  qs("#btnView").addEventListener("click", toggleView);
  qs("#btnRefresh").addEventListener("click", () => {
    clearTimeout(searchTimer);
    if (mode === "admin") renderAdmin();
    else loadFiles();
  });
  qs("#searchInput").addEventListener("input", onSearchInput);
  qs("#fileInput").addEventListener("change", e => { uploadFiles(e.target.files); e.target.value = ""; });

  qsa(".menu-item[data-mode]").forEach(b => b.addEventListener("click", () => {
    const m = b.dataset.mode;
    toggleSidebar(false);
    if (m === "settings") openSettings();
    else navigate(m);
  }));

  const dz = qs("#dropZone");
  let dragDepth = 0;
  const isFileDrag = event => event.dataTransfer?.types.includes("Files");
  window.addEventListener("dragenter", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (mode !== "drive" || activeModal()) return;
    qs("#dropTarget").textContent = breadcrumb.at(-1)?.name || "My Drive";
    if (dz.style.display === "none") dragDepth = 0;
    dragDepth++;
    dz.style.display = "flex";
  });
  window.addEventListener("dragleave", () => {
    if (dragDepth > 0 && --dragDepth === 0) dz.style.display = "none";
  });
  window.addEventListener("dragover", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = mode === "drive" && !activeModal() ? "copy" : "none";
  });
  window.addEventListener("drop", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    dz.style.display = "none";
    if (mode !== "drive" || activeModal()) return;
    if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      toast("Use Upload folder next to Upload to keep the folder structure.");
      return;
    }
    uploadFiles(event.dataTransfer.files);
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || qs("#duplicateDialog").open) return;
    closeCtx();
    const overlay = activeModal();
    if (overlay) closeModal(overlay.id);
    else if (selectMode) exitSelectMode();
    else toggleSidebar(false);
  });
}

document.addEventListener("vault-window-close", event => {
  closeModal(event.target.closest(".modal-overlay").id);
});
function copyCurrent() {
  navigator.clipboard.writeText(qs("#shareUrl").value)
    .then(() => toast("Link copied.", "success"))
    .catch(() => { qs("#shareUrl").select(); toast("Select Copy to copy the link.", "error"); });
}

// Only explicitly registered controls can dispatch actions.
const controls = new Map(Object.entries({
  openBatchMove, batchDeleteSelected, toggleSidebar, openFolderUpload, closeModal, submitNewFolder,
  submitRename, submitMove, copyCurrent, submitShare, confirmAction, submitName, submitEmail,
  submitPassword, deleteAccount, submitStorageLimit, reloadPage: () => location.reload(),
  loadFiles, jumpTo, showMore, onItemClick, restoreFile, permanentDelete, copyShare, openShared,
  revokeShare, openUpload, setAdminTab, saveRetention, openStorageModal, adminDormantUnlock,
  adminUnlock, adminLock, adminDeleteUser, approveRequest, rejectRequest, removeLink
}));

qs("#shareUrl").onfocus = event => event.target.select();
document.addEventListener("click", event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const {action, value, text} = button.dataset;
  if (action === "openCtx") return openCtx(event, Number(value), button);
  const arg = text ?? (value === "true" || value === "false" ? value === "true" : Number(value));
  const fn = controls.get(action);
  if (fn) value == null && text == null ? fn() : fn(arg);
});
qs("#fileList").addEventListener("contextmenu", event => {
  const row = event.target.closest(".file-item");
  if (row) openCtx(event, Number(row.dataset.id), row);
});
qs("#fileList").addEventListener("error", event => {
  if (event.target.matches(".photo")) {
    event.target.classList.remove("photo");
    event.target.src = "icon/image.png";
  }
}, true);
init();
