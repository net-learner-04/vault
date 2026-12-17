const supported = new Set([
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "application/pdf",
  "video/mp4", "video/webm", "video/ogg", "video/quicktime",
  "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4", "audio/webm", "audio/flac", "text/plain"
]);

function thumbnail(file, list) {
  if (list || !supported.has(file.file_type) || !file.file_type.startsWith("image/") || file.file_size > 8388608) {
    return fileIcon(file, list ? 20 : 32);
  }
  return `<img class="photo" loading="lazy" decoding="async" alt="Photo" width="64" height="48"
    src="${mediaUrl(file.id)}"/>`;
}

function openFile(id) {
  const file = files.find(f => f.id === id);
  if (!file) return;
  if (file.is_folder) return enterFolder(id);
  openPreview(file);
}

function openPreview(file) {
  stopPreview();
  const request = previewRequest;
  const url = mediaUrl(file.id);
  const type = file.file_type || "";
  const body = qs("#previewBody");
  qs("#previewTitle").textContent = file.file_name;
  qs("#previewDownload").href = downloadUrl(file.id);
  const unavailable = () => {
    if (request === previewRequest) body.textContent = "Preview unavailable. Download the file to open it.";
  };
  if (!supported.has(type)) unavailable();
  else if (type === "text/plain") {
    body.textContent = "Loading preview…";
    fetch(url, {headers:{Range:"bytes=0-262143"}}).then(async response => {
      if (!response.ok && file.file_size) throw new Error();
      const text = file.file_size ? await response.text() : "";
      if (request !== previewRequest) return;
      const pre = document.createElement("pre");
      pre.textContent = text + (file.file_size > 262144 ? "\n[Preview limited to 256 KB]" : "");
      body.replaceChildren(pre);
    }).catch(unavailable);
  } else if (type.startsWith("image/")) {
    const items = files.filter(f => supported.has(f.file_type) && f.file_type.startsWith("image/")).sort(compareFiles);
    const at = items.findIndex(f => f.id === file.id);
    const tools = document.createElement("div");
    tools.className = "image-tools";
    const image = document.createElement("img");
    image.alt = file.file_name;
    image.onerror = unavailable;
    image.src = url;
    let scale = 1;
    function zoom(factor) {
      scale = Math.min(5, Math.max(.25, scale * factor));
      image.style.maxWidth = "none";
      image.style.width = Math.min(image.naturalWidth, body.clientWidth - 32) * scale + "px";
    }
    for (const [name, action] of [
      ["Previous", () => openPreview(items[at - 1])], ["−", () => zoom(.8)],
      ["+", () => zoom(1.25)], ["Next", () => openPreview(items[at + 1])]
    ]) {
      const button = document.createElement("button");
      button.className = "win-btn";
      button.textContent = name;
      button.disabled = (name === "Previous" && at <= 0) || (name === "Next" && at >= items.length - 1);
      button.onclick = action;
      tools.append(button);
    }
    body.append(tools, image);
  } else {
    const tag = type === "application/pdf" ? "iframe" : type.split("/")[0];
    const player = document.createElement(tag);
    player.title = file.file_name;
    player.controls = true;
    player.onerror = unavailable;
    player.src = url;
    body.append(player);
  }
  openModal("previewModal");
}

async function showProperties(file) {
  const parent = await apiFetch("/api/file/folders");
  if (!parent?.ok) return;
  const folders = new Map((await parent.json()).map(f => [f.id, f]));
  const path = [];
  let current = folders.get(file.parent_id);
  while (current && folders.delete(current.id)) {
    path.unshift(current.file_name);
    current = folders.get(current.parent_id);
  }
  const pairs = [
    ["Name", file.file_name], ["Type", file.is_folder ? "Folder" : file.file_type],
    ["Location", ["My Drive", ...path].join(" / ")],
    ["Created", formatDateTime(file.create_date)], ["Starred", file.is_starred ? "Yes" : "No"]
  ];
  if (!file.is_folder) pairs.push(["Size", formatSize(file.file_size) + " (" + file.file_size + " bytes)"]);
  qs("#properties").innerHTML = pairs.map(([key,value]) =>
    `<dt>${key}</dt><dd>${escapeHtml(value)}</dd>`).join("");
  openModal("propertiesModal");
}
