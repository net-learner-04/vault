let clipboardItems = null;

const pageObserver = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting && entry.target.isConnected)) showMore();
}, {root: qs("#content"), rootMargin: "200px"});

function showMore() {
  if (!canBrowseFiles()) return;
  const more = qs("#showMore");
  if (!more) return;
  pageObserver.disconnect();
  more.remove();
  const start = visibleCount;
  visibleCount += 120;
  appendPage(start);
}

function activeIds() {
  const item = document.activeElement.closest(".file-item");
  return selected.size ? [...selected] : item ? [Number(item.dataset.id)] : [];
}

async function pasteItems(items = clipboardItems, destination = currentFolderId) {
  if (!items || mode !== "drive") return;
  const action = items.cut ? "batch-move" : "batch-copy";
  const res = await apiFetch("/api/file/" + action, {
    method: items.cut ? "PATCH" : "POST",
    body: JSON.stringify({file_ids:items.ids, new_parent_id:destination})
  });
  if (!res?.ok) return;
  if (items === clipboardItems && items.cut) {
    clipboardItems = null;
    qs("#btnPaste").hidden = true;
  }
  toast(items.cut ? "Moved." : "Copied.", "success");
  resetSelection();
  loadFiles();
}

function shortcuts(event) {
  if (!canBrowseFiles() || activeModal() || event.target.closest("input, textarea, select, [contenteditable]")) return;
  const key = event.key.toLowerCase();
  const ids = activeIds();
  if (event.ctrlKey || event.metaKey) {
    if (key === "a") {
      event.preventDefault();
      selected = new Set(files.map(f => f.id));
      enterSelectMode();
    } else if (ids.length && (key === "c" || key === "x")) {
      event.preventDefault();
      clipboardItems = {ids, cut:key === "x"};
      qs("#btnPaste").hidden = mode !== "drive";
      exitSelectMode();
      toast(ids.length + " ready to " + (key === "x" ? "move." : "copy."));
    } else if (key === "v" && clipboardItems && mode === "drive") {
      event.preventDefault();
      pasteItems();
    }
  } else if (key === "f2" && ids.length === 1) {
    event.preventDefault();
    openRename(ids[0]);
  } else if (key === "delete" && ids.length) {
    event.preventDefault();
    if (selected.size) batchDeleteSelected();
    else deleteItem(ids[0]);
  }
}

function bindDesktop() {
  document.addEventListener("keydown", shortcuts);
  qs("#btnPaste").onclick = () => pasteItems();
  const wallpaper = qs("#wallpaper");
  wallpaper.value = localStorage.vault_wallpaper || "clouds";
  wallpaper.onchange = () => {
    document.body.dataset.wallpaper = localStorage.vault_wallpaper = wallpaper.value;
  };
  wallpaper.onchange();
  qs("#sound").checked = localStorage.vault_sound === "on";
  qs("#sound").onchange = event => { localStorage.vault_sound = event.target.checked ? "on" : "off"; };
  qsa("#columnSort button").forEach(button => button.onclick = () => {
    const options = button.dataset.orders.split(",");
    const select = qs("#sortFiles");
    select.value = select.value === options[0] ? options[1] : options[0];
    select.dispatchEvent(new Event("change"));
  });

  const list = qs("#fileList");
  let moving = null;
  list.addEventListener("dragstart", event => {
    const row = event.target.closest(".file-item");
    if (!row || mode !== "drive") return event.preventDefault();
    const id = Number(row.dataset.id);
    moving = selected.has(id) ? [...selected] : [id];
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-vault", "move");
  });
  const clear = () => qsa(".drop-here").forEach(el => el.classList.remove("drop-here"));
  list.addEventListener("dragend", () => { moving = null; clear(); });
  list.addEventListener("dragover", event => {
    if (!moving) return;
    clear();
    const row = event.target.closest(".file-item");
    const id = Number(row?.dataset.id);
    if (!files.some(f => f.is_folder && f.id === id) || moving.includes(id)) return;
    event.preventDefault();
    row.classList.add("drop-here");
  });
  list.addEventListener("drop", event => {
    const row = event.target.closest(".drop-here");
    if (!moving || !row) return;
    event.preventDefault();
    const ids = moving;
    moving = null;
    clear();
    const folder = files.find(f => f.id === Number(row.dataset.id));
    confirmText("Move " + ids.length + " item(s) into " + folder.file_name + "?", () =>
      pasteItems({ids, cut:true}, folder.id));
  });

  qs("#content").addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" || event.button || !canBrowseFiles() || !files.length ||
        !event.target.matches("#content, #fileList")) return;
    const area = document.createElement("div");
    area.className = "rubber-band";
    const initial = new Set(event.ctrlKey ? selected : []);
    let dragged = false;
    const move = e => {
      const width = Math.abs(event.clientX - e.clientX), height = Math.abs(event.clientY - e.clientY);
      if (!dragged && width + height < 6) return;
      dragged = true;
      document.body.append(area);
      Object.assign(area.style, {left: Math.min(event.clientX,e.clientX) + "px",
        top: Math.min(event.clientY,e.clientY) + "px", width: width + "px", height: height + "px"});
      selected = new Set(initial);
      const rect = area.getBoundingClientRect();
      qsa(".file-item", list).forEach(row => {
        const r = row.getBoundingClientRect();
        const hit = r.right > rect.left && r.left < rect.right && r.bottom > rect.top && r.top < rect.bottom;
        if (hit) selected.add(Number(row.dataset.id));
        row.classList.toggle("selected", selected.has(Number(row.dataset.id)));
      });
    };
    const finish = () => {
      area.remove();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (dragged) enterSelectMode();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  });
}
