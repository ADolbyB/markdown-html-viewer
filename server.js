// Markdown & HTML Viewer — ClawBox server app
// Bun built-ins only. Serves the static UI and a small JSON API for
// browsing folders and rendering Markdown files inside /home/clawbox.

import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { realpath, readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";

const APP_DIR = import.meta.dir;
const HOME_DIR = "/home/clawbox";
const HOME_REAL = await realpath(HOME_DIR).catch(() => HOME_DIR);
const PORT = Number(process.env.PORT || 4242);
const HOST = process.env.HOST || "0.0.0.0";
const PYTHON = process.env.PYTHON || "python3";
const RENDER_SCRIPT = join(APP_DIR, "render.py");

const MAX_ASSET_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_MD_BYTES = 10 * 1024 * 1024; // 10 MB
const MD_EXTENSIONS = new Set([".md", ".markdown", ".mdown"]);
const HTML_EXTENSIONS = new Set([".html", ".htm"]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/favicon.png": ["favicon.png", "image/png"],
  "/favicon.ico": ["favicon.ico", "image/x-icon"],
};

const ASSET_TYPES = {
  // Images
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  // Documents & text
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".text": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".mdown": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".rtf": "application/rtf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  // Source files are served as plain text so they cannot execute in this origin.
  ".html": "text/plain; charset=utf-8",
  ".htm": "text/plain; charset=utf-8",
  ".css": "text/plain; charset=utf-8",
  ".js": "text/plain; charset=utf-8",
  ".mjs": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  // Archives & media
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

// Types that can execute script when navigated to directly get a sandbox CSP.
const SANDBOX_CSP_TYPES = new Set(["image/svg+xml", "application/xml", "text/xml"]);

// Content types for the /api/raw/ file route. Unlike /api/asset (which serves
// HTML/CSS/JS as plain text), this route serves them with their real web types
// so a sandboxed HTML preview can load its own stylesheets, scripts-as-data,
// images and fonts. Safety comes from the sandbox, never from guessing here.
const RAW_TYPES = {
  ...ASSET_TYPES,
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".wasm": "application/wasm",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isInside(target, root) {
  if (typeof target !== "string" || typeof root !== "string") return false;
  const base = root.endsWith(sep) ? root.slice(0, -1) : root;
  return target === base || target.startsWith(base + sep);
}

function isMarkdownName(name) {
  return MD_EXTENSIONS.has(extname(name).toLowerCase());
}

function isHtmlName(name) {
  return HTML_EXTENSIONS.has(extname(name).toLowerCase());
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function jsonError(status, message) {
  return json({ error: message }, status);
}

function methodNotAllowed(allow = "GET, HEAD") {
  return json({ error: "Method not allowed." }, 405, { Allow: allow });
}

function isReadMethod(req) {
  return req.method === "GET" || req.method === "HEAD";
}

/**
 * Validate and canonicalize a requested filesystem path.
 * Returns { path } on success or { error, message } on failure.
 *   - must be an absolute path string without NUL bytes
 *   - path.resolve() must stay inside /home/clawbox (stops ".." traversal)
 *   - fs.realpath() must also stay inside /home/clawbox (stops symlink escapes)
 */
async function safeResolve(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return { error: 400, message: "Missing required 'path' parameter." };
  }
  if (rawPath.length > 4096) {
    return { error: 400, message: "Path is too long." };
  }
  if (rawPath.includes("\0")) {
    return { error: 400, message: "Invalid path." };
  }
  if (!rawPath.startsWith("/")) {
    return { error: 400, message: "Path must be absolute." };
  }

  const normalized = resolve(rawPath);
  if (!isInside(normalized, HOME_DIR) && !isInside(normalized, HOME_REAL)) {
    return { error: 403, message: "Access denied: path is outside /home/clawbox." };
  }

  let real;
  try {
    real = await realpath(normalized);
  } catch (err) {
    const code = err && err.code;
    if (code === "EACCES" || code === "EPERM") {
      return { error: 403, message: "Access denied." };
    }
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" || code === "ENAMETOOLONG") {
      return { error: 404, message: "Path not found." };
    }
    return { error: 404, message: "Path not found." };
  }

  if (!isInside(real, HOME_REAL)) {
    return { error: 403, message: "Access denied: path resolves outside /home/clawbox." };
  }
  return { path: real };
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

function compareEntries(a, b) {
  if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
  const byName = collator.compare(a.name, b.name);
  if (byName !== 0) return byName;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function fallbackHtml(raw) {
  return `<pre class="render-fallback">${escapeHtml(raw)}</pre>`;
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

async function handleTree(url) {
  const raw = url.searchParams.get("path");
  const target = raw === null || raw === "" ? HOME_DIR : raw;
  const resolved = await safeResolve(target);
  if (resolved.error) return jsonError(resolved.error, resolved.message);

  const dir = resolved.path;
  let st;
  try {
    st = await stat(dir);
  } catch {
    return jsonError(404, "Path not found.");
  }
  if (!st.isDirectory()) {
    return jsonError(400, "Path is not a folder.");
  }

  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = err && err.code;
    if (code === "EACCES" || code === "EPERM") return jsonError(403, "Access denied.");
    return jsonError(500, "Could not read folder.");
  }

  const candidates = dirents.filter((d) => !d.name.startsWith(".") && d.name !== "node_modules");
  const entries = (
    await Promise.all(
      candidates.map(async (d) => {
        const full = join(dir, d.name);
        let real;
        try {
          real = await realpath(full);
        } catch {
          return null; // broken symlink or vanished entry
        }
        // Never expose entries that resolve outside /home/clawbox.
        if (!isInside(real, HOME_REAL)) return null;
        let s;
        try {
          s = await stat(real);
        } catch {
          return null;
        }
        // Entries report their logical path (the name shown in this folder)
        // while `real` was validated above to stay inside /home/clawbox.
        if (s.isDirectory()) {
          return { name: d.name, path: full, type: "dir" };
        }
        if (s.isFile() && isHtmlName(d.name)) {
          return { name: d.name, path: full, type: "file", kind: "html" };
        }
        if (s.isFile() && isMarkdownName(d.name)) {
          return { name: d.name, path: full, type: "file", kind: "markdown" };
        }
        return null;
      }),
    )
  ).filter(Boolean);

  entries.sort(compareEntries);

  let parent = null;
  if (dir !== HOME_REAL) {
    const up = dirname(dir);
    parent = isInside(up, HOME_REAL) ? up : HOME_REAL;
  }

  return json({ path: dir, parent, entries });
}

async function runRenderer(rawText, dir) {
  let proc;
  try {
    proc = Bun.spawn([PYTHON, RENDER_SCRIPT, "--home", HOME_REAL, "--dir", dir], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
  } catch (err) {
    console.error("[markdown-viewer] could not start renderer:", err);
    return { html: fallbackHtml(rawText) };
  }

  // Start draining stdout/stderr before writing stdin so large documents
  // cannot deadlock on a full pipe buffer.
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = new Response(proc.stderr).text();
  try {
    proc.stdin.write(rawText);
    await proc.stdin.end();
  } catch (err) {
    console.error("[markdown-viewer] failed to send document to renderer:", err);
  }

  const [stdout, stderr, exitCode] = await Promise.all([stdoutPromise, stderrPromise, proc.exited]);
  if (exitCode !== 0) {
    console.error(`[markdown-viewer] render.py exited with code ${exitCode}: ${stderr.trim()}`);
    return { html: fallbackHtml(rawText) };
  }
  try {
    const parsed = JSON.parse(stdout);
    if (parsed && typeof parsed.html === "string") {
      return { html: parsed.html };
    }
  } catch (err) {
    console.error("[markdown-viewer] renderer returned invalid JSON:", err);
  }
  return { html: fallbackHtml(rawText) };
}

async function handleFile(url) {
  const resolved = await safeResolve(url.searchParams.get("path"));
  if (resolved.error) return jsonError(resolved.error, resolved.message);

  const filePath = resolved.path;
  let st;
  try {
    st = await stat(filePath);
  } catch {
    return jsonError(404, "File not found.");
  }
  if (!st.isFile()) {
    return jsonError(415, "Not a Markdown file.");
  }
  if (!isMarkdownName(filePath)) {
    return jsonError(415, "Not a Markdown file. Supported extensions: .md, .markdown, .mdown.");
  }
  if (st.size > MAX_MD_BYTES) {
    return jsonError(413, "File is too large to render (limit 10 MB).");
  }

  let rawText;
  try {
    rawText = await Bun.file(filePath).text();
  } catch (err) {
    console.error("[markdown-viewer] could not read file:", err);
    return jsonError(500, "Could not read file.");
  }
  if (rawText.charCodeAt(0) === 0xfeff) rawText = rawText.slice(1);

  const dir = dirname(filePath);
  const rendered = await runRenderer(rawText, dir);

  return json({
    path: filePath,
    name: basename(filePath),
    dir,
    html: rendered.html,
    raw: rawText,
  });
}

async function handleAsset(url) {
  const resolved = await safeResolve(url.searchParams.get("path"));
  if (resolved.error) return jsonError(resolved.error, resolved.message);

  const filePath = resolved.path;
  let st;
  try {
    st = await stat(filePath);
  } catch {
    return jsonError(404, "File not found.");
  }
  if (!st.isFile()) {
    return jsonError(404, "File not found.");
  }
  if (st.size > MAX_ASSET_BYTES) {
    return jsonError(413, "File is too large (limit 20 MB).");
  }

  const ext = extname(filePath).toLowerCase();
  const type = ASSET_TYPES[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Content-Length": String(st.size),
    "Cache-Control": "private, max-age=60",
    ...SECURITY_HEADERS,
  };
  if (SANDBOX_CSP_TYPES.has(type)) {
    headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  }
  return new Response(Bun.file(filePath), { status: 200, headers });
}

/**
 * GET/HEAD /api/raw/<path relative to /home/clawbox>
 *
 * Serves a file by URL path segments so a previewed HTML document can load
 * its relative stylesheets, images, fonts and links from the same route.
 * Security:
 *   - every segment is validated; ".." is rejected outright with 403
 *   - the realpath of the target must stay inside /home/clawbox (symlink
 *     escapes are 403)
 *   - text/html and XML/SVG responses carry `Content-Security-Policy: sandbox`
 *     (opaque origin, no scripts, no forms, no top navigation) so the
 *     document stays inert even if opened directly instead of in the iframe
 *   - 20 MB cap, X-Content-Type-Options: nosniff
 */
async function handleRaw(req, pathname) {
  const rel = pathname.slice("/api/raw".length).replace(/^\/+/, "");
  if (!rel) return jsonError(400, "Missing file path.");
  if (rel.includes("\0")) return jsonError(400, "Invalid path.");

  const segments = rel.split("/");
  if (segments.includes("..")) {
    return jsonError(403, "Access denied: '..' is not allowed in a raw file path.");
  }
  const clean = segments.filter((s) => s !== "" && s !== ".");
  if (!clean.length) return jsonError(404, "File not found.");

  // Resolve the validated segments under /home/clawbox. Because ".." was
  // rejected above this cannot leave the home folder, but check anyway.
  const candidate = resolve(HOME_REAL, ...clean);
  if (!isInside(candidate, HOME_REAL)) {
    return jsonError(403, "Access denied: path is outside /home/clawbox.");
  }

  let real;
  try {
    real = await realpath(candidate);
  } catch (err) {
    const code = err && err.code;
    if (code === "EACCES" || code === "EPERM") return jsonError(403, "Access denied.");
    return jsonError(404, "File not found.");
  }
  if (!isInside(real, HOME_REAL)) {
    return jsonError(403, "Access denied: file resolves outside /home/clawbox.");
  }

  let st;
  try {
    st = await stat(real);
  } catch {
    return jsonError(404, "File not found.");
  }
  if (!st.isFile()) return jsonError(404, "File not found.");
  if (st.size > MAX_ASSET_BYTES) {
    return jsonError(413, "File is too large (limit 20 MB).");
  }

  const ext = extname(real).toLowerCase();
  const type = RAW_TYPES[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Content-Length": String(st.size),
    // Always revalidate so the Refresh button picks up edited files.
    "Cache-Control": "no-cache",
    ...SECURITY_HEADERS,
  };
  // Defense in depth: HTML (and SVG/XML) are sandboxed at the HTTP level too,
  // with no allow-scripts / allow-same-origin tokens.
  if (type.startsWith("text/html") || SANDBOX_CSP_TYPES.has(type)) {
    headers["Content-Security-Policy"] = "sandbox";
  }
  // A sandboxed document has an opaque origin, so its @font-face requests
  // arrive as cross-origin fetches with "Origin: null". Grant CORS for those
  // only (never for scripts or plain reads) so relative fonts load.
  if (req.headers.get("origin") === "null" && req.headers.get("sec-fetch-dest") === "font") {
    headers["Access-Control-Allow-Origin"] = "null";
    headers["Vary"] = "Origin";
  }

  if (req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(Bun.file(real), { status: 200, headers });
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

async function serveStatic(fileName, contentType) {
  const file = Bun.file(join(APP_DIR, fileName));
  if (!(await file.exists())) {
    return jsonError(404, "Not found.");
  }
  const headers = { "Content-Type": contentType, ...SECURITY_HEADERS };
  headers["Cache-Control"] =
    contentType.startsWith("text/html") || fileName === "app.js" || fileName === "style.css"
      ? "no-cache"
      : "public, max-age=3600";
  return new Response(file, { status: 200, headers });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/**
 * Path portion of the request target as the client sent it, WITHOUT the
 * dot-segment normalization that `new URL()` (and Bun.serve) perform. The
 * /api/raw route needs this so that a literal "/api/raw/../../etc/hostname"
 * is recognized and rejected instead of being silently collapsed into
 * "/etc/hostname".
 */
function rawPathnameOf(rawUrl) {
  let p = String(rawUrl || "/");
  const scheme = p.indexOf("://");
  if (scheme !== -1) {
    const slash = p.indexOf("/", scheme + 3);
    p = slash === -1 ? "/" : p.slice(slash);
  }
  const q = p.indexOf("?");
  if (q !== -1) p = p.slice(0, q);
  const h = p.indexOf("#");
  if (h !== -1) p = p.slice(0, h);
  return p || "/";
}

async function route(req) {
  const url = req.url;
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return jsonError(400, "Malformed URL.");
  }

  // Un-normalized, decoded request path (keeps ".." segments visible).
  let rawDecoded;
  try {
    rawDecoded = decodeURIComponent(rawPathnameOf(req.rawUrl));
  } catch {
    return jsonError(400, "Malformed URL.");
  }

  // ClawBox may or may not strip the /apps/<folder> prefix before proxying.
  // A request for the bare app path (no trailing slash) is redirected so that
  // relative URLs in index.html resolve correctly.
  if (/^\/apps\/[^/]+$/.test(pathname)) {
    return new Response(null, {
      status: 302,
      headers: { Location: pathname + "/" + url.search, "Cache-Control": "no-store" },
    });
  }
  pathname = pathname.replace(/^\/apps\/[^/]+(?=\/)/, "");
  if (pathname === "") pathname = "/";

  // The raw-file route matches on the un-normalized path so that traversal
  // attempts such as /api/raw/../../etc/hostname reach handleRaw and get a
  // 403 instead of being normalized away by the URL parser.
  const rawPath = rawDecoded.replace(/^\/apps\/[^/]+(?=\/)/, "") || "/";
  if (rawPath === "/api/raw" || rawPath.startsWith("/api/raw/")) {
    if (!isReadMethod(req)) return methodNotAllowed();
    return handleRaw(req, rawPath);
  }

  if (pathname.startsWith("/api/")) {
    if (!isReadMethod(req)) return methodNotAllowed();
    switch (pathname) {
      case "/api/tree":
        return handleTree(url);
      case "/api/file":
        return handleFile(url);
      case "/api/asset":
        return handleAsset(url);
      default:
        return jsonError(404, "Unknown API endpoint.");
    }
  }

  const staticEntry = STATIC_FILES[pathname];
  if (staticEntry) {
    if (!isReadMethod(req)) return methodNotAllowed();
    return serveStatic(staticEntry[0], staticEntry[1]);
  }

  return jsonError(404, "Not found.");
}

// ---------------------------------------------------------------------------
// HTTP bridge
// ---------------------------------------------------------------------------
//
// The app is served through node:http (Bun's built-in implementation) rather
// than Bun.serve because node:http hands us the request target exactly as the
// client sent it, dot segments included — Bun.serve normalizes "/api/raw/../"
// before the handler runs, which would hide traversal attempts from handleRaw.

function makeReq(rawReq) {
  const rawUrl = typeof rawReq.url === "string" && rawReq.url ? rawReq.url : "/";
  let url;
  try {
    url = new URL(rawUrl, "http://localhost");
  } catch {
    url = new URL("http://localhost/");
  }
  const headers = rawReq.headers || {};
  return {
    method: String(rawReq.method || "GET").toUpperCase(),
    rawUrl,
    url,
    headers: {
      get(name) {
        const v = headers[String(name).toLowerCase()];
        if (v === undefined) return null;
        return Array.isArray(v) ? v.join(", ") : String(v);
      },
    },
  };
}

async function sendResponse(rawReq, res, response) {
  const method = String(rawReq.method || "GET").toUpperCase();
  res.statusCode = response.status;
  for (const [name, value] of response.headers) res.setHeader(name, value);
  const body = response.body ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0);
  const noBody = response.status === 204 || response.status === 304;
  if (!noBody && !response.headers.has("Content-Length")) {
    res.setHeader("Content-Length", String(body.length));
  }
  if (method === "HEAD" || noBody) res.end();
  else res.end(body);
}

const server = createServer(async (rawReq, res) => {
  let response;
  try {
    response = await route(makeReq(rawReq));
  } catch (err) {
    console.error("[markdown-viewer] unhandled error:", err);
    response = jsonError(500, "Internal server error.");
  }
  try {
    await sendResponse(rawReq, res, response);
  } catch (err) {
    console.error("[markdown-viewer] failed to send response:", err);
    try {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end('{"error":"Internal server error."}');
      } else {
        res.end();
      }
    } catch {
      /* connection already gone */
    }
  }
});

server.on("clientError", (err, socket) => {
  if (socket && socket.writable) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  }
});
server.on("error", (err) => {
  console.error("[markdown-viewer] server error:", err);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Markdown & HTML Viewer listening on http://${HOST}:${PORT} (home: ${HOME_REAL})`);
});
