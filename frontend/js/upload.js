function bindUploadPicker() {
  const picker = qs("#uploadPicker");
  const button = qs("#btnUpload");
  const choices = qs("#uploadChoices");
  const options = qsa("button", choices);
  const toggle = show => {
    choices.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
  };
  button.onclick = () => toggle(choices.hidden);
  picker.addEventListener("keydown", event => {
    if (event.key === "Escape" && !choices.hidden) {
      event.stopPropagation();
      toggle(false);
      button.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      toggle(true);
      const index = options.indexOf(document.activeElement);
      const next = event.key === "ArrowDown" ? index + 1 : index <= 0 ? options.length - 1 : index - 1;
      options[next % options.length].focus();
    }
  });
  choices.addEventListener("click", () => {
    toggle(false);
    button.focus();
  });
  document.addEventListener("pointerdown", event => {
    if (!picker.contains(event.target)) toggle(false);
  });
  document.addEventListener("focusin", event => {
    if (!picker.contains(event.target)) toggle(false);
  });
  window.addEventListener("popstate", () => toggle(false));
  window.addEventListener("dragenter", () => toggle(false));
}

function openUpload() {
  if (!uploading) qs("#fileInput").click();
}

function openFolderUpload() {
  if (!uploading) qs("#folderInput").click();
}

async function collectEntry(entry, prefix, batch) {
  const path = prefix + entry.name;
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    batch.push({file, path});
    return;
  }
  const reader = entry.createReader();
  // A single read may return only the first page of a directory.
  while (true) {
    const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!children.length) return;
    for (const child of children) await collectEntry(child, path + "/", batch);
  }
}

async function uploadDrop(data) {
  if (uploading) return toast("Wait for the current upload to finish.");
  const destination = breadcrumb;
  // The browser releases the drop data when the synchronous event handler ends.
  const entries = Array.from(data.items).filter(item => item.kind === "file").map(item => ({
    entry: item.webkitGetAsEntry?.(), file: item.getAsFile()
  }));
  if (!entries.some(item => item.entry?.isDirectory)) return uploadFiles(data.files, destination);
  const batch = [];
  const button = qs("#btnUpload");
  button.disabled = uploading = true;
  try {
    toast("Reading folder contents…");
    for (const {entry, file} of entries) {
      if (entry) await collectEntry(entry, "", batch);
      else if (file) batch.push({file, path: file.name});
      else throw new Error("Unreadable file");
    }
  } catch {
    return toast("Could not read the dropped items. Try Upload → Folder.", "error");
  } finally {
    button.disabled = uploading = false;
  }
  if (!batch.length) return toast("No files found in the selected folders.");
  return uploadBatch(batch, destination);
}

function askToReplace(name) {
  const dialog = qs("#duplicateDialog");
  qs("#duplicateName").textContent = name;
  dialog.returnValue = "keep";
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "replace"), {once: true});
    dialog.showModal();
  });
}

function uploadError(status) {
  if (status === 413) return "File or upload part exceeds the server limit.";
  if (status === 507) return "Server storage is full.";
  return "Upload failed (HTTP " + status + "). Check the Vault server logs.";
}

function sendPart(path, blob, state, report, method) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    state.xhr = xhr;
    xhr.open(method, path);
    xhr.responseType = "json";
    xhr.setRequestHeader("X-Vault", "browser");
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && e.total) report(e.loaded / e.total);
    };
    xhr.upload.onload = () => {
      if (method === "POST") state.saving();
    };
    xhr.onload = () => {
      if (xhr.status === 401) auth.clear();
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
      else reject(new Error(xhr.response?.detail || uploadError(xhr.status)));
    };
    xhr.onerror = () => reject(new Error("Connection lost. Check the destination before retrying."));
    xhr.onabort = () => reject(new Error("Transfer canceled."));
    const body = new FormData();
    body.append("file", blob);
    xhr.send(body);
  });
}

async function transfer({file, path: name}, parent, state, report) {
  const params = new URLSearchParams();
  if (parent) params.set("parent_id", parent);
  const check = new URLSearchParams(params);
  check.set("filename", name);
  const result = await apiFetch("/api/file/upload-check?" + check, {quiet: true});
  if (!result?.ok) throw new Error(await responseMessage(result, "Could not check the destination."));
  const {id} = await result.json();
  if (state.canceled) throw new Error("Canceled");
  const replace = id != null && await askToReplace(name);
  if (replace) params.set("expected", id);
  if (state.canceled) throw new Error("Canceled");
  params.set("conflict", replace ? "replace" : "rename");
  if (file.size <= 4 * 1024 * 1024) {
    params.set("relative", name);
    return sendPart("/api/file/upload?" + params, file, state, report, "POST");
  }
  const replacing = replace ? "&replacing=" + params.get("expected") : "";
  const path = "/api/file/transfers?size=" + file.size + replacing;
  let start = await apiFetch(path, {method: "POST", quiet: true});
  if (start?.status === 409 && confirm("Cancel the previous upload from this account and start this one?")) {
    start = await apiFetch(path + "&discard=true", {method:"POST", quiet:true});
  }
  if (!start?.ok) throw new Error(await responseMessage(start, "Could not start transfer."));
  const {key, part} = await start.json();
  const url = "/api/file/transfers/" + key;
  const abandon = () => fetch(url, {method:"DELETE", headers:{"X-Vault":"browser"}, keepalive:true}).catch(() => {});
  window.addEventListener("pagehide", abandon);
  let finished = false;
  try {
    for (let offset = 0; offset < file.size; offset += part) {
      await state.wait();
      const chunk = file.slice(offset, offset + part);
      await sendPart(url + "?offset=" + offset, chunk, state,
        ratio => report((offset + ratio * chunk.size) / file.size), "PUT");
    }
    await state.wait();
    state.saving();
    params.set("filename", name);
    params.set("mime", file.type);
    const response = await apiFetch(url + "/finish?" + params, {method: "POST", quiet: true});
    if (!response?.ok) throw new Error(await responseMessage(response, uploadError(response?.status)));
    finished = true;
    return await response.json();
  } finally {
    window.removeEventListener("pagehide", abandon);
    if (!finished) await apiFetch(url, {method: "DELETE", quiet: true});
  }
}

function uploadFiles(fileList, destination = breadcrumb) {
  const batch = Array.from(fileList || [], file => ({file, path: file.webkitRelativePath || file.name}));
  return uploadBatch(batch, destination);
}

// Keep relative paths and the original destination for retries after navigation.
async function uploadBatch(batch, destination) {
  if (!batch.length) return;
  if (uploading) return toast("Wait for the current upload to finish.");
  uploading = true;
  const folder = destination.at(-1)?.name || "My Drive";
  const parent = destination.at(-1)?.id ?? null;
  const status = qs("#uploadStatus"), progress = qs("#uploadProgress");
  const message = qs("#uploadMessage"), percent = qs("#uploadPercent"), info = qs("#uploadInfo");
  const errors = qs("#uploadErrors"), retry = qs("#uploadRetry"), dismiss = qs("#uploadDismiss");
  const cancel = qs("#uploadCancel"), pause = qs("#uploadPause");
  const failures = [];
  const total = batch.reduce((sum, item) => sum + item.file.size, 0);
  let processed = 0, saved = 0, count = 0, savedName, label;
  let resume, started = performance.now(), pausedAt, pausedTime = 0;
  const state = {
    async wait() {
      if (state.paused) {
        message.textContent = "Paused · " + label;
        await new Promise(resolve => { resume = resolve; });
      }
      if (state.canceled) throw new Error("Canceled");
      message.textContent = "Uploading " + label;
    },
    saving() {
      message.textContent = "Saving " + label;
      cancel.disabled = true;
      pause.disabled = true;
    }
  };
  pause.onclick = () => {
    state.paused = !state.paused;
    pause.textContent = state.paused ? "Resume" : "Pause";
    if (state.paused) {
      pausedAt = performance.now();
      message.textContent = "Pausing after this part…";
    } else {
      pausedTime += performance.now() - pausedAt;
      resume?.();
    }
  };
  cancel.onclick = () => {
    state.canceled = true;
    state.paused = false;
    state.xhr?.abort();
    resume?.();
  };
  retry.onclick = null;
  errors.replaceChildren();
  errors.hidden = retry.hidden = dismiss.hidden = true;
  status.dataset.state = "active";
  qs("#btnUpload").disabled = true;
  status.hidden = progress.hidden = percent.hidden = cancel.hidden = pause.hidden = false;
  pause.textContent = "Pause";
  try {
    for (const [index, item] of batch.entries()) {
      const {file, path} = item;
      label = (index + 1) + " of " + batch.length + " · " + path;
      cancel.disabled = false;
      pause.disabled = file.size <= 4 * 1024 * 1024 && index === batch.length - 1;
      const report = fraction => {
        const bytes = processed + Math.round(file.size * fraction);
        progress.value = total ? bytes * 100 / total : (index + fraction) * 100 / batch.length;
        percent.textContent = Math.floor(progress.value) + "%";
        const elapsed = (performance.now() - started - pausedTime) / 1000;
        const speed = elapsed > .4 ? Math.round(bytes / elapsed) : 0;
        info.textContent = formatSize(bytes) + " of " + formatSize(total) + " · " + folder +
          (speed ? " · " + formatSize(speed) + "/s · " + Math.ceil((total - bytes) / speed) + "s left" : "");
      };
      report(0);
      try {
        await state.wait();
        if (state.canceled) break;
        const result = await transfer(item, parent, state, report);
        saved += file.size;
        savedName = result.filename;
        count++;
      } catch (error) {
        if (state.canceled) break;
        failures.push(item);
        const row = document.createElement("li");
        row.textContent = path + " — " + error.message;
        errors.appendChild(row);
      }
      processed += file.size;
    }
    const failed = failures.length > 0;
    status.dataset.state = state.canceled ? "canceled" : failed ? "error" : "success";
    message.textContent = state.canceled ? "Canceled · " + count + " saved" :
      failed ? count + " of " + batch.length + " uploaded · " + failures.length + " failed" :
      "Uploaded " + (count === 1 ? savedName : count + " files");
    info.textContent = formatSize(saved) + " saved in " + folder;
    if (failed) {
      errors.hidden = retry.hidden = false;
      retry.onclick = () => uploadBatch(failures, destination);
    }
    if (count) {
      if (mode === "drive" && parent === currentFolderId) loadFiles();
      else loadStats();
    }
    if (!state.canceled) playCue(status.dataset.state);
  } finally {
    progress.hidden = percent.hidden = cancel.hidden = pause.hidden = true;
    cancel.onclick = pause.onclick = null;
    dismiss.hidden = false;
    qs("#btnUpload").disabled = uploading = false;
  }
}
