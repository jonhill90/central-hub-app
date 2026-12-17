#!/usr/bin/env python3
"""Draws this repository's figures as connected blocks.

Run from the repository root:
  python3 -I docs/reference/images/build.py                       writes every SVG next to this file
  python3 -I docs/reference/images/build.py --check               exits 1 if a checked-in SVG or brand_marks.json differs
  python3 -I docs/reference/images/build.py --write-marks         exports brand_marks.json from the web app's brand-icons.ts

Standard library only. The same input gives the same bytes: no time, no randomness, fixed number formats. Every colour
is a CSS variable with a light and a dark value (prefers-color-scheme), and every figure sits on its own opaque plate,
so it reads on a light or a dark page. Blocks carry symbols drawn for this repository; a block or tray that names a
product also carries its mark beside the title (spec 0065, the owner's GO-LOGOS), from brand_marks.json, and only a CC0-1.0
or MIT one (docs/reference/brand-icons-provenance.md names each one's source and licence). Names are roles only: no hostnames, addresses or zone names. The style and the strict checker
follow the platform repository's docs/reference/images/build.py (jonhill90/central-hub, spec 0017).

Counts are read from the source at build time, never typed: the loop definitions in services/loop-engine/graphs/, the
tools hub-mcp's server.py registers (and which of them are admin-gated), the web app's pages and the visual
dictionary's data. A count that drifts changes the drawing, so --check fails until the SVGs are drawn again.

The layout is checked before anything is written, and any problem fails the build, with or without --check: a figure
wider than 1000 px, any text under 13 px, a title or line that overflows its block, two blocks that overlap, a block
that straddles a tray's border, a connector that crosses a block, a tray's label or drawn text, a connector's label that
touches a block, another label or another connector, a via elbow whose two ends point different ways, a connector that
leaves or enters a block the wrong way, a directed connector with no arrowhead or one too short to hold it, text below
4.5:1 contrast in either theme (the risk badge's included), a retired count, and a brand mark that is missing from
brand_marks.json or not CC0-1.0 or MIT.
"""
import ast
import glob
import html
import json
import os
import re
import sys

OUT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(OUT, "..", "..", ".."))
MARKS_FILE = os.path.join(OUT, "brand_marks.json")
BRAND_TS = os.path.join(ROOT, "services", "web", "src", "lib", "brand-icons.ts")
e = html.escape
FONT = "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"
MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace"
MAX_W = 1000
MIN_TEXT = 13

LIGHT = dict(plate="#f5f7fb", tray="#e8eef7", **{"tray-s": "#a3b3cc"}, body="#ffffff", **{"body-s": "#9fb0c8"}, ink="#14213a",
             sub="#475772", **{"glyph-bg": "#e6edf8"}, glyph="#1d3050", casing="#f5f7fb", pill="#ffffff", shadow="#14213a",
             risk="#b3261e", **{"on-risk": "#ffffff"}, net="#0b6fb3", ctl="#a35400", git="#6d3fc7", data="#0a7a54", id="#b81b55",
             gap="#5d6b82")
DARK = dict(plate="#0f1b2d", tray="#16263d", **{"tray-s": "#2c4263"}, body="#1d3050", **{"body-s": "#35507a"}, ink="#f1f5fb",
            sub="#a9bbd4", **{"glyph-bg": "#eef3fa"}, glyph="#16263d", casing="#050b14", pill="#050b14", shadow="#050b14",
            risk="#ff6b6b", **{"on-risk": "#2a0606"}, net="#4cc3ff", ctl="#ffb347", git="#b48cff", data="#5be3b0", id="#ff7a9c",
            gap="#8fa3c2")
CSS = ("\n:root{" + ";".join(f"--{k}:{v}" for k, v in LIGHT.items()) + "}\n@media (prefers-color-scheme: dark){:root{"
       + ";".join(f"--{k}:{v}" for k, v in DARK.items()) + "}}\n")
# Text and its ground, each at 4.5:1 or more in both themes (WCAG AA for normal text); the risk badge is on-risk on risk.
CONTRAST = [("ink", "body"), ("sub", "body"), ("sub", "tray"), ("sub", "plate"), ("ink", "plate"), ("on-risk", "risk"),
            ("glyph", "glyph-bg"), ("ink", "tray")] + [(k, "pill") for k in ("net", "ctl", "git", "data", "id", "gap", "risk")]
# Connector kinds, in legend order. Colours are the platform's; the words are this repository's.
KINDS = {"net": "request or read", "ctl": "control, opt-in", "git": "run step", "data": "data", "id": "sign-in",
         "gap": "off or refused"}
# Words a figure must never say again: counts that went stale (central-hub-app spec 0061, DOC-C10 and DOC-C11).
RETIRED = ("14 tools", "nine tools", "37 tools", "6 loop graphs", "six graphs", "nine graphs", "16 loop", "dry runs only", "vps-egress off")

# Type sizes, and rough glyph widths of the system font per character, used only to check that text fits.
T_TITLE, T_SUB, T_PILL, T_TRAY, T_LEGEND = 15, 13, 13, 13, 13
W_TITLE, W_SUB, W_PILL, W_TRAY, W_HEAD = 8.4, 6.9, 7.2, 7.6, 6.9
W_MONO = 7.9  # 13 px monospace
W_TRAY_AT = 6.9  # where a tray's marks start: nearer the label's real width than W_TRAY, which only bounds it
STRIP, TILE = 8, 28
MARK, MARK_GAP, MARK_PAD = 16, 6, 8  # a brand mark: its size, the gap between two, and its distance from the title
MARK_LICENCES = ("CC0-1.0", "MIT")  # the only licences a drawn mark may carry (spec 0065)


# ---------------------------------------------------------------- live counts, read from the source
def live_counts():
    graphs = sorted(glob.glob(os.path.join(ROOT, "services", "loop-engine", "graphs", "*.json")))
    operational = 0
    for path in graphs:
        with open(path, encoding="utf-8") as f:
            if "operational loops" in json.load(f).get("description", ""):
                operational += 1
    with open(os.path.join(ROOT, "services", "mcp", "src", "hub_mcp", "server.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    tools, admin = 0, 0
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and any(isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "tool"
                                                     for d in node.decorator_list):
            tools += 1
            if re.search(r"Admins? only|admin-only|forbidden_admin_required", ast.get_docstring(node) or ""):
                admin += 1
    app = os.path.join(ROOT, "services", "web", "src", "app")
    pages = ["/"] + sorted("/" + os.path.basename(os.path.dirname(p)) for p in glob.glob(os.path.join(app, "*", "page.tsx")))
    data = os.path.join(ROOT, "services", "web", "src", "lib", "dictionary-data")
    with open(os.path.join(data, "words-entries.json"), encoding="utf-8") as f:
        words = len(json.load(f))
    with open(os.path.join(data, "pdf-terms.json"), encoding="utf-8") as f:
        terms = len(json.load(f))
    return dict(graphs=len(graphs), operational=operational, delivery=len(graphs) - operational, tools=tools, admin=admin,
                read=tools - admin, pages=pages, words=words, terms=terms, cards=words + terms)


def n(v):
    return f"{v:,}"


# ---------------------------------------------------------------- brand marks (spec 0065: drawn beside a product's name)
ENTRY = re.compile(r'^  "?([a-z-]+)"?: \{ title: "([^"]+)", source: \'([a-z-]+)\', upstream: "([^"]+)", accent: (?:true|false)'
                   r'((?:, (?:evenodd|stroke): true)*),\n    d: "([^"]+)" \},?$', re.M)
LICENCES = {"simple-icons": "CC0-1.0", "lobe-icons": "MIT", "in-house": "this repository's own"}


def marks_from_ts():
    with open(BRAND_TS, encoding="utf-8") as f:
        text = f.read()
    marks = {}
    for slug, title, source, upstream, flags, d in ENTRY.findall(text):
        m = dict(title=title, source=source, licence=LICENCES[source], upstream=upstream, d=d)
        for flag in ("evenodd", "stroke"):
            if f"{flag}: true" in flags:
                m[flag] = True
        marks[slug] = m
    about = ("Brand marks for the drawings, exported by build.py --write-marks from services/web/src/lib/brand-icons.ts "
             "(the same data as its brandMarksJson()). Each d is one 24 by 24 path copied unchanged from its source; "
             "docs/reference/brand-icons-provenance.md names every mark's source, licence and upstream file. The drawings "
             "show only the CC0-1.0 and MIT ones, beside the name of the product each stands for.")
    return (json.dumps({"about": about, "marks": dict(sorted(marks.items()))}, indent=1, ensure_ascii=False) + "\n").encode("utf-8")


def load_marks():
    try:
        with open(MARKS_FILE, encoding="utf-8") as f:
            return json.load(f)["marks"]
    except FileNotFoundError:
        return {}


def slugs(item):
    b = item.get("b") or []
    return [b] if isinstance(b, str) else list(b)


def marks_width(item):
    k = len(slugs(item))
    return MARK_PAD + k * MARK + (k - 1) * MARK_GAP if k else 0


def mark_row(x, mid, item, marks, fill):
    """The marks of a block or tray, left to right from x, centred on the height mid."""
    out = []
    for i, s in enumerate(slugs(item)):
        if s in marks:
            out.append(f'<g><title>{e(marks[s]["title"])}</title><use href="#bm-{s}" x="{x + i * (MARK + MARK_GAP):g}" '
                       f'y="{mid - MARK / 2:g}" width="{MARK}" height="{MARK}" style="color:var(--{fill})"/></g>')
    return "".join(out)


def symbol(slug, m):
    if m.get("stroke"):
        body = f'<path d="{m["d"]}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
    else:
        rule = ' fill-rule="evenodd"' if m.get("evenodd") else ""
        body = f'<path d="{m["d"]}" fill="currentColor"{rule}/>'
    return f'<symbol id="bm-{slug}" viewBox="0 0 24 24">{body}</symbol>'


# ---------------------------------------------------------------- shapes
def glyph(name):
    g = {
        # The platform's symbols this repository uses.
        "branch": '<circle cx="14" cy="12" r="4"/><circle cx="14" cy="36" r="4"/><circle cx="34" cy="18" r="4"/><path d="M14 16v16M34 22c0 8-20 4-20 10"/>',
        "term": '<rect x="6" y="10" width="36" height="28" rx="4"/><path d="M13 20l7 5-7 5M24 31h10"/>',
        "db": '<ellipse cx="24" cy="13" rx="14" ry="5"/><path d="M10 13v22c0 3 6 5 14 5s14-2 14-5V13"/>',
        "user": '<circle cx="24" cy="16" r="7"/><path d="M9 41c1-9 8-13 15-13s14 4 15 13"/>',
        "sync": '<path d="M38 20a14 14 0 0 0-26-4M10 28a14 14 0 0 0 26 4M10 12v6h6M38 36v-6h-6"/>',
        "badge": '<rect x="7" y="11" width="34" height="26" rx="4"/><circle cx="18" cy="24" r="4"/><path d="M26 21h9M26 27h7"/>',
        "gear": '<circle cx="24" cy="24" r="6"/><path d="M24 6v6M24 36v6M6 24h6M36 24h6M11 11l4 4M33 33l4 4M37 11l-4 4M15 33l-4 4"/>',
        "lock": '<rect x="10" y="22" width="28" height="18" rx="3"/><path d="M16 22v-6a8 8 0 0 1 16 0v6"/>',
        "key": '<circle cx="17" cy="24" r="8"/><path d="M25 24h17M36 24v7M42 24v5"/>',
        "box": '<path d="M24 6l16 8v20l-16 8-16-8V14zM8 14l16 8 16-8M24 22v20"/>',
        "doc": '<path d="M12 6h18l8 8v28H12zM30 6v8h8M18 24h14M18 31h14"/>',
        "link": '<path d="M20 28l8-8M17 22l-5 5a7 7 0 0 0 10 10l5-5M31 26l5-5a7 7 0 0 0-10-10l-5 5"/>',
        "cloud": '<path d="M14 34h22a8 8 0 0 0 1-16 11 11 0 0 0-21-2 9 9 0 0 0-2 18z"/>',
        "browser": '<rect x="6" y="9" width="36" height="30" rx="4"/><path d="M6 17h36M11 13h1M16 13h1M14 26h20M14 32h12"/>',
        # This repository's own.
        "gauge": '<path d="M7 34a17 17 0 0 1 34 0"/><path d="M24 34l9-11"/><circle cx="24" cy="34" r="3"/><path d="M12 22l3 2M24 17v4M36 22l-3 2"/>',
        "scales": '<path d="M24 8v31M15 40h18M9 14h30M9 14l-5 11h10zM39 14l-5 11h10z"/>',
        "diamond": '<path d="M24 6l18 18-18 18L6 24z"/><path d="M17 24h14M26 19l5 5-5 5"/>',
        "pause": '<circle cx="24" cy="24" r="17"/><path d="M19 17v14M29 17v14"/>',
        "receipt": '<path d="M12 6h24v36l-4-3-4 3-4-3-4 3-4-3-4 3z"/><path d="M18 16h12M18 23h12M18 30h7"/>',
        "clock": '<circle cx="24" cy="24" r="17"/><path d="M24 13v11l7 5"/>',
        "graph": '<circle cx="12" cy="14" r="5"/><circle cx="36" cy="12" r="5"/><circle cx="24" cy="36" r="5"/><path d="M17 14h14M15 19l7 12M34 17l-8 14"/>',
        "shield": '<path d="M24 6l15 6v11c0 10-7 16-15 19C16 39 9 33 9 23V12z"/><path d="M18 24l5 5 8-9"/>',
        "stop": '<path d="M17 6h14l11 11v14L31 42H17L6 31V17z"/><path d="M17 24h14"/>',
        "pages": '<rect x="10" y="6" width="26" height="32" rx="3"/><path d="M16 14h14M16 21h14M16 28h8M36 12h4v30H16v-4"/>',
    }
    if name.startswith("bars"):  # a trust grade: n of four rising bars filled
        k = int(name[4:])
        out = ""
        for j in range(4):
            h = 8 + j * 8
            fill = ' style="fill:var(--glyph)"' if j < k else ""
            out += f'<rect x="{7 + j * 9}" y="{40 - h}" width="6" height="{h}" rx="1.5"{fill}/>'
        return out
    return g[name]


def port(nd, side, off=0):
    x, y, w, h = nd["x"], nd["y"], nd["w"], nd["h"]
    return {"L": (x, y + h / 2 + off), "R": (x + w, y + h / 2 + off), "T": (x + w / 2 + off, y), "B": (x + w / 2 + off, y + h)}[side]


def route(p, sa, q, sb, via=None):
    hz = lambda s: s in "LR"
    if via is not None:
        if hz(sa) and hz(sb):
            return [p, (via, p[1]), (via, q[1]), q]
        if not hz(sa) and not hz(sb):
            return [p, (p[0], via), (q[0], via), q]
        raise ValueError("a via elbow needs two horizontal or two vertical ends")
    if hz(sa) and hz(sb):
        if abs(p[1] - q[1]) < 1:
            return [p, q]
        m = (p[0] + q[0]) / 2
        return [p, (m, p[1]), (m, q[1]), q]
    if not hz(sa) and not hz(sb):
        if abs(p[0] - q[0]) < 1:
            return [p, q]
        m = (p[1] + q[1]) / 2
        return [p, (p[0], m), (q[0], m), q]
    if hz(sa):
        return [p, (q[0], p[1]), q]
    return [p, (p[0], q[1]), q]


def rounded(pts, r=12):
    d = f"M{pts[0][0]:.1f} {pts[0][1]:.1f}"
    for i in range(1, len(pts) - 1):
        (x0, y0), (x1, y1), (x2, y2) = pts[i - 1], pts[i], pts[i + 1]
        l1 = max(abs(x1 - x0) + abs(y1 - y0), 1e-6)
        l2 = max(abs(x2 - x1) + abs(y2 - y1), 1e-6)
        rr = min(r, l1 / 2, l2 / 2)
        d += f" L{x1 - (x1 - x0) / l1 * rr:.1f} {y1 - (y1 - y0) / l1 * rr:.1f} Q{x1:.1f} {y1:.1f} {x1 + (x2 - x1) / l2 * rr:.1f} {y1 + (y2 - y1) / l2 * rr:.1f}"
    return d + f" L{pts[-1][0]:.1f} {pts[-1][1]:.1f}"


def longest(pts):
    return max(range(len(pts) - 1), key=lambda i: abs(pts[i + 1][0] - pts[i][0]) + abs(pts[i + 1][1] - pts[i][1]))


def overlaps(a, b, pad=0):
    return a[0] < b[0] + b[2] + pad and b[0] < a[0] + a[2] + pad and a[1] < b[1] + b[3] + pad and b[1] < a[1] + a[3] + pad


def inside(a, b):
    return b[0] <= a[0] and a[0] + a[2] <= b[0] + b[2] and b[1] <= a[1] and a[1] + a[3] <= b[1] + b[3]


def luminance(hexcol):
    def ch(c):
        c = int(c, 16) / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(hexcol[i:i + 2]) for i in (1, 3, 5))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def badge(cx, cy, label):
    return (f'<circle cx="{cx}" cy="{cy}" r="11" style="fill:var(--risk);stroke:var(--plate)" stroke-width="2"/>'
            f'<text x="{cx}" y="{cy + 4.5}" text-anchor="middle" font-size="13" font-weight="700" style="fill:var(--on-risk)">{label}</text>')


def block_height(lines):
    return 16 + (19 + 17 * (lines - 1) if lines else 0)


def tray_label(g):
    """Where a tray's label goes: left or (lr) right, and the rectangle it and its marks cover."""
    words = W_TRAY * len(g["label"]) + marks_width(g)
    lx = g["x"] + g["w"] - 14 - words if g.get("lr") else g["x"] + 14
    return lx, (lx - 6, g["y"] + 6, words + 12, 26)


def txt(x, y, s, size=13, weight=None, fill="sub", anchor=None, mono=False):
    """Drawn text, and the rectangle it covers, for the layout check."""
    per = W_MONO if mono else (size * (0.56 if weight else 0.53))
    w = per * len(s)
    left = x - w / 2 if anchor == "middle" else (x - w if anchor == "end" else x)
    attrs = (f' font-weight="{weight}"' if weight else "") + (f' text-anchor="{anchor}"' if anchor else "") + \
        (f' font-family="{MONO}"' if mono else "")
    return (f'<text x="{x:g}" y="{y:g}" font-size="{size}"{attrs} style="fill:var(--{fill})">{e(s)}</text>',
            (left, y - size * 0.8, w, size * 1.05))


def wrap(items, width, sep=" · "):
    """Join items into lines no wider than width px of sub text."""
    lines, cur = [], ""
    for it in items:
        nxt = it if not cur else cur + sep + it
        if W_SUB * len(nxt) > width and cur:
            lines.append(cur)
            cur = it
        else:
            cur = nxt
    return lines + ([cur] if cur else [])


# ---------------------------------------------------------------- the drawing and its checks
def draw(spec, problems, marks=None):
    W, H = spec["size"]
    name = spec["file"]
    if W > MAX_W:
        problems.append(f"{name}: {W} px wide, more than {MAX_W}")
    head = spec["sub"].split("|")
    top = 70 + 18 * (len(head) - 1)
    nodes = {k: dict(v, w=v.get("w", 200), h=v.get("h", 64)) for k, v in spec["nodes"].items()}
    groups = spec.get("groups", {})
    boxes = []  # (what, rect) for the layout check
    rects = {}
    for k, g in groups.items():
        nodes[k] = dict(x=g["x"], y=g["y"], w=g["w"], h=g["h"])
        rects[f"tray {k}"] = (g["x"], g["y"], g["w"], g["h"])
        _, lr = tray_label(g)
        boxes.append((f"tray {k} label", lr))
        if lr[0] < g["x"] + 4 or lr[0] + lr[2] > g["x"] + g["w"] - (36 if g.get("badge") else 4):
            problems.append(f"{name}: tray {k}'s label is wider than the tray")
    marks = marks or {}
    used = sorted({s for item in list(spec["nodes"].values()) + list(groups.values()) for s in slugs(item)})
    for slug in used:
        if slug not in marks:
            problems.append(f"{name}: no mark {slug!r} in brand_marks.json")
        elif marks[slug]["licence"] not in MARK_LICENCES:
            problems.append(f"{name}: mark {slug!r} is {marks[slug]['licence']}, not CC0-1.0 or MIT")
    used = [s for s in used if s in marks]
    kinds = sorted({ed[4] for ed in spec["edges"]}, key=list(KINDS).index)
    defs = [symbol(s, marks[s]) for s in used]
    defs += [f'<marker id="ah-{kd}" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">'
             f'<path d="M0 1L12 6L0 11z" style="fill:var(--{kd})"/></marker>' for kd in kinds if kd != "gap"]
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="{FONT}" role="img" aria-labelledby="t d">',
         f"<title id=\"t\">{e(spec['title'])}</title><desc id=\"d\">{e(spec['desc'])}</desc>",
         f"<style>{CSS}</style>",
         "<defs>" + "".join(defs) + "</defs>",
         f'<rect width="{W}" height="{H}" rx="18" style="fill:var(--plate)"/>',
         f'<text x="28" y="40" font-size="20" font-weight="700" style="fill:var(--ink)">{e(spec["title"])}</text>']
    if 28 + 11.2 * len(spec["title"]) > W - 28:
        problems.append(f"{name}: the title is wider than the figure")
    for i, line in enumerate(head):
        o.append(f'<text x="28" y="{64 + 18 * i}" font-size="13" style="fill:var(--sub)">{e(line)}</text>')
        if 28 + W_HEAD * len(line) > W - 28:
            problems.append(f"{name}: subtitle line {i + 1} is wider than the figure")
    for k, g in groups.items():
        risk = g.get("risk")
        stroke = "var(--risk)" if risk else "var(--tray-s)"
        dash = "8 5" if risk else "2 7"
        lx, _ = tray_label(g)
        o.append(f'<rect x="{g["x"]}" y="{g["y"]}" width="{g["w"]}" height="{g["h"]}" rx="16" style="fill:var(--tray);stroke:{stroke}" stroke-width="2" stroke-dasharray="{dash}" stroke-linecap="round"/>')
        o.append(f'<text x="{lx:g}" y="{g["y"] + 24}" font-size="{T_TRAY}" font-weight="700" style="fill:var(--sub)">{e(g["label"])}</text>')
        o.append(mark_row(lx + W_TRAY_AT * len(g["label"]) + MARK_PAD, g["y"] + 19, g, marks, "ink"))
        if g.get("badge"):
            o.append(badge(g["x"] + g["w"] - 22, g["y"] + 22, g["badge"]))
    drawn = spec.get("drawn", [])
    o += [svg for svg, _, layer in drawn if layer == "under"]
    labels, pills, runs = [], [], []
    for ed in spec["edges"]:
        a, sa, b, sb, kind, lab = ed[:6]
        opt = ed[6] if len(ed) > 6 else {}
        what = f"{a}->{b}"
        p = port(nodes[a], sa, opt.get("oa", 0))
        q = port(nodes[b], sb, opt.get("ob", 0))
        try:
            pts = route(p, sa, q, sb, opt.get("via"))
        except ValueError as err:
            problems.append(f"{name}: connector {what}: {err}")
            continue
        segs = [(s, t) for s, t in zip(pts, pts[1:]) if abs(t[0] - s[0]) + abs(t[1] - s[1]) > 0.5]
        out = {"L": (-1, 0), "R": (1, 0), "T": (0, -1), "B": (0, 1)}
        (s0, t0), (s1, t1) = segs[0], segs[-1]
        if (t0[0] - s0[0]) * out[sa][0] + (t0[1] - s0[1]) * out[sa][1] <= 0:
            problems.append(f"{name}: connector {what} leaves its {sa} side the wrong way")
        if (t1[0] - s1[0]) * out[sb][0] + (t1[1] - s1[1]) * out[sb][1] >= 0:
            problems.append(f"{name}: connector {what} enters its {sb} side the wrong way")
        directed = kind != "gap"
        if directed and abs(t1[0] - s1[0]) + abs(t1[1] - s1[1]) < 20:
            problems.append(f"{name}: connector {what}'s last straight stretch is shorter than its arrowhead")
        runs.append((what, {f"node {a}", f"node {b}"}, pts))
        d = rounded(pts)
        col = f"var(--{kind})"
        if kind == "gap":
            o.append(f'<path d="{d}" fill="none" style="stroke:{col}" stroke-width="3" stroke-dasharray="3 8" stroke-linecap="round"/>')
        else:
            o.append(f'<path d="{d}" fill="none" style="stroke:var(--casing)" stroke-width="8" stroke-linecap="round"/>')
            dash = ' stroke-dasharray="10 7"' if kind == "data" else ""
            o.append(f'<path d="{d}" fill="none" style="stroke:{col}" stroke-width="3.5" stroke-linecap="round"{dash} marker-end="url(#ah-{kind})"/>')
            o.append(f'<circle cx="{pts[0][0]:.1f}" cy="{pts[0][1]:.1f}" r="6" style="fill:var(--casing)"/><circle cx="{pts[0][0]:.1f}" cy="{pts[0][1]:.1f}" r="3.5" style="fill:{col}"/>')
        if lab:
            w = 14 + W_PILL * len(lab)
            if "at" in opt:
                mx, my = opt["at"]
            else:
                i = longest(pts)
                (x0, y0), (x1, y1) = pts[i], pts[i + 1]
                if directed and i == len(pts) - 2:  # keep the label off the arrowhead
                    nn = max(abs(x1 - x0) + abs(y1 - y0), 1e-6)
                    x1, y1 = x1 - (x1 - x0) / nn * 18, y1 - (y1 - y0) / nn * 18
                mx, my = (x0 + x1) / 2, (y0 + y1) / 2
                room = abs(x1 - x0) - w if abs(y1 - y0) < 0.5 else abs(y1 - y0) - 22
                if room < 16:
                    problems.append(f"{name}: label {lab!r} is longer than its connector's straight stretch")
            rect = (mx - w / 2, my - 11, w, 22)
            if directed:
                ux, uy = (t1[0] - s1[0]), (t1[1] - s1[1])
                nn = max(abs(ux) + abs(uy), 1e-6)
                bx, by = t1[0] - ux / nn * 14, t1[1] - uy / nn * 14
                tip = (min(bx, t1[0]) - 6, min(by, t1[1]) - 6, abs(t1[0] - bx) + 12, abs(t1[1] - by) + 12)
                if overlaps(rect, tip):
                    problems.append(f"{name}: label {lab!r} covers its connector's arrowhead")
            for other, rp, _ in pills:
                if overlaps(rect, rp, 2):
                    problems.append(f"{name}: label {lab!r} overlaps label {other!r}")
            pills.append((lab, rect, what))
            if rect[0] < 4 or rect[0] + rect[2] > W - 4:
                problems.append(f"{name}: label {lab!r} leaves the plate")
            labels.append(f'<rect x="{rect[0]:.1f}" y="{rect[1]:.1f}" width="{w:.1f}" height="22" rx="11" style="fill:var(--pill);stroke:{col}" stroke-width="1.2"/>'
                          f'<text x="{mx:.1f}" y="{my + 4.5:.1f}" text-anchor="middle" font-size="{T_PILL}" font-weight="600" style="fill:{col}">{e(lab)}</text>')
    for k in spec["nodes"]:
        nd = nodes[k]
        x, y, w, h = nd["x"], nd["y"], nd["w"], nd["h"]
        boxes.append((f"node {k}", (x, y, w, h + 4)))
        rects[f"node {k}"] = (x, y, w, h + 4)
        if x < 8 or y < top + 14 or x + w > W - 8 or y + h + 4 > H - 44:
            problems.append(f"{name}: node {k} leaves the drawing area")
        acc = f"var(--{nd.get('kind', 'net')})"
        risk = nd.get("risk")
        stroke = "var(--risk)" if risk else "var(--body-s)"
        sw = 3 if risk else 1.5
        dash = ' stroke-dasharray="7 5"' if nd.get("planned") else ""
        o.append(f'<g><rect x="{x}" y="{y + 4}" width="{w}" height="{h}" rx="12" style="fill:var(--shadow)" opacity=".22"/>'
                 f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" style="fill:var(--body);stroke:{stroke}" stroke-width="{sw}"{dash}/>'
                 f'<path d="M{x} {y + 12}a12 12 0 0 1 12-12h{w - 24}a12 12 0 0 1 12 12v{STRIP - 12}H{x}z" style="fill:{acc}"/>')
        cy = y + STRIP + (h - STRIP) / 2
        o.append(f'<rect x="{x + 10}" y="{cy - TILE / 2:.1f}" width="{TILE}" height="{TILE}" rx="7" style="fill:var(--glyph-bg)"/>')
        o.append(f'<g transform="translate({x + 13:.1f} {cy - 11:.1f}) scale(0.458)" fill="none" style="stroke:var(--glyph)" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">{glyph(nd["glyph"])}</g>')
        tx = x + 10 + TILE + 10
        sub = nd.get("s", "").split("|") if nd.get("s") else []
        block = block_height(len(sub))
        if block + 12 > h - STRIP:
            problems.append(f"{name}: node {k} has more lines than its height holds")
        y0 = cy - block / 2 + 12
        title = nd["t"]
        avail = w - (tx - x) - 8 - (10 if nd.get("badge") else 0)
        if W_TITLE * len(title) + marks_width(nd) > avail or any(W_SUB * len(s) > avail for s in sub):
            problems.append(f"{name}: text overflows node {k}")
        o.append(f'<text x="{tx}" y="{y0:.1f}" font-size="{T_TITLE}" font-weight="700" style="fill:var(--ink)">{e(title)}</text>')
        o.append(mark_row(tx + W_TITLE * len(title) + MARK_PAD, round(y0 - 5.5, 1), nd, marks, "ink"))
        for i, line in enumerate(sub):
            o.append(f'<text x="{tx}" y="{y0 + 19 + i * 17:.1f}" font-size="{T_SUB}" style="fill:var(--sub)">{e(line)}</text>')
        if nd.get("badge"):
            o.append(badge(x + w - 4, y + 2, nd["badge"]))
        o.append("</g>")
    o += labels
    o += [svg for svg, _, layer in drawn if layer == "over"]
    for i, (_, r, _) in enumerate(drawn):
        if r is None:
            continue
        boxes.append((f"drawn {i}", r))
        if r[0] < 8 or r[0] + r[2] > W - 8:
            problems.append(f"{name}: drawn text {i} leaves the plate")
    # Blocks and trays nest or stay apart: a block half in a tray says it is somewhere it is not.
    for k, g in groups.items():
        t = rects[f"tray {k}"]
        for what, r in rects.items():
            if what != f"tray {k}" and overlaps(r, t) and not inside(r, t) and not inside(t, r):
                problems.append(f"{name}: {what} straddles tray {k}'s border")
        if t[0] < 8 or t[1] < top + 14 or t[0] + t[2] > W - 8 or t[1] + t[3] > H - 44:
            problems.append(f"{name}: tray {k} leaves the drawing area")
    for i, (wa, ra) in enumerate(boxes):
        for wb, rb in boxes[i + 1:]:
            if overlaps(ra, rb):
                problems.append(f"{name}: {wa} overlaps {wb}")
        for lab, rp, _ in pills:
            if overlaps(ra, rp):
                problems.append(f"{name}: label {lab!r} overlaps {wa}")
    # A connector may touch only its own two ends: never another block, a tray's label, drawn text, or another
    # connector's label.
    for what, ends, pts in runs:
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            seg = (min(x0, x1) - 2, min(y0, y1) - 2, abs(x1 - x0) + 4, abs(y1 - y0) + 4)
            for wb, rb in boxes:
                if wb not in ends and overlaps(seg, rb):
                    problems.append(f"{name}: connector {what} crosses {wb}")
            for lab, rp, own in pills:
                if own != what and overlaps(seg, rp):
                    problems.append(f"{name}: connector {what} crosses label {lab!r}")
    lx = 28
    for kd in kinds:
        col = f"var(--{kd})"
        if kd == "gap":
            o.append(f'<path d="M{lx} {H - 26}h30" style="stroke:{col}" stroke-width="3" stroke-linecap="round" stroke-dasharray="3 8"/>')
        else:
            dash = ' stroke-dasharray="10 7"' if kd == "data" else ""
            o.append(f'<path d="M{lx} {H - 26}h30" style="stroke:{col}" stroke-width="3.5"{dash} marker-end="url(#ah-{kd})"/>')
        o.append(f'<text x="{lx + 40}" y="{H - 21}" font-size="{T_LEGEND}" style="fill:var(--sub)">{KINDS[kd]}</text>')
        lx += 64 + W_SUB * len(KINDS[kd])
    for key, shape in (("legend_risk", 'style="fill:var(--body);stroke:var(--risk)" stroke-width="3"'),
                       ("legend_planned", 'fill="none" style="stroke:var(--sub)" stroke-width="1.5" stroke-dasharray="5 4"')):
        if spec.get(key):
            o.append(f'<rect x="{lx:g}" y="{H - 36}" width="26" height="20" rx="5" {shape}/>'
                     f'<text x="{lx + 34:g}" y="{H - 21}" font-size="{T_LEGEND}" style="fill:var(--sub)">{e(spec[key])}</text>')
            lx += 56 + W_SUB * len(spec[key])
    if lx > W - 20:
        problems.append(f"{name}: the legend is wider than the figure")
    o.append("</svg>")
    svg = "\n".join(o) + "\n"
    for size in re.findall(r'font-size="([0-9.]+)"', svg):
        if float(size) < MIN_TEXT:
            problems.append(f"{name}: text at {size} px, under {MIN_TEXT} px")
            break
    for path in re.findall(r'<path d="[^"]*" fill="none" style="stroke:var\(--(?!casing|gap)[a-z]+\)" stroke-width="3.5"[^>]*>', svg):
        if "marker-end=" not in path:
            problems.append(f"{name}: a directed connector has no arrowhead")
    for word in RETIRED:
        if word in svg:
            problems.append(f"{name}: says {word!r}, a retired count")
    return svg


def check_contrast(problems):
    for theme, pal in (("light", LIGHT), ("dark", DARK)):
        for fg, bg in CONTRAST:
            r = contrast(pal[fg], pal[bg])
            if r < 4.5:
                problems.append(f"colours: --{fg} on --{bg} is {r:.2f}:1 in the {theme} theme, under 4.5:1")


# ---------------------------------------------------------------- the figures
def figures(c, problems):
    pages = c["pages"]
    page_lines = wrap(pages, 296 - 56)
    # ------------------------------------------------------------ 1. the three services and what they use
    overview = dict(
        file="central-hub-app-overview.svg", title="central-hub-app: three services and what they use", size=(1000, 954),
        sub=(f"A person uses the web cockpit, an agent uses hub-mcp's {c['tools']} tools ({c['read']} read, {c['admin']} admin-gated),"
             f"|and both reach loop-engine only through its HTTP API. Stores are the platform's; VPS goes via vps-egress."),
        desc=(f"A person in a browser reaches the web app over HTTPS: its {len(pages)} pages ({', '.join(pages)}), the /dictionary "
              f"of {n(c['cards'])} cards ({n(c['words'])} words and {n(c['terms'])} terms), the /api/v1 contract with one data client "
              f"and the sign-in guard, which signs in against the platform's Keycloak. An agent reaches hub-mcp with a bearer token: "
              f"{c['tools']} tools, {c['read']} that read and {c['admin']} admin-gated tools that call loop-engine (gateway_invoke "
              f"an allowed external MCP server instead) and never write a database. Both call loop-engine's serve API, which validates and runs {c['graphs']} loop definitions "
              f"({c['delivery']} delivery and {c['operational']} operational) with a checkpointed runner, a scheduler and live boxes. "
              f"All three keep their data in facts-db, PostgreSQL 16 with the bi-temporal fact graph and schema loop. "
              f"OmniRoute, Paperclip and OpenClaw on the VPS are reached one way from c1 through the vps-egress proxy."),
        groups={
            "web": dict(x=14, y=250, w=320, h=434, label="services/web", b="nextjs"),
            "le": dict(x=344, y=250, w=312, h=434, label="services/loop-engine", b="python"),
            "mcp": dict(x=666, y=250, w=320, h=434, label="services/mcp: hub-mcp", b=["python", "mcp"]),
            "plat": dict(x=14, y=764, w=972, h=132, label="From the platform", lr=True),
        },
        nodes={
            "person": dict(x=14, y=110, w=230, h=76, t="A person", s="in a browser|signs in with OIDC", glyph="user"),
            "omni": dict(x=490, y=110, w=220, h=76, t="VPS: OmniRoute", s="Paperclip · OpenClaw|via vps-egress proxy", glyph="cloud", kind="net"),
            "agent": dict(x=756, y=110, w=230, h=76, t="An agent", s="an MCP client|Claude Code, Codex", glyph="term", b=["claude", "codex"]),
            "pages": dict(x=26, y=290, w=296, h=block_height(len(page_lines) + 1) + 24,
                          t=f"{len(pages)} pages", s="|".join(page_lines + [f"{n(c['cards'])} dictionary cards"]), glyph="pages"),
            "api": dict(x=26, y=0, w=296, h=76, t="/api/v1, one client", s="OpenAPI contract|loop control: admins only", glyph="link"),
            "guard": dict(x=26, y=0, w=296, h=76, t="Sign-in guard", s="HUB_AUTH=oidc|session cookie", glyph="lock", kind="id"),
            "graphs": dict(x=356, y=290, w=288, h=92, t=f"{c['graphs']} loop definitions",
                           s=f"{c['delivery']} delivery, {c['operational']} operational|checked V01 to V08|bundled JSON files", glyph="branch", kind="git"),
            "serve": dict(x=356, y=0, w=288, h=92, t="serve: the HTTP API", s="runs: start, steer, answer|resume, fork, effects|workbench, vault, boxes", glyph="gauge", kind="ctl"),
            "runner": dict(x=356, y=0, w=288, h=92, t="Runner, scheduler", s="checkpoints, judge panels|PAUSED_ASK, then resume|live boxes in hub-agents", glyph="scales", kind="git"),
            "read": dict(x=678, y=290, w=296, h=108, t=f"Read tools: {c['read']}", s="hub_orient · notebook · c1|GitHub · facts · loops · tasks|RAG · gateway · capabilities", glyph="doc"),
            "adm": dict(x=678, y=0, w=296, h=108, t=f"Admin-gated tools: {c['admin']}", s="loop: start, steer, approve|work: create, claim, update|hand off, release, comment|facts_assert · chat · gateway", glyph="sync", kind="ctl"),
            "oauth": dict(x=678, y=0, w=296, h=76, t="OAuth bearer check", s="tokens issued by Keycloak|refusals name the metadata", glyph="shield", kind="id"),
            "kc": dict(x=30, y=804, w=180, h=76, t="Keycloak", s="OIDC sign-in|hub-mcp's tokens", glyph="key", kind="id"),
            "fdb": dict(x=226, y=804, w=534, h=76, t="facts-db: PostgreSQL 16", s="bi-temporal fact graph|schema loop: runs, steps, tasks, effects, runtime facts", glyph="db", kind="data", b="postgres"),
            "src": dict(x=776, y=804, w=194, h=76, t="Read sources", s="notebook checkout|c1 API · GitHub", glyph="doc", b="github"),
        },
        edges=[
            ("person", "B", "web", "T", "net", "HTTPS", {"oa": 51, "ob": 6}),
            ("agent", "B", "mcp", "T", "net", "bearer", {"oa": 29, "ob": 74}),
            ("le", "T", "omni", "B", "ctl", "vps-egress", {"oa": 100}),
            ("api", "R", "serve", "L", "ctl", "", {}),
            ("adm", "L", "serve", "R", "ctl", "", {}),
            ("serve", "T", "graphs", "B", "git", "", {}),
            ("serve", "B", "runner", "T", "git", "", {}),
            ("guard", "B", "kc", "T", "id", "OIDC", {"oa": -54}),
            ("web", "B", "fdb", "T", "data", "reads", {"oa": 126, "ob": -193}),
            ("le", "B", "fdb", "T", "data", "checkpoints", {"oa": 0, "ob": 7}),
            ("mcp", "B", "fdb", "T", "data", "reads", {"oa": -126, "ob": 207}),
            ("mcp", "B", "src", "T", "net", "reads", {"oa": -26, "ob": -73}),
        ],
    )
    # Stack each service's blocks, so the two control connectors into serve run straight.
    nd = overview["nodes"]
    nd["api"]["y"] = nd["pages"]["y"] + nd["pages"]["h"] + 20
    nd["guard"]["y"] = nd["api"]["y"] + nd["api"]["h"] + 20
    nd["serve"]["y"] = nd["api"]["y"] + nd["api"]["h"] / 2 - nd["serve"]["h"] / 2
    nd["runner"]["y"] = nd["serve"]["y"] + nd["serve"]["h"] + 30
    nd["adm"]["y"] = nd["api"]["y"] + nd["api"]["h"] / 2 - nd["adm"]["h"] / 2
    nd["oauth"]["y"] = nd["adm"]["y"] + nd["adm"]["h"] + 20

    # ------------------------------------------------------------ 2. one run, from POST /runs to the fact graph
    lifecycle = dict(
        file="loop-engine-lifecycle.svg", title="loop-engine: one run, from POST /runs to the fact graph", size=(1000, 900),
        sub=("Guards refuse before a slot is taken. Every settled step is written before the next. A run stops paused,"
             "|delivered, aborted or failed, always with a receipt. Live runs are allowed on c1, behind loop-engine's live switch."),
        desc=("Row 1: a caller (the web app, hub-mcp, the CLI or the scheduler) sends POST /runs. The pressure gate refuses with 503 "
              "under load, low memory or swapping, or when it cannot read them. The changed_files check refuses with 409 when the "
              "files overlap an open run, unless a force reason is recorded. The graph is validated, then the run takes a slot, "
              "or gets 429 when every slot is taken. Row 2: the runner walks checkpointed nodes: script checks, a worker, a diamond "
              "that routes on risk facts, and a judge panel of blind judges run in parallel and joined. A failing panel sends the "
              "worker another bounded round. Row 3: a panel that escalates, or passes a high-risk change, reaches an ask, which "
              "pauses the run as PAUSED_ASK until a person answers and it is resumed; a passing panel or a yes delivers the run "
              "with a SHA-256 receipt, which emit-facts turns into append-only SQL that the loader applies to facts-db."),
        legend_risk="a refusal",
        groups={
            "g1": dict(x=14, y=114, w=972, h=224, label="1. POST /runs: fail-closed guards, before a slot is taken"),
            "g2": dict(x=14, y=388, w=972, h=236, label="2. Checkpointed walk", lr=True),
            "panel": dict(x=610, y=438, w=364, h=170, label="judge_panel"),
            "g3": dict(x=14, y=700, w=972, h=150, label="3. Stop, deliver and record", lr=True),
        },
        nodes={
            "caller": dict(x=30, y=154, w=172, h=76, t="Caller", s="web app, hub-mcp|CLI or scheduler", glyph="user"),
            "gate": dict(x=224, y=154, w=172, h=76, t="Pressure gate", s="load, memory|swap, or 503", glyph="gauge", kind="ctl"),
            "coll": dict(x=418, y=154, w=172, h=76, t="changed_files", s="overlaps a run?|409, or a reason", glyph="shield", kind="ctl"),
            "val": dict(x=612, y=154, w=172, h=76, t="Validate", s="checks V01-V08|invalid: refused", glyph="doc", kind="ctl"),
            "slot": dict(x=806, y=154, w=168, h=76, t="Takes a slot", s="RUNNING|429 when full", glyph="clock", kind="git"),
            "r503": dict(x=224, y=258, w=172, h=64, t="503 refused", s="no slot taken", glyph="stop", kind="gap", risk=True),
            "r409": dict(x=418, y=258, w=172, h=64, t="409 conflict", s="no slot taken", glyph="stop", kind="gap", risk=True),
            "script": dict(x=30, y=496, w=172, h=92, t="script", s="argv, no shell|PASS, FAIL|or BLOCKED", glyph="term", kind="git"),
            "worker": dict(x=224, y=496, w=172, h=92, t="worker", s="a builder, its|own worktree|bounded rounds", glyph="branch", kind="git", b=["claude", "codex"]),
            "dia": dict(x=418, y=496, w=172, h=92, t="diamond", s="routes on risk|facts from|the diff", glyph="diamond", kind="git"),
            "judges": dict(x=622, y=496, w=162, h=92, t="judges", s="blind, each|own criteria|in parallel", glyph="scales", kind="git"),
            "join": dict(x=806, y=496, w=156, h=92, t="join", s="all, or|a quorum", glyph="link", kind="git"),
            "ask": dict(x=30, y=742, w=200, h=92, t="PAUSED_ASK", s="a person answers|then resume; done|steps never rerun", glyph="pause", kind="ctl"),
            "deliv": dict(x=310, y=742, w=200, h=92, t="DELIVERED", s="receipt of each step|receipt_sha256|same run, same bytes", glyph="receipt", kind="git"),
            "emit": dict(x=532, y=742, w=200, h=92, t="emit-facts", s="receipt as evidence|append-only SQL|the loader applies", glyph="sync", kind="data"),
            "fdb": dict(x=754, y=742, w=216, h=92, t="facts-db", s="PostgreSQL 16|evidence by sha256|graded measured_live", glyph="db", kind="data", b="postgres"),
        },
        edges=[
            ("caller", "R", "gate", "L", "ctl", "", {}),
            ("gate", "R", "coll", "L", "ctl", "", {}),
            ("coll", "R", "val", "L", "ctl", "", {}),
            ("val", "R", "slot", "L", "ctl", "", {}),
            ("gate", "B", "r503", "T", "gap", "", {}),
            ("coll", "B", "r409", "T", "gap", "", {}),
            ("slot", "B", "script", "T", "git", "walk from the entry", {"via": 362}),
            ("script", "R", "worker", "L", "git", "", {}),
            ("worker", "R", "dia", "L", "git", "", {}),
            ("dia", "R", "judges", "L", "git", "", {}),
            ("judges", "R", "join", "L", "git", "", {}),
            ("panel", "T", "worker", "T", "ctl", "FAIL: another round, bounded", {"oa": 0, "via": 424}),
            ("panel", "B", "deliv", "T", "git", "PASS", {"oa": 120, "via": 676}),
            ("panel", "B", "ask", "T", "ctl", "ESCALATE, or high risk: sign-off", {"oa": -60, "via": 648}),
            ("ask", "R", "deliv", "L", "ctl", "YES", {}),
            ("deliv", "R", "emit", "L", "data", "", {}),
            ("emit", "R", "fdb", "L", "data", "", {}),
        ],
    )

    # ------------------------------------------------------------ 3. the fact graph's two clocks and four grades
    drawn = []

    def put(item, layer="over", check=True):
        svg, rect = item
        drawn.append((svg, rect if check else None, layer))

    def shape(svg, layer="under", rect=None):
        drawn.append((svg, rect, layer))

    x0, x1, days, asof = 250, 950, 30, 25    # the axis: Nov 1 to Dec 1
    X = lambda d: x0 + (x1 - x0) * d / days
    rows = [("World time", "valid_from .. valid_to", 424), ("System time", "recorded_at ..", 546)]
    for head, cols, y in rows:
        put(txt(36, y, head, 15, 700, "ink"))
        put(txt(36, y + 20, cols, 13, None, "sub", mono=True))
        shape(f'<path d="M{x0} {y + 38}H{x1}" style="stroke:var(--tray-s)" stroke-width="2"/>')
        for d, lab in ((0, "Nov 1"), (10, "Nov 11"), (20, "Nov 21"), (30, "Dec 1")):
            shape(f'<path d="M{X(d):.1f} {y + 33}v10" style="stroke:var(--tray-s)" stroke-width="2"/>')
            put(txt(round(X(d), 1), y + 60, lab, 13, None, "sub", "middle"))
    put(txt(36, 586, "superseded_at", 13, None, "sub", mono=True))

    def bar(d0, d1, y, col, label, open_end=False):
        a, b = X(d0), X(d1)
        shape(f'<rect x="{a:.1f}" y="{y}" width="{b - a:.1f}" height="28" rx="8" style="fill:var(--body);stroke:var(--{col})" stroke-width="2.5"'
              + (' stroke-dasharray="8 5"' if open_end else "") + "/>", "over", (a, y, b - a, 28))
        shape(f'<path d="M{a:.1f} {y + 4}v20" style="stroke:var(--{col})" stroke-width="5" stroke-linecap="round"/>', "over")
        if open_end:
            shape(f'<path d="M{b - 4:.1f} {y + 14}l-10 -7v14z" style="fill:var(--{col})"/>', "over")
        else:
            shape(f'<path d="M{b:.1f} {y + 4}v20" style="stroke:var(--{col})" stroke-width="5" stroke-linecap="round"/>', "over")
        put(txt(round(a + 12, 1), y + 19, label, 13, 700, "ink"), check=False)
        if 12 + (13 * 0.56) * len(label) > b - a - 10:
            problems.append(f"facts-bitemporal-model.svg: the label {label!r} overflows its bar")
    yw, ys = 424 - 14, 546 - 14
    bar(0, 18, yw, "net", "fact v1: the room is up")
    bar(18, 30, yw, "data", "fact v2: down", open_end=True)
    bar(2, 19, ys, "net", "v1 believed")
    bar(19, 30, ys, "data", "v2 believed", open_end=True)
    sx = X(19)
    shape(f'<path d="M{sx:.1f} {ys - 4}v36" style="stroke:var(--risk)" stroke-width="2.5" stroke-dasharray="4 4"/>', "over")
    put(txt(round(sx, 1), ys - 10, "v1.superseded_at = v2.recorded_at", 13, 600, "ink", "middle"))
    ax = X(asof)
    shape(f'<path d="M{ax:.1f} 398V628" style="stroke:var(--ctl)" stroke-width="3" stroke-dasharray="2 6" stroke-linecap="round"/>')
    pill_w = 16 + W_PILL * len("graph_query, as of Nov 26")
    shape(f'<rect x="{ax - pill_w / 2:.1f}" y="632" width="{pill_w:.1f}" height="24" rx="12" style="fill:var(--pill);stroke:var(--ctl)" stroke-width="1.5"/>',
          "over", (ax - pill_w / 2, 632, pill_w, 24))
    put(txt(round(ax, 1), 649, "graph_query, as of Nov 26", 13, 700, "ctl", "middle"), check=False)
    put(txt(36, 692, "A replaced fact is closed on both clocks, never deleted: a query as of any time sees", 13))
    put(txt(36, 710, "what held then, as the store knew it then.", 13))

    bitemporal = dict(
        file="facts-bitemporal-model.svg", title="The fact graph: entities, facts on two clocks, evidence", size=(1000, 952),
        sub=("Each fact says something about one entity, names the evidence it came from, carries one of four trust grades,"
             "|and holds on two time ranges: when it was true in the world, and when the store believed it."),
        desc=("Three tables: entities (entity_id, kind, label, created_at); facts (fact_id, subject_id, predicate, object_value, "
              "trust_grade, evidence_id, valid_from, valid_to, recorded_at, superseded_at, superseded_by); evidence (evidence_id, "
              "source_kind, source_ref, content_sha256, observed_at, notes). A timeline shows fact v1 replaced by fact v2: v1 is "
              "closed in world time and in system time, and its superseded_at equals v2's recorded_at; a query as of a time sees "
              "the fact that held then, as the store knew it then. The four trust grades, highest first: measured_live, sourced, "
              "inferred, not_tested; graph_query's min_trust keeps a grade and every grade above it."),
        groups={
            "tables": dict(x=14, y=114, w=972, h=212, label="Three tables in facts-db (PostgreSQL 16) or a SQLite file", b="postgres"),
            "clocks": dict(x=14, y=356, w=972, h=372, label="Two clocks: one fact replaced, never deleted"),
            "grades": dict(x=14, y=752, w=972, h=136, label="Four trust grades, highest first: min_trust keeps a grade and those above"),
        },
        nodes={
            "ent": dict(x=30, y=154, w=190, h=92, t="entities", s="entity_id|kind · label|created_at", glyph="box"),
            "fact": dict(x=340, y=154, w=310, h=158, t="facts", s="fact_id · subject_id|predicate · object_value|trust_grade · evidence_id|world: valid_from .. valid_to|system: recorded_at ..|superseded_at, superseded_by", glyph="graph", kind="git"),
            "ev": dict(x=780, y=154, w=194, h=108, t="evidence", s="evidence_id|source_kind · ref|content_sha256|observed_at, notes", glyph="receipt", kind="data"),
            "g4": dict(x=30, y=792, w=226, h=76, t="measured_live", s="4: seen on the|live system", glyph="bars4", kind="data"),
            "g3": dict(x=268, y=792, w=226, h=76, t="sourced", s="3: from a cited|source", glyph="bars3", kind="net"),
            "g2": dict(x=506, y=792, w=226, h=76, t="inferred", s="2: reasoned,|not observed", glyph="bars2", kind="ctl"),
            "g1": dict(x=744, y=792, w=230, h=76, t="not_tested", s="1: claimed,|never checked", glyph="bars1", kind="gap"),
        },
        edges=[
            ("fact", "L", "ent", "R", "net", "subject_id", {"oa": -33}),
            ("fact", "R", "ev", "L", "data", "evidence_id", {"oa": -25}),
        ],
        drawn=drawn,
    )
    return [overview, lifecycle, bitemporal]


def main(argv):
    args = argv[1:]
    check = args == ["--check"]
    write_marks = args == ["--write-marks"]
    if args and not (check or write_marks):
        print("usage: build.py [--check | --write-marks]", file=sys.stderr)
        return 2
    marks_json = marks_from_ts()
    if write_marks:
        with open(MARKS_FILE, "wb") as f:
            f.write(marks_json)
        print("wrote brand_marks.json:", len(json.loads(marks_json)["marks"]), "marks")
        return 0
    counts = live_counts()
    problems, stale = [], []
    specs = figures(counts, problems)
    check_contrast(problems)
    marks = load_marks()
    drawn = [(spec["file"], draw(spec, problems, marks).encode("utf-8")) for spec in specs]
    for file, svg in drawn:
        path = os.path.join(OUT, file)
        if check:
            try:
                with open(path, "rb") as f:
                    same = f.read() == svg
            except FileNotFoundError:
                same = False
            if not same:
                stale.append(file)
        elif not problems:
            with open(path, "wb") as f:
                f.write(svg)
            print("wrote", file)
    if check:
        try:
            with open(MARKS_FILE, "rb") as f:
                if f.read() != marks_json:
                    stale.append("brand_marks.json")
        except FileNotFoundError:
            stale.append("brand_marks.json")
    known = {spec["file"] for spec in specs}
    stray = sorted(f for f in os.listdir(OUT) if f.endswith(".svg") and f not in known)
    for p in problems:
        print("layout:", p, file=sys.stderr)
    for f in stale:
        how = "--write-marks" if f.endswith(".json") else ""
        print(f"differs: {f}; run python3 -I docs/reference/images/build.py {how}".rstrip() + " and commit the result", file=sys.stderr)
    for f in stray:
        print(f"not drawn by build.py: {f}", file=sys.stderr)
    if problems or stale or stray:
        return 1
    if check:
        print(f"images: {len(specs)} SVGs and brand_marks.json match build.py ({counts['graphs']} loop definitions: "
              f"{counts['delivery']} delivery, {counts['operational']} operational; {counts['tools']} hub-mcp tools: "
              f"{counts['read']} read, {counts['admin']} admin-gated; {len(counts['pages'])} pages; {n(counts['cards'])} "
              f"dictionary cards: {n(counts['words'])} words and {n(counts['terms'])} PDF terms)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
