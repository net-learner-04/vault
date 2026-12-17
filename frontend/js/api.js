const API = window.location.origin;
const ICONS = new URL("../icon/", document.currentScript.src);

const auth = {
  getToken() { return sessionStorage.getItem("token"); },
  setToken(t) { sessionStorage.setItem("token", t); },
  logout() {
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("user");
    window.location.replace("/login.html");
  },
  require() {
    if (!this.getToken()) { window.location.replace("/login.html"); return false; }
    return true;
  }
};

async function apiFetch(path, options = {}) {
  const token = auth.getToken();
  const headers = { ...options.headers };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (!(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API}${path}`, { ...options, headers });
  if (res.status === 401) { auth.logout(); return null; }
  return res;
}

async function responseMessage(response, fallback) {
  const {detail} = await response.json().catch(() => ({}));
  return typeof detail === "string" ? detail : fallback;
}

async function submitAccountForm(button, alert, pendingLabel, send) {
  if (button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = pendingLabel;
  hideAlert(alert);
  try {
    await send();
  } catch {
    showAlert(alert, "Could not reach Vault. Please try again.");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function uploadFile(path, file, onProgress, onSent) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.addEventListener("progress", event => {
      if (event.lengthComputable && event.total) onProgress(event.loaded / event.total);
    });
    xhr.upload.addEventListener("load", onSent);
    xhr.addEventListener("load", () => resolve(xhr));
    const fail = () => reject(new Error("Connection interrupted. Check the destination before retrying."));
    xhr.addEventListener("error", fail);
    xhr.addEventListener("abort", fail);
    xhr.open("POST", `${API}${path}`);
    xhr.responseType = "json";
    const token = auth.getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    const data = new FormData();
    data.append("file", file);
    xhr.send(data);
  });
}

function formatSize(b) {
  if (b == null) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b/1024).toFixed(1)} KB`;
  if (b < 1073741824) return `${(b/1048576).toFixed(1)} MB`;
  return `${(b/1073741824).toFixed(1)} GB`;
}

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatDateTime(iso) {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function fileIconLabel(type) {
  if (!type) return "FILE";
  if (type.startsWith("image/")) return "IMG";
  if (type.startsWith("video/")) return "VID";
  if (type.startsWith("audio/")) return "AUD";
  if (type.includes("pdf")) return "PDF";
  if (type.includes("zip")||type.includes("tar")||type.includes("gz")) return "ZIP";
  if (type.includes("text")||type.includes("json")) return "TXT";
  return "FILE";
}

function fileIcon({file_type: type, is_folder: isFolder}, size) {
  if (isFolder) {
    const src = new URL("directory.png?v=1", ICONS);
    return `<img class="folder-icon" src="${src}" width="${size}" height="${size}" alt="Folder"/>`;
  }

  const label = fileIconLabel(type);
  let icon = "unknown.png";
  if (type && type.startsWith("image/")) icon = "image.png";
  else if (type && type.startsWith("video/")) icon = "video.png";
  else if (type && type.startsWith("audio/")) icon = "sound.png";
  else if (type && type.includes("pdf")) icon = "pdf.png";
  else if (type && (type.includes("zip") || type.includes("tar") || type.includes("gz"))) icon = "zip.png";
  else if (type && (type.includes("text") || type.includes("json"))) icon = "text.png";
  return `<img src="${new URL(icon, ICONS)}" alt="${label}" onerror="this.outerHTML='${label}'" style="width:${size}px;height:${size}px;object-fit:contain;"/>`;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function qs(sel, root = document) { return root.querySelector(sel); }
function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

function mediaUrl(fileId) {
  return `${API}/api/file/preview/${fileId}?token=${encodeURIComponent(auth.getToken() || "")}`;
}

function downloadUrl(fileId) {
  return `${API}/api/file/download/${fileId}?token=${encodeURIComponent(auth.getToken() || "")}`;
}

function folderZipUrl(fileId) {
  return `${API}/api/file/download-folder/${fileId}?token=${encodeURIComponent(auth.getToken() || "")}`;
}

function showAlert(el, msg, type = "error") { el.textContent = msg; el.className = `alert alert-${type} show`; }
function hideAlert(el) { el.className = "alert"; }

function toast(msg, type = "info") {
  let wrap = qs("#toasts");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.id = "toasts";
    document.body.appendChild(wrap);
  }
  const t = document.createElement("div");
  t.className = `win-toast win-toast-${type}`;
  t.setAttribute("role", type === "error" ? "alert" : "status");
  t.textContent = msg;
  wrap.appendChild(t);
  setTimeout(() => t.classList.add("show"), 10);
  setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => t.remove(), 250);
  }, 3200);
}

