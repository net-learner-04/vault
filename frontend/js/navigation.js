// ---- Navigation ---------------------------------------------------------
function rememberHistoryEnd(entry) {
  sessionStorage.setItem("vault_history_end", `${entry.key}:${entry.index}`);
}

function updateHistoryButtons() {
  const entry = history.state.vault;
  const [key, end] = (sessionStorage.getItem("vault_history_end") || "").split(":");
  qs("#btnBack").disabled = entry.index === 0;
  qs("#btnForward").disabled = entry.key !== key || entry.index >= Number(end);
}

function showLocation(entry) {
  fileRequest++;
  clearTimeout(searchTimer);
  qs("#searchInput").value = "";
  closeCtx();
  closeAllModals();
  toggleSidebar(false);
  resetSelection();
  mode = entry.mode === "admin" && !user.is_admin ? "drive" : entry.mode;
  breadcrumb = entry.path;
  currentFolderId = breadcrumb.at(-1)?.id ?? null;
  files = [];
  visibleCount = 120;
  pageObserver.disconnect();
  qs("#columnSort").hidden = true;
  qs("#btnPaste").hidden = !clipboardItems || mode !== "drive";
  updateHistoryButtons();
  qsa(".menu-item[data-mode]").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  qs("#btnNewFolder").hidden = mode !== "drive";
  qs("#btnUpload").hidden = mode !== "drive";
  qs("#searchBar").hidden = !canBrowseFiles();
  qs("#btnSelect").hidden = !canBrowseFiles();
  qs("#viewTools").hidden = !canBrowseFiles();
  const searchLabel = mode === "starred" ? "Search Starred" : "Search My Drive";
  qs("#searchInput").placeholder = searchLabel;
  qs("#searchInput").setAttribute("aria-label", searchLabel);
  qs("#content").scrollTop = 0;
  qs("#btnEmptyTrash").hidden = mode !== "trash";
  qs("#dropZone").style.display = "none";
  if (mode === "admin") {
    loadStats();
    renderAdmin();
  } else {
    renderBreadcrumb();
    qs("#fileList").textContent = "Loading...";
    qs("#statusItems").textContent = "Loading...";
    loadFiles();
  }
}

function navigate(nextMode, path = []) {
  const current = history.state.vault;
  if (nextMode === mode && (path.at(-1)?.id ?? null) === currentFolderId) {
    if (qs("#searchInput").value) showLocation(current);
    return;
  }
  const entry = {key: current.key, index: current.index + 1, mode: nextMode, path};
  history.pushState({vault: entry}, "");
  rememberHistoryEnd(entry);
  showLocation(entry);
}

async function enterFolder(id) {
  const f = files.find(x => x.id === id);
  if (!f) return;
  const folder = {id, name: f.file_name};
  if (mode === "drive" && f.parent_id === currentFolderId) {
    navigate("drive", [...breadcrumb, folder]);
    return;
  }
  if (f.parent_id === null) {
    navigate("drive", [folder]);
    return;
  }
  const request = fileRequest;
  try {
    const res = await apiFetch("/api/file/folders");
    if (!res) return;
    if (!res.ok) throw new Error();
    const folders = new Map((await res.json()).map(item => [item.id, item]));
    if (request !== fileRequest) return;
    const path = [folder];
    for (let parent = folders.get(f.parent_id); parent; parent = folders.get(parent.parent_id)) {
      path.push({id: parent.id, name: parent.file_name});
      folders.delete(parent.id);
    }
    navigate("drive", path.reverse());
  } catch {
    if (request === fileRequest) toast("Could not open the folder.", "error");
  }
}
function jumpTo(i) { navigate("drive", breadcrumb.slice(0, i + 1)); }
