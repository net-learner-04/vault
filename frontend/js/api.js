const API = window.location.origin;
const ICONS = new URL("../icon/", document.currentScript.src);

sessionStorage.removeItem("token");
const auth = {
  isSignedIn() { return sessionStorage.getItem("vault_signed_in"); },
  signedIn() {
    sessionStorage.setItem("vault_signed_in", "1");
    localStorage.vault_login_changed = String(Date.now());
  },
  clear() {
    sessionStorage.removeItem("vault_signed_in");
    sessionStorage.removeItem("user");
    window.location.replace("/login.html");
  },
  async logout() {
    try {
      const response = await fetch("/api/user/logout", {method: "POST", headers: {"X-Vault": "browser"}});
      if (response.ok || response.status === 401) {
        localStorage.vault_login_changed = String(Date.now());
        return this.clear();
      }
    } catch {}
    toast("Could not sign out. Check your connection and try again.", "error");
  },
  require() {
    if (!this.isSignedIn()) { this.clear(); return false; }
    return true;
  }
};

window.addEventListener("storage", event => {
  if (event.key === "vault_login_changed" && auth.isSignedIn()) auth.clear();
});

async function apiFetch(path, options = {}) {
  const headers = {"X-Vault": "browser", ...options.headers};
  if (options.body && !(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  try {
    const res = await fetch(API + path, {...options, headers});
    if (res.status === 401) { auth.clear(); return null; }
    if (!res.ok && !options.quiet) toast(await responseMessage(res.clone(), "Request failed."), "error");
    return res;
  } catch (error) {
    if (!options.quiet) toast("Connection interrupted. Please retry.", "error");
    return new Response(JSON.stringify({detail: "Connection interrupted."}), {status: 503});
  }
}

async function responseMessage(response, fallback) {
  if (!response) return fallback;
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
  return `<img src="${new URL(icon, ICONS)}" alt="${label}" style="width:${size}px;height:${size}px;object-fit:contain;"/>`;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function qs(sel, root = document) { return root.querySelector(sel); }
function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

function mediaUrl(fileId) {
  return `${API}/api/file/preview/${fileId}`;
}

function downloadUrl(fileId) {
  return `${API}/api/file/download/${fileId}`;
}

function folderZipUrl(fileId) {
  return `${API}/api/file/download-folder/${fileId}`;
}

function showAlert(el, msg, type = "error") { el.textContent = msg; el.className = `alert alert-${type} show`; }
function hideAlert(el) { el.className = "alert"; }

let audioContext;
document.addEventListener("pointerdown", () => {
  if (localStorage.vault_sound === "on" && window.AudioContext) {
    audioContext ||= new AudioContext();
    if (audioContext.state === "suspended") audioContext.resume();
  }
});

function playCue(type) {
  if (!audioContext || localStorage.vault_sound !== "on") return;
  const ctx = audioContext;
  const gain = ctx.createGain();
  const tone = ctx.createOscillator();
  tone.frequency.value = type === "error" ? 220 : 660;
  tone.frequency.setValueAtTime(type === "error" ? 165 : 880, ctx.currentTime + .09);
  gain.gain.value = .055;
  gain.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .32);
  tone.connect(gain).connect(ctx.destination);
  tone.start();
  tone.stop(ctx.currentTime + .32);
}

function toast(msg, type = "info") {
  if (type !== "info") playCue(type);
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

