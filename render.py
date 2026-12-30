#!/usr/bin/env python3
"""Render a Markdown document to GitHub-style, sanitized HTML.

Reads the Markdown source from stdin and writes {"html": "..."} as JSON to
stdout.  Invoked by server.js as:

    python3 render.py --home /home/clawbox --dir <dir of the markdown file>

The file path itself is never passed through a shell; stdin carries the
document so unusual file names cannot cause trouble.

Rendering pipeline:
  1. markdown-it-py (CommonMark + GFM tables + strikethrough + raw HTML)
     with Pygments syntax highlighting for fenced code blocks.
  2. Task-list post-processing on the token stream (- [ ] / - [x]).
  3. GitHub-style heading anchor ids.
  4. An allowlist HTML sanitizer that also rewrites relative links and
     image sources so they work over HTTP through the server's API.
"""

import argparse
import html
import json
import os
import re
import sys
import urllib.parse
from html.parser import HTMLParser

from markdown_it import MarkdownIt
from markdown_it.token import Token

try:
    from pygments import highlight as pygments_highlight
    from pygments.formatters import HtmlFormatter
    from pygments.lexers import get_lexer_by_name
    from pygments.util import ClassNotFound
    HAVE_PYGMENTS = True
except Exception:  # pragma: no cover - Pygments is optional
    HAVE_PYGMENTS = False

MD_EXTENSIONS = (".md", ".markdown", ".mdown")
HTML_EXTENSIONS = (".html", ".htm")
SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.\-]*):")
DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)"
    r"(?:;[a-z0-9=._+\-]*)*,",
    re.IGNORECASE,
)
CONTROL_RE = re.compile(r"[\x00-\x20]+")
SLUG_STRIP_RE = re.compile(r"[^\w\- ]", re.UNICODE)
HEADING_RE = re.compile(r"<h([1-6])>(.*?)</h\1>", re.DOTALL)
TAG_RE = re.compile(r"<[^>]+>")
CLASS_RE = re.compile(r"[A-Za-z][A-Za-z0-9_ -]{0,80}")
TEXT_ALIGN_RE = re.compile(r"\s*text-align\s*:\s*(left|right|center|justify)\s*;?\s*", re.I)
LANG_SAFE_RE = re.compile(r"[^A-Za-z0-9_+#.\-]")


# --------------------------------------------------------------------------
# Syntax highlighting
# --------------------------------------------------------------------------

def highlight_code(code, lang, attrs):
    """Pygments-backed highlighter for fenced code blocks."""
    if not HAVE_PYGMENTS or not lang:
        return ""
    name = LANG_SAFE_RE.sub("", lang.strip().split()[0]) if lang.strip() else ""
    if not name:
        return ""
    try:
        lexer = get_lexer_by_name(name, stripnl=False, ensurenl=False)
        out = pygments_highlight(code, lexer, HtmlFormatter(nowrap=True))
    except ClassNotFound:
        return ""
    except Exception:
        return ""
    return out[:-1] if out.endswith("\n") else out


# --------------------------------------------------------------------------
# Task lists  (- [ ] item / - [x] item)
# --------------------------------------------------------------------------

TASK_RE = re.compile(r"^\[([ xX])\](?:[ \t]+|$)")


def add_class(token, name):
    """Add a CSS class to a token once (attrJoin would duplicate it)."""
    current = token.attrGet("class") or ""
    classes = current.split()
    if name not in classes:
        classes.append(name)
        token.attrSet("class", " ".join(classes))


def task_lists_rule(state):
    """Turn leading "[ ] " / "[x] " in list items into disabled checkboxes."""
    tokens = state.tokens
    for i, tok in enumerate(tokens):
        if tok.type != "list_item_open":
            continue
        j = i + 1
        while j < len(tokens) and tokens[j].type in ("paragraph_open", "hidden_paragraph_open"):
            j += 1
        if j >= len(tokens) or tokens[j].type != "inline":
            continue
        children = tokens[j].children or []
        if not children or children[0].type != "text":
            continue
        m = TASK_RE.match(children[0].content)
        if not m:
            continue
        checked = m.group(1).lower() == "x"
        children[0].content = children[0].content[m.end():]
        checkbox = Token("html_inline", "", 0)
        checkbox.content = (
            '<input class="task-list-item-checkbox" type="checkbox" disabled'
            + (" checked" if checked else "")
            + "> "
        )
        children.insert(0, checkbox)
        add_class(tok, "task-list-item")
        # Mark the nearest enclosing list as a task list.
        depth = 0
        for k in range(i - 1, -1, -1):
            t = tokens[k].type
            if t in ("bullet_list_close", "ordered_list_close"):
                depth += 1
            elif t in ("bullet_list_open", "ordered_list_open"):
                if depth == 0:
                    add_class(tokens[k], "contains-task-list")
                    break
                depth -= 1


# --------------------------------------------------------------------------
# Heading anchors
# --------------------------------------------------------------------------

def slugify(text):
    s = re.sub(r"\s+", " ", text.strip().lower())
    s = SLUG_STRIP_RE.sub("", s)
    s = s.replace(" ", "-")
    return s or "section"


def add_heading_ids(html_text):
    used = {}

    def repl(m):
        level, inner = m.group(1), m.group(2)
        text = html.unescape(TAG_RE.sub("", inner))
        slug = slugify(text)
        count = used.get(slug, 0)
        used[slug] = count + 1
        if count:
            slug = "%s-%d" % (slug, count)
        return '<h%s id="%s">%s</h%s>' % (level, html.escape(slug, quote=True), inner, level)

    return HEADING_RE.sub(repl, html_text)


# --------------------------------------------------------------------------
# URL rewriting
# --------------------------------------------------------------------------

def is_markdown_path(path):
    return os.path.splitext(path)[1].lower() in MD_EXTENSIONS


def is_html_path(path):
    return os.path.splitext(path)[1].lower() in HTML_EXTENSIONS


class Rewriter:
    """Rewrites relative URLs so they work through the viewer's HTTP API."""

    def __init__(self, home, base_dir):
        self.home = home.rstrip("/") or "/"
        self.base_dir = base_dir
        self.prefix = self.home + "/"

    def inside_home(self, path):
        return path == self.home or path.startswith(self.prefix)

    def resolve_relative(self, pathpart):
        decoded = urllib.parse.unquote(pathpart)
        if not decoded or "\x00" in decoded:
            return None
        if decoded.startswith("/"):
            cand = os.path.normpath(decoded)
        else:
            cand = os.path.normpath(os.path.join(self.base_dir, decoded))
        return cand if self.inside_home(cand) else None

    def asset_url(self, abs_path, frag=""):
        url = "api/asset?path=" + urllib.parse.quote(abs_path, safe="/")
        if frag:
            url += "#" + frag
        return url

    def file_url(self, abs_path, frag=""):
        url = "?file=" + urllib.parse.quote(abs_path, safe="/")
        if frag:
            url += "#" + frag
        return url

    def rewrite_href(self, raw):
        """Return sanitized attribute pairs for an <a href=...>."""
        if raw is None:
            return []
        u = raw.strip()
        if not u:
            return []
        probe = CONTROL_RE.sub("", u)
        m = SCHEME_RE.match(probe)
        if m:
            scheme = m.group(1).lower()
            if scheme in ("http", "https"):
                return [("href", u), ("target", "_blank"), ("rel", "noopener noreferrer")]
            if scheme in ("mailto", "tel"):
                return [("href", u)]
            # Everything else (javascript:, data:, vbscript:, file:, ...) is dropped.
            return []
        if probe.startswith("//"):
            return [("href", u), ("target", "_blank"), ("rel", "noopener noreferrer")]
        if u.startswith("#"):
            return [("href", u)]
        base, _, frag = u.partition("#")
        pathpart, _, _query = base.partition("?")
        if pathpart == "":
            return [("href", "#" + frag if frag else "#")]
        cand = self.resolve_relative(pathpart)
        if cand is None:
            # Outside the allowed folder: leave untouched (never served).
            return [("href", u)]
        # Local Markdown and HTML files open inside the viewer (HTML in the
        # sandboxed preview); other local files open through api/asset.
        if is_markdown_path(cand) or is_html_path(cand):
            pairs = [("href", self.file_url(cand, frag)), ("data-md-path", cand)]
            if frag:
                pairs.append(("data-md-hash", frag))
            return pairs
        return [
            ("href", self.asset_url(cand, frag)),
            ("target", "_blank"),
            ("rel", "noopener noreferrer"),
        ]

    def rewrite_img_src(self, raw):
        """Return sanitized attribute pairs for an <img src=...>."""
        if raw is None:
            return []
        u = raw.strip()
        if not u:
            return []
        probe = CONTROL_RE.sub("", u)
        m = SCHEME_RE.match(probe)
        if m:
            scheme = m.group(1).lower()
            if scheme in ("http", "https"):
                return [("src", u)]
            if scheme == "data" and DATA_IMAGE_RE.match(probe):
                return [("src", u)]
            return []
        if probe.startswith("//"):
            return [("src", u)]
        base, _, frag = u.partition("#")
        pathpart, _, _query = base.partition("?")
        if pathpart == "":
            return []
        cand = self.resolve_relative(pathpart)
        if cand is None:
            return [("src", u)]
        return [("src", self.asset_url(cand, frag))]


# --------------------------------------------------------------------------
# Allowlist HTML sanitizer
# --------------------------------------------------------------------------

ALLOWED_TAGS = {
    "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "center", "cite",
    "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
    "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
    "i", "img", "input", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "pre", "q",
    "rp", "rt", "ruby", "s", "samp", "section", "small", "span", "strike", "strong", "sub",
    "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt",
    "u", "ul", "var", "wbr",
}

VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
             "param", "source", "track", "wbr"}

# Tags whose entire content is discarded.
DROP_WITH_CONTENT = {
    "script", "style", "iframe", "object", "noscript", "template", "svg", "math", "form",
    "textarea", "select", "option", "title", "head", "frameset", "applet", "canvas",
    "audio", "video", "marquee", "xmp", "plaintext", "noembed", "noframes",
}
# Void tags that are simply dropped.
DROP_VOID = {"embed", "frame", "base", "link", "meta", "param", "track", "area", "keygen"}

ATTR_RULES = {
    "a": {"title": "text", "id": "text", "name": "text", "class": "class"},
    "abbr": {"title": "text"},
    "img": {"alt": "text", "title": "text", "width": "dim", "height": "dim", "align": "align3"},
    "details": {"open": "bool", "id": "text", "class": "class"},
    "summary": {"id": "text"},
    "ol": {"start": "digits", "class": "class"},
    "ul": {"class": "class"},
    "li": {"class": "class"},
    "td": {"colspan": "digits", "rowspan": "digits", "align": "align4", "style": "textalign", "class": "class"},
    "th": {"colspan": "digits", "rowspan": "digits", "align": "align4", "style": "textalign", "class": "class"},
    "tr": {"align": "align4"},
    "p": {"align": "align4", "id": "text"},
    "div": {"align": "align4", "class": "class", "id": "text"},
    "blockquote": {"class": "class", "id": "text"},
    "span": {"class": "class", "id": "text"},
    "code": {"class": "class"},
    "pre": {"class": "class"},
    "table": {"align": "align4", "id": "text"},
    "caption": {"align": "align4"},
    "section": {"id": "text", "class": "class"},
    "figure": {"id": "text", "class": "class"},
    "col": {"span": "digits", "width": "dim"},
    "colgroup": {"span": "digits"},
}
for _h in ("h1", "h2", "h3", "h4", "h5", "h6"):
    ATTR_RULES[_h] = {"id": "text", "align": "align4", "class": "class"}


def validate_attr(kind, value):
    v = value.strip()
    if kind == "text":
        return (True, v) if len(v) <= 500 else (False, None)
    if kind == "class":
        return (True, v) if CLASS_RE.fullmatch(v) else (False, None)
    if kind == "bool":
        return (True, None)
    if kind == "digits":
        return (True, v) if re.fullmatch(r"\d{1,4}", v) else (False, None)
    if kind == "dim":
        return (True, v) if re.fullmatch(r"\d{1,5}(px|%)?", v) else (False, None)
    if kind == "align4":
        lv = v.lower()
        return (True, lv) if lv in ("left", "right", "center", "justify") else (False, None)
    if kind == "align3":
        lv = v.lower()
        return (True, lv) if lv in ("left", "right", "center") else (False, None)
    if kind == "textalign":
        m = TEXT_ALIGN_RE.fullmatch(value)
        return (True, "text-align:" + m.group(1).lower()) if m else (False, None)
    return (False, None)


def render_attrs(pairs):
    parts = []
    seen = set()
    for name, value in pairs:
        if name in seen:
            continue
        seen.add(name)
        if value is None:
            parts.append(" " + name)
        else:
            parts.append(' %s="%s"' % (name, html.escape(value, quote=True)))
    return "".join(parts)


class Sanitizer(HTMLParser):
    def __init__(self, rewriter):
        super().__init__(convert_charrefs=True)
        self.rw = rewriter
        self.out = []
        self.stack = []
        self.drop_stack = []

    # -- helpers ----------------------------------------------------------
    def _start(self, tag, attrs):
        tag = tag.lower()
        if self.drop_stack:
            if tag in DROP_WITH_CONTENT:
                self.drop_stack.append(tag)
            return
        if tag in DROP_WITH_CONTENT:
            self.drop_stack.append(tag)
            return
        if tag in DROP_VOID:
            return
        if tag not in ALLOWED_TAGS:
            return

        attrd = {}
        for k, v in attrs:
            k = k.lower()
            if k not in attrd:
                attrd[k] = "" if v is None else v

        if tag == "input":
            if attrd.get("type", "").strip().lower() == "checkbox":
                s = '<input type="checkbox" class="task-list-item-checkbox" disabled'
                if "checked" in attrd:
                    s += " checked"
                self.out.append(s + ">")
            return

        pairs = []
        if tag == "a":
            pairs.extend(self.rw.rewrite_href(attrd.get("href")))
        elif tag == "img":
            pairs.extend(self.rw.rewrite_img_src(attrd.get("src")))
            pairs.append(("loading", "lazy"))
            pairs.append(("decoding", "async"))

        rules = ATTR_RULES.get(tag, {})
        taken = {k for k, _ in pairs}
        for name, value in attrd.items():
            if name in taken:
                continue
            kind = rules.get(name)
            if kind is None:
                continue
            ok, sv = validate_attr(kind, value)
            if ok:
                pairs.append((name, sv))
                taken.add(name)

        self.out.append("<" + tag + render_attrs(pairs) + ">")
        if tag not in VOID_TAGS:
            self.stack.append(tag)

    # -- HTMLParser callbacks --------------------------------------------
    def handle_starttag(self, tag, attrs):
        self._start(tag, attrs)

    def handle_startendtag(self, tag, attrs):
        t = tag.lower()
        if self.drop_stack or t in DROP_WITH_CONTENT or t in DROP_VOID:
            return
        if t in ALLOWED_TAGS:
            self._start(t, attrs)
            if t not in VOID_TAGS:
                self.handle_endtag(t)

    def handle_endtag(self, tag):
        t = tag.lower()
        if self.drop_stack:
            if t in self.drop_stack:
                while self.drop_stack:
                    if self.drop_stack.pop() == t:
                        break
            return
        if t not in ALLOWED_TAGS or t in VOID_TAGS:
            return
        if t in self.stack:
            while self.stack:
                x = self.stack.pop()
                self.out.append("</" + x + ">")
                if x == t:
                    break

    def handle_data(self, data):
        if self.drop_stack:
            return
        self.out.append(html.escape(data, quote=False))

    def handle_comment(self, data):
        return

    def handle_decl(self, decl):
        return

    def handle_pi(self, data):
        return

    def unknown_decl(self, data):
        return


# --------------------------------------------------------------------------
# Markdown engine
# --------------------------------------------------------------------------

def build_engine():
    md = MarkdownIt(
        "commonmark",
        {
            "html": True,
            "linkify": False,
            "breaks": False,
            "typographer": False,
            "highlight": highlight_code,
        },
    )
    md.enable(["table", "strikethrough"])
    md.core.ruler.after("inline", "task_lists", task_lists_rule)
    return md


MD = build_engine()


def render_markdown(source, home, base_dir):
    rendered = MD.render(source)
    rendered = add_heading_ids(rendered)
    san = Sanitizer(Rewriter(home, base_dir))
    san.feed(rendered)
    san.close()
    return "".join(san.out).strip() + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description="Render Markdown for Markdown & HTML Viewer")
    parser.add_argument("--home", required=True, help="Allowed root folder (real path)")
    parser.add_argument("--dir", required=True, help="Folder of the Markdown file (real path)")
    args = parser.parse_args(argv)

    source = sys.stdin.buffer.read().decode("utf-8", errors="replace")
    if source.startswith("\ufeff"):
        source = source[1:]

    try:
        out = render_markdown(source, os.path.normpath(args.home), os.path.normpath(args.dir))
    except Exception as exc:  # pragma: no cover - defensive
        sys.stderr.write("render error: %s\n" % exc)
        return 1

    payload = json.dumps({"html": out}, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(payload)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
