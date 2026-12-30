/* Markdown & HTML Viewer — client-side app (no build step, no dependencies). */
(() => {
  "use strict";

  const HOME = "/home/clawbox";
  const LS_KEY = "markdown-viewer:last";

  const ICON_FOLDER =
    '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M1.5 3.25C1.5 2.56 2.06 2 2.75 2h3.4c.33 0 .65.13.88.37L8.06 3.4h5.19c.69 0 1.25.56 1.25 1.25v8.1c0 .69-.56 1.25-1.25 1.25H2.75C2.06 14 1.5 13.44 1.5 12.75v-9.5Z"/></svg>';
  const ICON_MD =
    '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><rect x="1" y="2.5" width="14" height="11" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><text x="8" y="10.9" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="6.4" font-weight="700" fill="currentColor" stroke="none">MD</text></svg>';
  const ICON_HTML =
    '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><rect x="1" y="2.5" width="14" height="11" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.4 6 3.3 8l2.1 2M10.6 6l2.1 2-2.1 2M8.9 5.2 7.1 10.8" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_HOME =
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 1.6 14.5 7.3l-1 1.1-1-.9V13a.9.9 0 0 1-.9.9H9.4V9.6H6.6v4.3H4.4a.9.9 0 0 1-.9-.9V7.5l-1 .9-1-1.1L8 1.6Z"/></svg>';
  const ICON_WARN =
    '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2.5 22.5 20.5H1.5L12 2.5Zm-1 6.5v5.5h2V9h-2Zm0 7.3v2h2v-2h-2Z"/></svg>';

  const els = {};
  const state = {
    dir: HOME,
    tree: null,
    file: null,
    rawMode: false,
    docHash: "",
    frameNonce: 0,
    treeToken: 0,
    fileToken: 0,
    pendingLoads: 0,
    loadingTimer: 0,
  };

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  }

  async function fetchJson(url) {
    let res;
    try {
      res = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
    } catch (err) {
      throw new ApiError(0, "Could not reach the Markdown & HTML Viewer server.");
    }
    let text = "";
    try {
      text = await res.text();
    } catch (err) {
      throw new ApiError(res.status, "Could not read the server response.");
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = null;
      }
    }
    if (!res.ok) {
      const message = (data && typeof data.error === "string" && data.error) || `Request failed (${res.status}).`;
      throw new ApiError(res.status, message);
    }
    if (data === null || typeof data !== "object") {
      throw new ApiError(res.status, "Unexpected response from the server.");
    }
    return data;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function dirname(p) {
    const i = p.lastIndexOf("/");
    return i <= 0 ? "/" : p.slice(0, i);
  }

  function baseName(p) {
    const i = p.lastIndexOf("/");
    return i < 0 ? p : p.slice(i + 1);
  }

  function isHtmlPath(p) {
    return typeof p === "string" && /\.html?$/i.test(p);
  }

  function entryIsHtml(entry) {
    return entry.type === "file" && (entry.kind === "html" || isHtmlPath(entry.name));
  }

  // URL for the raw-file route: api/raw/<path relative to HOME>, with each
  // segment percent-encoded. Built relative to the current location so it
  // works at / and under /apps/<folder>/ alike.
  function rawUrl(absPath) {
    if (typeof absPath !== "string" || !absPath.startsWith(HOME + "/")) return "";
    const segs = absPath
      .slice(HOME.length + 1)
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent);
    return "api/raw/" + segs.join("/");
  }

  async function fetchText(url) {
    let res;
    try {
      res = await fetch(url, { cache: "no-store" });
    } catch (err) {
      throw new ApiError(0, "Could not reach the Markdown & HTML Viewer server.");
    }
    let text = "";
    try {
      text = await res.text();
    } catch (err) {
      throw new ApiError(res.status, "Could not read the server response.");
    }
    if (!res.ok) {
      let message = `Request failed (${res.status}).`;
      try {
        const data = JSON.parse(text);
        if (data && typeof data.error === "string" && data.error) message = data.error;
      } catch (err) {
        /* error body was not JSON */
      }
      throw new ApiError(res.status, message);
    }
    return text;
  }

  function safeDirname(p) {
    if (typeof p !== "string" || !p.startsWith(HOME + "/")) return HOME;
    const d = dirname(p);
    return d === HOME || d.startsWith(HOME + "/") ? d : HOME;
  }

  function isModifiedClick(ev) {
    return ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
  }

  function fileUrl(path, hash) {
    return "?file=" + encodeURIComponent(path) + (hash ? "#" + hash : "");
  }

  function dirUrl(path) {
    return path === HOME ? location.pathname : "?dir=" + encodeURIComponent(path);
  }

  function setUrl(mode, url) {
    if (!mode) return;
    try {
      if (mode === "push") history.pushState({}, "", url);
      else if (mode === "replace") history.replaceState({}, "", url);
    } catch (err) {
      /* history may be unavailable in sandboxed frames — ignore */
    }
  }

  function saveLast() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ dir: state.dir, file: state.file ? state.file.path : null }));
    } catch (err) {
      /* storage may be unavailable — ignore */
    }
  }

  function loadLast() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw);
      if (v && typeof v === "object" && typeof v.dir === "string") {
        return { dir: v.dir, file: typeof v.file === "string" ? v.file : null };
      }
    } catch (err) {
      /* ignore corrupt storage */
    }
    return null;
  }

  let toastTimer = 0;
  function toast(message) {
    const node = els.toast;
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 2600);
  }

  // -------------------------------------------------------------------------
  // Top bar
  // -------------------------------------------------------------------------

  function rawLabel() {
    const html = !!(state.file && state.file.kind === "html");
    if (state.rawMode) return html ? "Show HTML preview" : "Show rendered Markdown";
    return html ? "Show raw HTML source" : "Show raw Markdown source";
  }

  function updateTopbar() {
    const f = state.file;
    if (f) {
      const dirPart = f.dir === "/" ? "/" : f.dir + "/";
      els.curDir.textContent = dirPart;
      els.curName.textContent = f.name;
      els.filePath.title = f.path;
      els.filePath.setAttribute("aria-label", "Current file: " + f.path);
      els.btnRaw.disabled = false;
      els.btnCopy.disabled = false;
      document.title = f.name + " — Markdown & HTML Viewer";
    } else {
      els.curDir.textContent = "";
      els.curName.textContent = "No file open";
      els.filePath.title = state.dir || HOME;
      els.filePath.setAttribute("aria-label", "No file open. Current folder: " + (state.dir || HOME));
      els.btnRaw.disabled = true;
      els.btnCopy.disabled = true;
      document.title = "Markdown & HTML Viewer";
    }
    els.btnRaw.setAttribute("aria-pressed", String(state.rawMode));
    els.btnRaw.setAttribute("aria-label", rawLabel());
    els.btnRaw.title = rawLabel();

    if (els.hint) {
      els.hint.hidden = !(f && f.kind === "html" && !state.rawMode);
    }

    const parent = state.tree ? state.tree.parent : null;
    els.btnUp.disabled = !parent;
    els.btnHome.disabled = !state.tree || state.tree.path === HOME;
  }

  // -------------------------------------------------------------------------
  // Sidebar: breadcrumb + file list
  // -------------------------------------------------------------------------

  function breadcrumbModel(dir) {
    const segs = [];
    if (dir === HOME || dir.startsWith(HOME + "/")) {
      segs.push({ label: "Home", path: HOME, home: true });
      const rel = dir.slice(HOME.length + 1).split("/").filter(Boolean);
      let acc = HOME;
      for (const part of rel) {
        acc += "/" + part;
        segs.push({ label: part, path: acc, home: false });
      }
    } else {
      segs.push({ label: dir, path: dir, home: false });
    }
    return segs;
  }

  function renderBreadcrumb() {
    const nav = els.breadcrumb;
    nav.textContent = "";
    const dir = state.dir || HOME;
    const segs = breadcrumbModel(dir);
    const ol = document.createElement("ol");

    segs.forEach((seg, i) => {
      const isLast = i === segs.length - 1;
      const li = document.createElement("li");
      let node;
      if (isLast) {
        node = el("span", "crumb crumb-current");
        node.tabIndex = -1;
        node.setAttribute("aria-current", "page");
        if (seg.home) node.innerHTML = ICON_HOME + " ";
        node.append(document.createTextNode(seg.label));
      } else {
        node = el("a", "crumb");
        node.href = seg.path === HOME ? location.pathname : "?dir=" + encodeURIComponent(seg.path);
        node.title = seg.path;
        if (seg.home) node.innerHTML = ICON_HOME + " ";
        node.append(document.createTextNode(seg.label));
        node.addEventListener("click", (ev) => {
          if (isModifiedClick(ev)) return;
          ev.preventDefault();
          if (seg.path === state.dir) return;
          showFolder(seg.path, { push: "push", focus: "crumb" });
        });
      }
      li.append(node);
      if (!isLast) {
        const sep = el("span", "crumb-sep", "/");
        sep.setAttribute("aria-hidden", "true");
        li.append(sep);
      }
      ol.append(li);
    });

    nav.append(ol);
  }

  function renderSidebar() {
    const list = els.list;
    const entries = state.tree ? state.tree.entries : [];
    list.textContent = "";

    if (!entries.length) {
      const li = el("li", "list-empty", "No folders, Markdown, or HTML files here.");
      list.append(li);
    } else {
      for (const entry of entries) {
        const li = document.createElement("li");
        const html = entryIsHtml(entry);
        const a = el("a", "entry entry-" + entry.type + (html ? " entry-html" : ""));
        a.href = entry.type === "dir" ? "?dir=" + encodeURIComponent(entry.path) : "?file=" + encodeURIComponent(entry.path);
        a.dataset.path = entry.path;
        a.dataset.type = entry.type;
        if (entry.type === "file") a.dataset.kind = html ? "html" : "markdown";
        a.title = html ? entry.path + " (HTML page)" : entry.path;

        const icon = el("span", "entry-icon");
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = entry.type === "dir" ? ICON_FOLDER : html ? ICON_HTML : ICON_MD;

        const name = el("span", "entry-name");
        name.append(document.createTextNode(entry.name));
        if (entry.type === "dir") name.append(el("span", "sr-only", " (folder)"));
        else if (html) name.append(el("span", "sr-only", " (HTML page)"));

        a.append(icon, name);
        li.append(a);
        list.append(li);
      }
    }

    const dirs = entries.filter((e) => e.type === "dir").length;
    const htmlCount = entries.filter(entryIsHtml).length;
    const mdCount = entries.length - dirs - htmlCount;
    const parts = [
      `${dirs} folder${dirs === 1 ? "" : "s"}`,
      `${mdCount} Markdown file${mdCount === 1 ? "" : "s"}`,
    ];
    if (htmlCount > 0) parts.push(`${htmlCount} HTML page${htmlCount === 1 ? "" : "s"}`);
    els.summary.textContent = parts.join(" · ");
    list.scrollTop = 0;
    updateSelection();
  }

  function updateSelection() {
    const anchors = els.list.querySelectorAll("a.entry");
    for (const a of anchors) {
      const selected = a.dataset.type === "file" && !!state.file && state.file.path === a.dataset.path;
      a.classList.toggle("selected", selected);
      if (selected) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
  }

  function focusFirstEntry() {
    const first = els.list.querySelector("a.entry");
    if (first) first.focus({ preventScroll: true });
    els.list.scrollTop = 0;
  }

  function findReadme(entries) {
    if (!Array.isArray(entries)) return null;
    const files = entries.filter((e) => e.type === "file" && !entryIsHtml(e));
    return (
      files.find((e) => e.name === "README.md") ||
      files.find((e) => e.name.toLowerCase() === "readme.md") ||
      null
    );
  }

  function onListClick(ev) {
    const a = ev.target.closest("a.entry");
    if (!a) return;
    if (ev.defaultPrevented || isModifiedClick(ev)) return; // modified clicks open a new tab
    ev.preventDefault();
    if (a.dataset.type === "dir") {
      showFolder(a.dataset.path, { push: "push", focus: "list" });
    } else {
      openFile(a.dataset.path, { push: "push", focusContent: false });
    }
  }

  function onListKeydown(ev) {
    const items = Array.from(els.list.querySelectorAll("a.entry"));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    let next = null;
    let handled = true;

    if (ev.key === "ArrowDown") next = items[Math.min(items.length - 1, idx + 1)];
    else if (ev.key === "ArrowUp") next = items[Math.max(0, idx - 1)];
    else if (ev.key === "Home") next = items[0];
    else if (ev.key === "End") next = items[items.length - 1];
    else if (ev.key === "ArrowRight" && idx >= 0 && items[idx].dataset.type === "dir") {
      ev.preventDefault();
      showFolder(items[idx].dataset.path, { push: "push", focus: "list" });
      return;
    } else if (ev.key === "ArrowLeft") {
      if (state.tree && state.tree.parent) {
        ev.preventDefault();
        showFolder(state.tree.parent, { push: "push", focus: "list" });
      }
      return;
    } else handled = false;

    if (!handled) return;
    ev.preventDefault();
    if (next) {
      next.focus();
      next.scrollIntoView({ block: "nearest" });
    }
  }

  // -------------------------------------------------------------------------
  // Content: loading / welcome / error / document
  // -------------------------------------------------------------------------

  function beginLoading() {
    state.pendingLoads += 1;
    els.content.setAttribute("aria-busy", "true");
    clearTimeout(state.loadingTimer);
    state.loadingTimer = setTimeout(() => {
      if (state.pendingLoads > 0) renderLoading();
    }, 260);
  }

  function endLoading() {
    state.pendingLoads = Math.max(0, state.pendingLoads - 1);
    if (state.pendingLoads === 0) {
      clearTimeout(state.loadingTimer);
      els.content.removeAttribute("aria-busy");
    }
  }

  function renderLoading() {
    const box = el("div", "placeholder");
    const spin = el("span", "spinner");
    spin.setAttribute("aria-hidden", "true");
    box.append(spin, el("p", "placeholder-text", "Loading…"));
    els.content.textContent = "";
    els.content.classList.remove("is-html");
    els.content.append(box);
  }

  function renderWelcome() {
    const wrap = el("section", "welcome");
    wrap.setAttribute("aria-labelledby", "mv-welcome-title");

    const badge = el("div", "welcome-badge", "MD");
    badge.setAttribute("aria-hidden", "true");

    const h1 = el("h1", "welcome-title", "Markdown & HTML Viewer");
    h1.id = "mv-welcome-title";

    const lead = el(
      "p",
      "welcome-lead",
      "Pick a Markdown or HTML file from the sidebar to read it here — Markdown rendered with GitHub styling, HTML in a safe sandboxed preview.",
    );

    const folderLine = el("p", "welcome-folder");
    folderLine.append(document.createTextNode("Browsing "));
    folderLine.append(el("code", null, state.dir || HOME));

    wrap.append(badge, h1, lead, folderLine);

    const docFiles = state.tree ? state.tree.entries.filter((e) => e.type === "file") : [];
    if (docFiles.length) {
      wrap.append(el("h2", "welcome-sub", "Files in this folder"));
      const ul = el("ul", "welcome-files");
      for (const entry of docFiles) {
        const html = entryIsHtml(entry);
        const li = document.createElement("li");
        const a = el("a", "welcome-file" + (html ? " welcome-file-html" : ""));
        a.href = fileUrl(entry.path);
        a.dataset.mdPath = entry.path;
        a.title = entry.path;
        const ic = el("span", "welcome-file-icon");
        ic.setAttribute("aria-hidden", "true");
        ic.innerHTML = html ? ICON_HTML : ICON_MD;
        a.append(ic, el("span", "welcome-file-name", entry.name));
        if (html) a.append(el("span", "welcome-file-tag", "HTML preview"));
        a.addEventListener("click", (ev) => {
          if (isModifiedClick(ev)) return;
          ev.preventDefault();
          openFile(entry.path, { push: "push", focusContent: true });
        });
        li.append(a);
        ul.append(li);
      }
      wrap.append(ul);
    } else if (state.tree) {
      const message = state.tree.entries.length
        ? "There are no Markdown or HTML files in this folder. Open a subfolder from the sidebar, or use the breadcrumb, the up button, or the Home button to look somewhere else."
        : "This folder is empty. Use the breadcrumb, the up button, or the Home button to look somewhere else.";
      wrap.append(el("p", "welcome-empty", message));
    }

    const tips = el("ul", "welcome-tips");
    const tip1 = el("li");
    tip1.append(el("kbd", null, "↑"), document.createTextNode(" / "), el("kbd", null, "↓"), document.createTextNode(" move through the file list"));
    const tip2 = el("li");
    tip2.append(el("kbd", null, "Enter"), document.createTextNode(" open the focused folder or file"));
    const tip3 = el("li");
    tip3.append(el("kbd", null, "Raw"), document.createTextNode(" toggle between the rendered page and its source"));
    tips.append(tip1, tip2, tip3);
    wrap.append(tips);

    els.content.textContent = "";
    els.content.classList.remove("is-html");
    els.content.append(wrap);
    els.content.scrollTop = 0;
  }

  function errorCopy(err, path) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 404) {
      return {
        title: "File not found",
        desc: "This file no longer exists at that location. It may have been moved, renamed, or deleted.",
      };
    }
    if (status === 415) {
      return {
        title: "Can't preview this file",
        desc: "Markdown & HTML Viewer can display Markdown (.md, .markdown, .mdown) and HTML (.html, .htm) files.",
      };
    }
    if (status === 403) {
      return {
        title: "Access denied",
        desc: "Markdown & HTML Viewer can only read files inside /home/clawbox.",
      };
    }
    if (status === 413) {
      return { title: "File is too large", desc: (err && err.message) || "This file exceeds the size limit." };
    }
    if (status === 0) {
      return {
        title: "Can't reach the server",
        desc: "Make sure Markdown & HTML Viewer is still running, then try again.",
      };
    }
    return { title: "Couldn't open this file", desc: (err && err.message) || "Something went wrong." };
  }

  function renderError(err, path) {
    const info = errorCopy(err, path);
    const panel = el("section", "error-panel");
    panel.setAttribute("role", "alert");

    const icon = el("div", "error-icon");
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = ICON_WARN;

    const title = el("h2", "error-title", info.title);
    const desc = el("p", "error-desc", info.desc);
    panel.append(icon, title, desc);

    if (path) {
      const pathLine = el("p", "error-path");
      pathLine.append(el("code", null, path));
      panel.append(pathLine);
    }

    const retry = el("button", "btn btn-primary", "Try again");
    retry.type = "button";
    retry.addEventListener("click", () => {
      openFile(path, { push: "replace", focusContent: true });
    });
    panel.append(retry);

    els.content.textContent = "";
    els.content.classList.remove("is-html");
    els.content.append(panel);
    els.content.scrollTop = 0;
  }

  function scrollToAnchor(rawHash) {
    if (!rawHash) return false;
    let hash = rawHash;
    try {
      hash = decodeURIComponent(rawHash);
    } catch (err) {
      /* keep raw */
    }
    const root = document.getElementById("mv-doc");
    if (!root) return false;
    const candidates = [hash, rawHash];
    for (const h of candidates) {
      if (!h) continue;
      let target = null;
      try {
        target = root.querySelector("#" + CSS.escape(h));
      } catch (err) {
        target = null;
      }
      if (!target) {
        for (const a of root.querySelectorAll("a[name]")) {
          if (a.getAttribute("name") === h) {
            target = a;
            break;
          }
        }
      }
      if (target) {
        target.scrollIntoView({ block: "start" });
        return true;
      }
    }
    return false;
  }

  function renderDocument() {
    els.content.textContent = "";
    els.content.classList.remove("is-html");
    els.content.removeAttribute("aria-busy");

    if (!state.file) {
      renderWelcome();
      return;
    }

    const f = state.file;
    const html = f.kind === "html";
    if (state.rawMode) {
      const pre = el("pre", "raw-view");
      pre.tabIndex = 0;
      pre.setAttribute("aria-label", (html ? "Raw HTML source of " : "Raw Markdown source of ") + f.name);
      const code = document.createElement("code");
      code.textContent = f.raw;
      pre.append(code);
      els.content.append(pre);
      return;
    }

    if (html) {
      renderHtmlPreview(f);
      return;
    }

    const article = el("article", "markdown-body");
    article.id = "mv-doc";
    article.tabIndex = -1;
    article.setAttribute("aria-label", f.name);
    article.innerHTML = f.html || "";
    article.querySelectorAll("img").forEach((img) => {
      img.addEventListener(
        "error",
        () => {
          img.classList.add("img-broken");
          img.title = img.title || "Image could not be loaded";
        },
        { once: true },
      );
    });
    els.content.append(article);
  }

  // HTML files are shown in a sandboxed iframe that fills the reading pane.
  // The sandbox deliberately has NO allow-same-origin and NO allow-scripts:
  // the page gets an opaque origin, its scripts and inline event handlers
  // never run, and it cannot touch the viewer's DOM, storage or cookies.
  // allow-popups (+ escape) only lets links with target="_blank" open in a
  // normal new tab. The server's /api/raw route adds `Content-Security-Policy:
  // sandbox` on HTML responses as defense in depth.
  const HTML_SANDBOX = "allow-popups allow-popups-to-escape-sandbox";

  function renderHtmlPreview(f) {
    const url = rawUrl(f.path);
    if (!url) {
      renderError(new ApiError(403, "This file is outside /home/clawbox."), f.path);
      return;
    }
    const wrap = el("div", "html-preview");
    const frame = document.createElement("iframe");
    frame.className = "html-frame";
    frame.title = "HTML preview: " + f.name;
    frame.setAttribute("aria-label", "HTML preview of " + f.name);
    frame.setAttribute("sandbox", HTML_SANDBOX);
    frame.setAttribute("referrerpolicy", "no-referrer");
    // A fresh nonce forces the frame (and its subresources) to reload when
    // the viewer's Refresh button is used; the document's relative URLs are
    // unaffected because the nonce only lives in the query string.
    state.frameNonce += 1;
    let src = url + "?v=" + state.frameNonce;
    if (state.docHash) src += "#" + state.docHash;
    frame.src = src;
    wrap.append(frame);
    els.content.classList.add("is-html");
    els.content.append(wrap);
  }

  // -------------------------------------------------------------------------
  // Navigation: open file / show folder
  // -------------------------------------------------------------------------

  async function openFile(filePath, opts = {}) {
    const { push = "push", hash = "", focusContent = false, scrollTop = null } = opts;
    if (typeof filePath !== "string" || !filePath) return false;
    const token = ++state.fileToken;
    const html = isHtmlPath(filePath);
    beginLoading();

    let data;
    try {
      if (html) {
        // HTML files are previewed in a sandboxed iframe pointed at the raw
        // route; fetch the source here to validate the file (404/403/413) and
        // to feed the Raw toggle.
        const url = rawUrl(filePath);
        if (!url) throw new ApiError(403, "This file is outside /home/clawbox.");
        const source = await fetchText(url);
        data = {
          path: filePath,
          name: baseName(filePath),
          dir: safeDirname(filePath),
          kind: "html",
          html: "",
          raw: source,
        };
      } else {
        data = await fetchJson("api/file?path=" + encodeURIComponent(filePath));
        data.kind = "markdown";
      }
    } catch (err) {
      if (token !== state.fileToken) return false;
      endLoading();
      state.file = null;
      updateSelection();
      updateTopbar();
      renderError(err, filePath);
      saveLast();
      if (push) setUrl(push === "push" ? "push" : "replace", dirUrl(state.dir));
      toast(errorCopy(err, filePath).title);
      return false;
    }
    if (token !== state.fileToken) return false;

    // Make sure the sidebar shows the folder that contains this file.
    let newTree = null;
    if (state.dir !== data.dir || !state.tree) {
      try {
        newTree = await fetchJson("api/tree?path=" + encodeURIComponent(data.dir));
      } catch (err) {
        newTree = null;
      }
      if (token !== state.fileToken) return false;
    }

    endLoading();
    state.file = data;
    state.docHash = String(hash || "").replace(/^#/, "");
    if (newTree) {
      state.dir = newTree.path;
      state.tree = newTree;
      renderBreadcrumb();
      renderSidebar();
    } else {
      updateSelection();
    }

    renderDocument();
    updateTopbar();
    saveLast();
    if (push) setUrl(push, fileUrl(data.path, hash));

    if (data.kind === "html") {
      // The iframe manages its own scrolling; any #hash is applied through
      // the iframe's src.
      els.content.scrollTop = 0;
    } else if (typeof scrollTop === "number") {
      els.content.scrollTop = scrollTop;
    } else {
      els.content.scrollTop = 0;
      if (hash) {
        if (state.rawMode) {
          /* raw view has no anchors */
        } else if (!scrollToAnchor(hash)) {
          requestAnimationFrame(() => scrollToAnchor(hash));
        }
      }
    }

    if (focusContent) {
      const target = els.content.querySelector(".markdown-body, .raw-view, .html-frame");
      if (target) target.focus({ preventScroll: true });
    }
    return true;
  }

  function clearFile() {
    state.file = null;
    state.fileToken += 1;
    state.pendingLoads = 0;
    clearTimeout(state.loadingTimer);
    els.content.removeAttribute("aria-busy");
  }

  async function showFolder(dir, opts = {}) {
    const { push = "push", focus = null } = opts;
    const token = ++state.treeToken;
    els.sidebar.classList.add("is-loading");
    els.list.setAttribute("aria-busy", "true");

    let tree;
    try {
      tree = await fetchJson("api/tree?path=" + encodeURIComponent(dir));
    } catch (err) {
      if (token !== state.treeToken) return false;
      els.sidebar.classList.remove("is-loading");
      els.list.removeAttribute("aria-busy");
      if (err instanceof ApiError && [400, 403, 404].includes(err.status) && dir !== HOME) {
        toast("That folder isn't available — showing your home folder");
        return showFolder(HOME, { push: push === "push" ? "replace" : push, focus });
      }
      state.tree = null;
      state.file = null;
      updateTopbar();
      const panel = el("section", "error-panel");
      panel.setAttribute("role", "alert");
      const icon = el("div", "error-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = ICON_WARN;
      panel.append(icon, el("h2", "error-title", "Couldn't open folder"), el("p", "error-desc", (err && err.message) || "Something went wrong."));
      els.content.textContent = "";
      els.content.classList.remove("is-html");
      els.content.append(panel);
      els.list.textContent = "";
      els.list.append(el("li", "list-empty", "Folder unavailable."));
      els.summary.textContent = "";
      toast("Couldn't open folder");
      return false;
    }
    if (token !== state.treeToken) return false;

    els.sidebar.classList.remove("is-loading");
    els.list.removeAttribute("aria-busy");

    state.dir = tree.path;
    state.tree = tree;
    renderBreadcrumb();
    renderSidebar();

    const readme = findReadme(tree.entries);
    if (readme) {
      const ok = await openFile(readme.path, { push, focusContent: false });
      if (focus === "list") focusFirstEntry();
      else if (focus === "crumb") focusCurrentCrumb();
      return ok;
    }

    clearFile();
    updateSelection();
    updateTopbar();
    renderDocument();
    saveLast();
    setUrl(push, dirUrl(tree.path));

    if (focus === "list") focusFirstEntry();
    else if (focus === "crumb") focusCurrentCrumb();
    return true;
  }

  function focusCurrentCrumb() {
    const cur = els.breadcrumb.querySelector(".crumb-current");
    if (cur) cur.focus({ preventScroll: true });
  }

  async function refreshAll() {
    if (els.btnRefresh.classList.contains("is-spinning")) return;
    els.btnRefresh.classList.add("is-spinning");
    const startDir = state.dir;
    const keepPath = state.file ? state.file.path : null;
    const scroll = els.content.scrollTop;

    try {
      let tree;
      try {
        tree = await fetchJson("api/tree?path=" + encodeURIComponent(state.dir));
      } catch (err) {
        if (err instanceof ApiError && [400, 403, 404].includes(err.status) && state.dir !== HOME) {
          await showFolder(HOME, { push: "replace", focus: "list" });
          return;
        }
        toast((err && err.message) || "Could not refresh folder");
        return;
      }
      if (state.dir !== startDir) return; // user navigated elsewhere meanwhile

      state.tree = tree;
      state.dir = tree.path;
      renderBreadcrumb();
      renderSidebar();

      if (keepPath) {
        const stillListed = tree.entries.some((e) => e.type === "file" && e.path === keepPath);
        if (stillListed) {
          const ok = await openFile(keepPath, { push: false, scrollTop: scroll });
          if (!ok) setUrl("replace", dirUrl(state.dir));
        } else {
          clearFile();
          updateSelection();
          updateTopbar();
          renderDocument();
          saveLast();
          setUrl("replace", dirUrl(state.dir));
          toast("That file is no longer in this folder");
          return;
        }
      } else {
        renderDocument();
        updateTopbar();
      }
      toast("Refreshed");
    } finally {
      els.btnRefresh.classList.remove("is-spinning");
    }
  }

  // -------------------------------------------------------------------------
  // Content link handling (relative .md links, same-page anchors)
  // -------------------------------------------------------------------------

  function onContentClick(ev) {
    const a = ev.target.closest("a");
    if (!a) return;
    if (!a.dataset.mdPath) return; // external / asset / plain anchor links use native behaviour
    if (ev.defaultPrevented || isModifiedClick(ev)) return; // modified click: let the ?file=… href open a tab
    ev.preventDefault();
    const target = a.dataset.mdPath;
    const hash = a.dataset.mdHash || "";
    if (state.file && state.file.path === target) {
      const isHtml = state.file.kind === "html";
      if (hash) {
        if (state.rawMode) {
          toast("Switch off Raw to jump to a section");
          return;
        }
        if (isHtml) {
          // Re-open the preview at the anchor (the iframe is opaque-origin,
          // so the fragment is passed through its src instead of script).
          state.docHash = hash;
          renderDocument();
        } else {
          scrollToAnchor(hash);
        }
        setUrl("push", fileUrl(target, hash));
      } else if (isHtml) {
        state.docHash = "";
        renderDocument();
      } else {
        els.content.scrollTo({ top: 0, behavior: "smooth" });
      }
      return;
    }
    openFile(target, { push: "push", hash, focusContent: true });
  }

  // -------------------------------------------------------------------------
  // Toolbar actions
  // -------------------------------------------------------------------------

  function toggleRaw() {
    if (!state.file) return;
    state.rawMode = !state.rawMode;
    updateTopbar();
    renderDocument();
    els.content.scrollTop = 0;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {
      /* fall back below */
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.left = "-1000px";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  async function copyPath() {
    if (!state.file) return;
    const ok = await copyText(state.file.path);
    if (ok) {
      toast("Path copied to clipboard");
      els.btnCopy.classList.add("is-copied");
      setTimeout(() => els.btnCopy.classList.remove("is-copied"), 1300);
    } else {
      toast("Couldn't copy the path — select it in the top bar instead");
    }
  }

  // -------------------------------------------------------------------------
  // History / routing
  // -------------------------------------------------------------------------

  async function handleLocation() {
    const params = new URLSearchParams(location.search);
    const qFile = params.get("file");
    const qDir = params.get("dir");
    const hash = location.hash ? location.hash.slice(1) : "";

    if (qFile) {
      if (state.file && state.file.path === qFile) {
        if (hash && !state.rawMode) {
          if (state.file.kind === "html") {
            state.docHash = hash;
            renderDocument();
          } else {
            scrollToAnchor(hash);
          }
        }
        return;
      }
      const ok = await openFile(qFile, { push: false, hash, focusContent: true });
      if (!ok) await showFolder(safeDirname(qFile), { push: false, focus: "list" });
      return;
    }
    if (qDir) {
      const ok = await showFolder(qDir, { push: false, focus: "list" });
      if (!ok) await showFolder(HOME, { push: false, focus: "list" });
      return;
    }
    await showFolder(HOME, { push: false, focus: "list" });
  }

  async function loadTreeForSidebar(dir, fallbackFile) {
    const candidates = [];
    if (typeof dir === "string" && dir) candidates.push(dir);
    if (fallbackFile) {
      const d = safeDirname(fallbackFile);
      if (!candidates.includes(d)) candidates.push(d);
    }
    if (!candidates.includes(HOME)) candidates.push(HOME);
    for (const cand of candidates) {
      try {
        const tree = await fetchJson("api/tree?path=" + encodeURIComponent(cand));
        state.dir = tree.path;
        state.tree = tree;
        renderBreadcrumb();
        renderSidebar();
        updateTopbar();
        return tree;
      } catch (err) {
        /* try next candidate */
      }
    }
    return null;
  }

  async function init() {
    cacheEls();
    bindEvents();
    updateTopbar();

    const params = new URLSearchParams(location.search);
    const qFile = params.get("file");
    const qDir = params.get("dir");
    const hash = location.hash ? location.hash.slice(1) : "";
    const last = loadLast();

    if (qFile) {
      await loadTreeForSidebar(safeDirname(qFile));
      const ok = await openFile(qFile, { push: false, hash, focusContent: false });
      if (!ok) await showFolder(safeDirname(qFile), { push: "replace", focus: null });
      return;
    }
    if (qDir) {
      const ok = await showFolder(qDir, { push: "replace", focus: null });
      if (!ok) await showFolder(HOME, { push: "replace", focus: null });
      return;
    }
    if (last && last.file) {
      await loadTreeForSidebar(safeDirname(last.file));
      const ok = await openFile(last.file, { push: "replace", focusContent: false });
      if (!ok) await showFolder(safeDirname(last.file), { push: "replace", focus: null });
      return;
    }
    const startDir = last && last.dir ? last.dir : HOME;
    const ok = await showFolder(startDir, { push: "replace", focus: null });
    if (!ok) await showFolder(HOME, { push: "replace", focus: null });
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  function cacheEls() {
    els.filePath = document.getElementById("mv-file-path");
    els.curDir = document.getElementById("mv-cur-dir");
    els.curName = document.getElementById("mv-cur-name");
    els.btnRefresh = document.getElementById("mv-refresh");
    els.btnRaw = document.getElementById("mv-raw");
    els.btnCopy = document.getElementById("mv-copy");
    els.sidebar = document.getElementById("mv-sidebar");
    els.breadcrumb = document.getElementById("mv-breadcrumb");
    els.btnUp = document.getElementById("mv-up");
    els.btnHome = document.getElementById("mv-home");
    els.summary = document.getElementById("mv-summary");
    els.list = document.getElementById("mv-list");
    els.content = document.getElementById("mv-content");
    els.toast = document.getElementById("mv-toast");
    els.hint = document.getElementById("mv-hint");
  }

  function bindEvents() {
    els.btnRefresh.addEventListener("click", refreshAll);
    els.btnRaw.addEventListener("click", toggleRaw);
    els.btnCopy.addEventListener("click", copyPath);

    els.btnUp.addEventListener("click", () => {
      if (state.tree && state.tree.parent) {
        showFolder(state.tree.parent, { push: "push", focus: "list" });
      }
    });
    els.btnHome.addEventListener("click", () => {
      if (state.dir !== HOME) showFolder(HOME, { push: "push", focus: "list" });
    });

    els.list.addEventListener("click", onListClick);
    els.list.addEventListener("keydown", onListKeydown);
    els.content.addEventListener("click", onContentClick);
    window.addEventListener("popstate", () => {
      handleLocation();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
