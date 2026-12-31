<p align="center">
  <img src="favicon.png" alt="Markdown &amp; HTML Viewer desktop icon" width="128" height="128">
</p>

# Markdown & HTML Viewer

A ClawBox desktop app for browsing folders and reading Markdown files rendered GitHub-style, with a locked-down preview for local HTML pages — a graphical replacement for the `readme-preview` command-line script.

## Screenshots

<p align="center">
  <img src="docs/screenshots/markdown-view.png" alt="Markdown file rendered in the viewer" width="900">
  <br>
  <em>Markdown files rendered GitHub-style, with the folder browser on the left.</em>
</p>

<p align="center">
  <img src="docs/screenshots/html-preview.png" alt="HTML file shown in the sandboxed preview" width="900">
  <br>
  <em>An HTML page in the sandboxed preview — scripts are disabled, relative assets load.</em>
</p>

**Version 1.1.0** · see [CHANGELOG.md](CHANGELOG.md)

## Features

- **File browser sidebar** — starts at `/home/clawbox`, lists folders, Markdown files (`*.md`, `*.markdown`, `*.mdown`) and HTML files (`*.html`, `*.htm`), folders first in alphabetical order. Markdown files carry an `MD` badge and HTML files a purple `</>` badge so they are easy to tell apart. Dotfiles, dot-folders and `node_modules` are hidden; other file types are not listed.
- **Navigation** — click folders to open them, use the breadcrumb trail, the **Up** button, or the **Home** button to move around. The selected file is highlighted.
- **GitHub-style rendering** — headings with borders and anchor ids, tables (GFM), blockquotes, fenced code blocks with syntax highlighting, images, horizontal rules, links, strikethrough, and task lists (`- [ ]` / `- [x]` checkboxes).
- **HTML preview** — selecting an `.html` or `.htm` file shows the page in a **sandboxed iframe** that fills the right pane and scrolls on its own. The sandbox has no `allow-scripts` and no `allow-same-origin`, so scripts, inline event handlers (`onerror=…`, `onclick=…`) and `javascript:` links never run, and the page cannot touch the viewer's DOM, cookies or storage. The page is served from `/api/raw/…`, so its relative stylesheets, images, fonts and links resolve naturally; links to another `.html` page navigate inside the preview. The toolbar shows an **“HTML preview — scripts disabled”** hint while a preview is open. **Raw** shows the HTML source, **Refresh** reloads the preview, **Copy path** copies the file path.
- **Relative links and images** — relative image sources and local links in Markdown are rewritten through `api/asset`, so documents render with their pictures wherever they live. Links to local Markdown **and HTML** files open inside the viewer (Markdown including `#fragment` anchors, HTML in the sandboxed preview); external `http(s)` links open in a new tab.
- **Smart start state** — opening a folder that contains a `README.md` shows it automatically; otherwise a welcome panel appears with quick links to the Markdown and HTML files in the folder. The last opened file and folder are remembered in `localStorage`.
- **Top bar** — app name, current file path, preview hint, **Refresh**, **Raw** toggle (view the Markdown or HTML source), and **Copy path**.
- **Polished and accessible** — keyboard-usable file list (arrow keys, Home/End, Enter), ARIA labels, skip link, focus management, visible focus rings, responsive layout for narrow windows, and reduced-motion support.
- **Works behind the ClawBox proxy** — every URL is built relative to the current location, so the app works at `/` and under `/apps/markdown-html-viewer/` without hardcoded origins, ports or absolute URLs.

### Supported extensions

| Type | Extensions | How it is displayed |
| --- | --- | --- |
| Markdown | `.md`, `.markdown`, `.mdown` | Rendered server-side to sanitized GitHub-style HTML (`api/file`) |
| HTML | `.html`, `.htm` | Raw page in a sandboxed iframe (`api/raw/<relative path>`) |

Everything else inside `/home/clawbox` stays hidden from the browser; Markdown documents can still link to other local files, which open through `api/asset`.

## Installation

### Manual installation

Requirements: [git](https://git-scm.com/), [Bun](https://bun.sh) 1.4 or newer, and Python 3 with `markdown-it-py` and `Pygments` (see [Requirements](#requirements) below).

```bash
git clone https://github.com/ADolbyB/markdown-html-viewer.git
cd markdown-html-viewer
python3 -m pip install --user markdown-it-py pygments   # or install into a venv
bun run start
```

There are no npm packages to install — the server uses Bun built-ins only. Open <http://127.0.0.1:4242/> once it prints `Markdown & HTML Viewer listening on http://0.0.0.0:4242`.

Environment variables: `PORT` (default `4242`), `HOST` (default `0.0.0.0`) and `PYTHON` (default `python3`). The file browser is rooted at `/home/clawbox`, the ClawBox home layout this app was built for; on a machine without that folder, the sidebar starts empty.

To stop it, press `Ctrl+C`.

### Running from the project folder

```bash
cd ~/Projects/markdown-html-viewer && bun run start
```

The server listens on port `4242` (`PORT` and `HOST` environment variables can override this — e.g. `PORT=4297 bun server.js` for a test instance while ClawBox owns the live one). Open `http://127.0.0.1:4242/` — or let ClawBox start it from the desktop.

### Requirements

- [Bun](https://bun.sh) (tested with 1.4.4) — no npm dependencies; only Bun built-ins are used.
- Python 3 with:
  - `markdown-it-py` (tested with 4.3.0) — CommonMark + GFM tables/strikethrough
  - `Pygments` (tested with 2.21) — optional; code blocks render unhighlighted if missing

If the Python renderer is unavailable, the server falls back to showing the escaped Markdown source.

## Desktop registration via ClawBox

This folder is a ClawBox server app. `clawbox.json` declares it:

```json
{
  "name": "Markdown & HTML Viewer",
  "description": "Browse folders and read Markdown and HTML files — GitHub-style Markdown plus a sandboxed HTML preview",
  "kind": "server",
  "port": 4242,
  "start": "bun run start"
}
```

When Markdown & HTML Viewer is registered in ClawBox, ClawBox lists it on the desktop, starts it with `bun run start`, and proxies it at `/apps/markdown-html-viewer/`. The server tolerates the proxy either stripping or keeping the `/apps/<folder>` prefix: it redirects `/apps/<folder>` (without trailing slash) to `/apps/<folder>/` and strips the prefix before routing.

## API routes

All routes are `GET` (or `HEAD`); other methods return `405`. Errors are JSON: `{"error": "message"}`. Paths must be absolute and inside `/home/clawbox`; anything outside (including `..` traversal and symlinks that resolve outside) is rejected with `403`.

### `GET api/tree?path=<absolute path>`

Lists a folder. `path` defaults to `/home/clawbox` when omitted.

```json
{
  "path": "/home/clawbox/Documents",
  "parent": "/home/clawbox",
  "entries": [
    { "name": "research", "path": "/home/clawbox/Documents/research", "type": "dir" },
    { "name": "Travel-Packing-List.md", "path": "/home/clawbox/Documents/Travel-Packing-List.md", "type": "file", "kind": "markdown" },
    { "name": "trip-map.html", "path": "/home/clawbox/Documents/trip-map.html", "type": "file", "kind": "html" }
  ]
}
```

- Entries are folders (`type: "dir"`) and files (`type: "file"` with `kind: "markdown"` for `.md`, `.markdown`, `.mdown` or `kind: "html"` for `.html`, `.htm`), folders first, then sorted alphabetically. Dotfiles and `node_modules` are omitted; other extensions are not listed.
- `parent` is `null` at `/home/clawbox`.
- `400` missing/relative/invalid path or path is not a folder · `403` outside `/home/clawbox` · `404` not found.

### `GET api/file?path=<absolute path>`

Renders a Markdown file server-side.

```json
{
  "path": "/home/clawbox/Documents/Travel-Packing-List.md",
  "name": "Travel-Packing-List.md",
  "dir": "/home/clawbox/Documents",
  "html": "<h1 id=\"travel-packing-list\">Travel Packing List</h1>…",
  "raw": "# Travel Packing List\n…"
}
```

- `404` not found · `415` not a Markdown file (extensions `.md`, `.markdown`, `.mdown`; HTML files are previewed through `/api/raw/` instead) · `413` larger than 10 MB · `403` outside `/home/clawbox`.

### `GET api/raw/<path relative to /home/clawbox>`

Serves a file by URL path segments for the HTML preview. For example, `/api/raw/Documents/trip-map.html` serves `/home/clawbox/Documents/trip-map.html`, and a `<link rel="stylesheet" href="assets/site.css">` inside it resolves to `/api/raw/Documents/assets/site.css`.

- `GET` and `HEAD` only (`HEAD` returns the headers and `Content-Length` without a body); other methods return `405`.
- `Content-Type` is set from the extension: HTML (`text/html; charset=utf-8`), CSS, JavaScript, images (`png`, `jpg`, `gif`, `webp`, `svg`, `ico`, …), fonts (`woff`, `woff2`, `ttf`, `otf`, `eot`), JSON, XML, plain text, PDF, media and archives; unknown types fall back to `application/octet-stream`.
- Every `text/html` response carries **`Content-Security-Policy: sandbox`** (no `allow-scripts`, no `allow-same-origin`), so even opening a raw URL directly in a tab gives the page an opaque origin and blocks its scripts. SVG/XML responses get the same header.
- Responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `Cache-Control: no-cache` (so Refresh always picks up edits).
- Any `..` segment is rejected with `403`; the resolved `realpath` must stay inside `/home/clawbox` (symlink escapes are `403`). Missing files return `404`, files over 20 MB return `413`, and an empty path returns `400` — all as JSON errors.

### `GET api/asset?path=<absolute path>`

Streams the raw bytes of any file inside `/home/clawbox` — used for images and for links to non-Markdown files inside rendered Markdown.

- `Content-Type` is set from the extension: images (`png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`, `ico`, `avif`, `bmp`), documents (`pdf`, `txt`, `json`, `csv`, `xml`, `yaml`, `doc`/`docx`, `xls`/`xlsx`, `ppt`/`pptx`, `odt`, `ods`, `rtf`, …), archives and media. HTML, CSS, JS, Python and shell files are served as `text/plain` so they cannot execute.
- `404` not found or not a file · `413` larger than 20 MB · `403` outside `/home/clawbox`.

## Security scope

- **Filesystem scope:** every API path is resolved against `/home/clawbox` and canonicalized with `realpath`. Both the logical path and the real target must stay inside `/home/clawbox`; anything else returns `403`. Symlinked entries that point outside `/home/clawbox` are omitted from folder listings and rejected when requested. `/api/raw/` additionally refuses any `..` path segment outright.
- **HTML sandbox:** HTML files are only ever displayed inside `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` — no `allow-scripts`, no `allow-same-origin`, no forms, no top-level navigation. The document gets a unique opaque origin (no access to the viewer's DOM, cookies, `localStorage` or `fetch`), its `<script>` elements, inline event handlers and `javascript:` URLs never execute, and `window.open`/`target="_blank"` links at most open a new tab on a user click. As defense in depth the server also sends `Content-Security-Policy: sandbox` on every `text/html` (and SVG/XML) response from `/api/raw/`.
- **Markdown rendering:** files are rendered by `render.py` (invoked directly as `python3 render.py --home … --dir …` with an argument array — no shell is involved; the document text is passed on stdin). Raw HTML in Markdown is filtered through an allowlist sanitizer: `<script>`, `<style>`, `<iframe>`, `<object>`, `<svg>`, `<form>`, event-handler attributes and `javascript:`/`data:`/`file:` URLs are removed and text is re-escaped.
- **Assets:** files are served with `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; SVG/XML assets additionally get a sandboxing `Content-Security-Policy`. The asset and raw endpoints are capped at 20 MB, Markdown files at 10 MB.
- **Static files:** only `index.html`, `style.css`, `app.js`, `favicon.png` and `favicon.ico` are served; `server.js`, `render.py`, `clawbox.json` and `package.json` return `404`.
- **No secrets, no telemetry:** the app only reads files under `/home/clawbox` and stores the last file/folder in the browser's `localStorage`; nothing leaves the machine.

## Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| File list | `ArrowDown` / `ArrowUp` | Move to next / previous entry |
| File list | `Home` / `End` | First / last entry |
| File list | `Enter` | Open folder or file |
| File list | `ArrowRight` | Open highlighted folder |
| File list | `ArrowLeft` | Go up to the parent folder |
| Anywhere | `Tab` / `Shift+Tab` | Move through the top bar and sidebar |
| HTML preview | `Tab` | Move focus into the previewed page |

## Project structure

```
markdown-html-viewer/
├── server.js      Bun HTTP server: static UI + JSON API (/api/tree, /api/file, /api/asset, /api/raw) + path security + sandbox headers
├── render.py      Markdown → sanitized GitHub-style HTML (markdown-it-py, Pygments)
├── index.html     App shell (top bar, sidebar, content pane)
├── style.css      GitHub-style document CSS + app layout
├── app.js         Frontend: file browser, Markdown renderer + sandboxed HTML preview, routing, Raw mode, copy path, errors
├── favicon.png    App icon, 128 px (also favicon.ico)
├── docs/          demo.html (HTML preview sample) and screenshots/ used in this README
├── CHANGELOG.md   Release notes
├── LICENSE        MIT license
├── clawbox.json   ClawBox server app manifest
├── package.json   start script: bun server.js
└── README.md      This file
```

## URL scheme

- `/` — home folder (or restores the last opened file from `localStorage`)
- `?dir=<absolute folder>` — open a folder; shows its `README.md` if present
- `?file=<absolute path>#anchor` — open a Markdown or HTML file, optionally at an anchor

The browser history is updated as you navigate, so Back/Forward work as expected, including for HTML previews.

## Quick test

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4242/
curl -s 'http://127.0.0.1:4242/api/tree?path=/home/clawbox'
curl -s 'http://127.0.0.1:4242/api/file?path=/home/clawbox/Documents/Travel-Packing-List.md'
curl -sI 'http://127.0.0.1:4242/api/raw/Documents/trip-map.html'          # → text/html + Content-Security-Policy: sandbox
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:4242/api/tree?path=/etc'                 # → 403
curl -s --path-as-is -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:4242/api/raw/../../etc/hostname'  # → 403
```

To try the HTML preview, create a test page under `/home/clawbox` and open `http://127.0.0.1:4242/?file=<absolute path>`:

```html
<!doctype html>
<html><head><title>Test</title><style>h1 { color: teal; }</style></head>
<body>
  <h1>Hello from HTML</h1>
  <img src="favicon.png" alt="icon" width="64">
  <p><a href="page2.html">Next page</a></p>
  <script>document.title = "SCRIPT RAN";</script>
</body></html>
```

The heading renders teal and the image loads, while the script never runs — the toolbar hint reads **“HTML preview — scripts disabled”**.

---

## License

[MIT](LICENSE) © 2026 ADolbyB

---

## About this document

This README is itself rendered by Markdown & HTML Viewer:

- [x] Headings, lists and checkboxes
- [x] Tables and fenced code
- [x] Relative images ([icon](favicon.png))

| Route | Purpose |
| --- | --- |
| `api/tree` | Browse folders (Markdown + HTML) |
| `api/file` | Render Markdown |
| `api/raw/…` | Serve HTML previews and their assets (sandboxed) |
| `api/asset` | Images and local files referenced by Markdown |

> Stop the server with `Ctrl+C`, or let ClawBox manage it once registered.
