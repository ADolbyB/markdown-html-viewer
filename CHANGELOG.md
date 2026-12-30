# Changelog

All notable changes to Markdown & HTML Viewer are recorded here.

## [1.1.0] — 2026-12-29

### Added

- **HTML and HTM rendering.** The file browser now lists `*.html` and `*.htm` files alongside Markdown, and selecting one shows the page in a sandboxed preview iframe.
  - The iframe has no `allow-scripts` and no `allow-same-origin`, so scripts, inline event handlers and `javascript:` links never run, and the page cannot reach the viewer's DOM, cookies or storage. The toolbar shows an "HTML preview — scripts disabled" hint while a preview is open.
  - New `GET`/`HEAD /api/raw/<path relative to /home/clawbox>` route serves files with their real web content types so a previewed page's relative stylesheets, images, fonts and links resolve. `..` segments and symlink escapes are refused with `403`, targets must stay inside `/home/clawbox`, files are capped at 20 MB, and `text/html` (plus SVG/XML) responses carry `Content-Security-Policy: sandbox`.
  - `api/tree` entries now carry `kind: "markdown" | "html"`. HTML files get a purple `</>` badge in the sidebar.
  - **Raw** shows the HTML source; **Refresh** reloads the preview; local `.html` links inside Markdown open in the viewer.
- Centered app icon and screenshots in the README; the app is now named **Markdown & HTML Viewer**.

### Changed

- The server is served through `node:http` (`createServer`) rather than `Bun.serve`, so the un-normalized request path reaches the router and `/api/raw/../../…` is rejected with `403` instead of being collapsed away.
- App renamed from "Markdown Viewer" to "Markdown & HTML Viewer" (package, manifest, UI, page title).

## [1.0.0] — 2026-12-29

### Added

- First release: ClawBox desktop app replacing the `readme-preview` command-line script.
- Built-in file browser rooted at `/home/clawbox` — folders, Markdown files (`.md`, `.markdown`, `.mdown`), breadcrumbs, Up/Home buttons, README auto-open, remembered last file.
- GitHub-style Markdown rendering via markdown-it-py + Pygments: tables, task lists, strikethrough, syntax highlighting, heading anchors, relative images, sanitized raw HTML.
- Top bar with Refresh, Raw source toggle and Copy path; keyboard navigation, ARIA labels and responsive layout.
- API routes `api/tree`, `api/file` and `api/asset`, locked to `/home/clawbox`, plus proxy-safe URLs under `/apps/markdown-viewer/`.
