#!/usr/bin/env python3
"""Draws this repository's figures as connected blocks.

Run from the repository root:  python3 -I docs/reference/images/build.py           writes every SVG next to this file
                               python3 -I docs/reference/images/build.py --check   exits 1 if a checked-in SVG differs

Standard library only. The same input gives the same bytes: no time, no randomness, fixed number formats. Every colour
is a CSS variable with a light and a dark value (prefers-color-scheme), and every figure sits on its own opaque plate,
so it reads on a light or a dark page. Blocks carry our own drawn symbols, not vendor logos. Names are roles only: no
hostnames, addresses or zone names. The layout is checked before anything is written: a title or line that would
overflow its block, two blocks that overlap, or a connector's label that touches a block or another label fails the
build. The drawing style follows the platform repository's docs/reference/images/build.py (jonhill90/central-hub).
"""
import html
import os
import sys

OUT = os.path.dirname(os.path.abspath(__file__))
e = html.escape
FONT = "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif"

CSS = """
:root{--plate:#f5f7fb;--tray:#e8eef7;--tray-s:#a3b3cc;--body:#ffffff;--body-s:#9fb0c8;--ink:#14213a;--sub:#475772;
--glyph-bg:#e6edf8;--glyph:#1d3050;--casing:#f5f7fb;--pill:#ffffff;--shadow:#14213a;--risk:#b3261e;
--net:#0b6fb3;--ctl:#b35f00;--git:#6d3fc7;--data:#0a7a54;--id:#b81b55;--gap:#5d6b82}
@media (prefers-color-scheme: dark){:root{--plate:#0f1b2d;--tray:#16263d;--tray-s:#2c4263;--body:#1d3050;--body-s:#35507a;
--ink:#f1f5fb;--sub:#a9bbd4;--glyph-bg:#eef3fa;--glyph:#16263d;--casing:#050b14;--pill:#050b14;--shadow:#050b14;--risk:#ff6b6b;
--net:#4cc3ff;--ctl:#ffb347;--git:#b48cff;--data:#5be3b0;--id:#ff7a9c;--gap:#8fa3c2}}
"""
# Connector kinds, in legend order. Colours are the platform's; the words are this repository's.
KINDS = {"net": "request or read", "ctl": "control, opt-in", "git": "run step", "data": "data", "id": "sign-in",
         "gap": "refused, nothing runs"}

# Rough glyph widths of the system font, per character, used only to check that text fits.
W_TITLE, W_SUB, W_PILL, W_TRAY = 7.4, 6.3, 6.3, 8.0


def glyph(name):
    s = 'fill="none" stroke="var(--glyph)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"'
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
        "chart": '<path d="M8 8v32h32M14 32l7-10 7 6 9-14"/>',
        "box": '<path d="M24 6l16 8v20l-16 8-16-8V14zM8 14l16 8 16-8M24 22v20"/>',
        "doc": '<path d="M12 6h18l8 8v28H12zM30 6v8h8M18 24h14M18 31h14"/>',
        "link": '<path d="M20 28l8-8M17 22l-5 5a7 7 0 0 0 10 10l5-5M31 26l5-5a7 7 0 0 0-10-10l-5 5"/>',
        "cloud": '<path d="M14 34h22a8 8 0 0 0 1-16 11 11 0 0 0-21-2 9 9 0 0 0-2 18z"/>',
        # This repository's own.
        "browser": '<rect x="6" y="9" width="36" height="30" rx="4"/><path d="M6 17h36M11 13h1M16 13h1M14 26h20M14 32h12"/>',
        "gauge": '<path d="M7 34a17 17 0 0 1 34 0"/><path d="M24 34l9-11"/><circle cx="24" cy="34" r="3"/><path d="M12 22l3 2M24 17v4M36 22l-3 2"/>',
        "scales": '<path d="M24 8v31M15 40h18M9 14h30M9 14l-5 11h10zM39 14l-5 11h10z"/>',
        "diamond": '<path d="M24 6l18 18-18 18L6 24z"/><path d="M17 24h14M26 19l5 5-5 5"/>',
        "pause": '<circle cx="24" cy="24" r="17"/><path d="M19 17v14M29 17v14"/>',
        "receipt": '<path d="M12 6h24v36l-4-3-4 3-4-3-4 3-4-3-4 3z"/><path d="M18 16h12M18 23h12M18 30h7"/>',
        "clock": '<circle cx="24" cy="24" r="17"/><path d="M24 13v11l7 5"/>',
        "graph": '<circle cx="12" cy="14" r="5"/><circle cx="36" cy="12" r="5"/><circle cx="24" cy="36" r="5"/><path d="M17 14h14M15 19l7 12M34 17l-8 14"/>',
        "shield": '<path d="M24 6l15 6v11c0 10-7 16-15 19C16 39 9 33 9 23V12z"/><path d="M18 24l5 5 8-9"/>',
        "stop": '<path d="M17 6h14l11 11v14L31 42H17L6 31V17z"/><path d="M17 24h14"/>',
    }
    return f'<g {s}>{g[name]}</g>'


def port(n, side, off=0):
    x, y, w, h = n["x"], n["y"], n["w"], n["h"]
    return {"L": (x, y + h / 2 + off), "R": (x + w, y + h / 2 + off), "T": (x + w / 2 + off, y), "B": (x + w / 2 + off, y + h)}[side]


def route(p, sa, q, sb, via=None):
    hz = lambda s: s in "LR"
    if via is not None:
        if hz(sa) and hz(sb):
            return [p, (via, p[1]), (via, q[1]), q]
        if not hz(sa) and not hz(sb):
            return [p, (p[0], via), (q[0], via), q]
        raise ValueError("via needs two horizontal or two vertical ends")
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


def label_at(pts):
    """Midpoint of the longest segment, so a label sits on a straight stretch."""
    best = max(range(len(pts) - 1), key=lambda i: abs(pts[i + 1][0] - pts[i][0]) + abs(pts[i + 1][1] - pts[i][1]))
    return ((pts[best][0] + pts[best + 1][0]) / 2, (pts[best][1] + pts[best + 1][1]) / 2)


def overlaps(a, b, pad=0):
    return a[0] < b[0] + b[2] + pad and b[0] < a[0] + a[2] + pad and a[1] < b[1] + b[3] + pad and b[1] < a[1] + a[3] + pad


def badge(cx, cy, n):
    return (f'<circle cx="{cx}" cy="{cy}" r="11" style="fill:var(--risk)"/>'
            f'<text x="{cx}" y="{cy + 4.5}" text-anchor="middle" font-size="13" font-weight="700" fill="#fff">{n}</text>')


def draw(spec, problems):
    W, H = spec["size"]
    name = spec["file"]
    nodes = {k: dict(v, w=v.get("w", 190), h=v.get("h", 72)) for k, v in spec["nodes"].items()}
    groups = spec.get("groups", {})
    boxes = []  # (what, rect) for the layout check
    for k, g in groups.items():
        nodes[k] = dict(x=g["x"], y=g["y"], w=g["w"], h=g["h"])
        boxes.append((f"tray {k} label", (g["x"] + 12, g["y"] + 8, W_TRAY * len(g["label"]) + 8, 22)))
        if g["x"] + 16 + W_TRAY * len(g["label"]) > g["x"] + g["w"] - (40 if g.get("badge") else 8):
            problems.append(f"{name}: tray {k}'s label is wider than the tray")
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="{FONT}" role="img" aria-labelledby="t d">',
         f"<title id=\"t\">{e(spec['title'])}</title><desc id=\"d\">{e(spec['desc'])}</desc>",
         f"<style>{CSS}</style>",
         f'<rect width="{W}" height="{H}" rx="18" style="fill:var(--plate)"/>',
         f'<text x="28" y="40" font-size="20" font-weight="700" style="fill:var(--ink)">{e(spec["title"])}</text>',
         f'<text x="28" y="62" font-size="13" style="fill:var(--sub)">{e(spec["sub"])}</text>']
    if 28 + 6.6 * len(spec["sub"]) > W - 28:
        problems.append(f"{name}: the subtitle is wider than the figure")
    for k, g in groups.items():
        risk = g.get("risk")
        stroke = "var(--risk)" if risk else "var(--tray-s)"
        dash = "8 5" if risk else "2 7"
        o.append(f'<rect x="{g["x"]}" y="{g["y"]}" width="{g["w"]}" height="{g["h"]}" rx="16" style="fill:var(--tray);stroke:{stroke}" stroke-width="2" stroke-dasharray="{dash}" stroke-linecap="round"/>'
                 f'<text x="{g["x"] + 16}" y="{g["y"] + 24}" font-size="12" font-weight="700" letter-spacing=".05em" style="fill:var(--sub)">{e(g["label"].upper())}</text>')
        if g.get("badge"):
            o.append(badge(g["x"] + g["w"] - 22, g["y"] + 22, g["badge"]))
    o += spec.get("under", [])
    labels, pills, runs = [], [], []
    for ed in spec["edges"]:
        a, sa, b, sb, kind, lab = ed[:6]
        opt = ed[6] if len(ed) > 6 else {}
        p = port(nodes[a], sa, opt.get("oa", 0))
        q = port(nodes[b], sb, opt.get("ob", 0))
        pts = route(p, sa, q, sb, opt.get("via"))
        runs.append((f"{a}->{b}", {f"node {a}", f"node {b}"}, pts))
        d = rounded(pts)
        col = f"var(--{kind})"
        if kind == "gap":
            o.append(f'<path d="{d}" fill="none" style="stroke:{col}" stroke-width="3" stroke-dasharray="3 8" stroke-linecap="round"/>')
        else:
            o.append(f'<path d="{d}" fill="none" style="stroke:var(--casing)" stroke-width="9" stroke-linecap="round"/>')
            dash = ' stroke-dasharray="10 7"' if kind == "data" else ""
            o.append(f'<path d="{d}" fill="none" style="stroke:{col}" stroke-width="4" stroke-linecap="round"{dash}/>')
            for pt in (pts[0], pts[-1]):
                o.append(f'<circle cx="{pt[0]:.1f}" cy="{pt[1]:.1f}" r="7" style="fill:var(--casing)"/><circle cx="{pt[0]:.1f}" cy="{pt[1]:.1f}" r="4" style="fill:{col}"/>')
        if opt.get("arrow"):
            (x0, y0), (x1, y1) = pts[-2], pts[-1]
            ux, uy = (x1 - x0), (y1 - y0)
            n = max(abs(ux) + abs(uy), 1e-6)
            ux, uy = ux / n, uy / n
            bx, by = x1 - ux * 14, y1 - uy * 14
            o.append(f'<path d="M{x1:.1f} {y1:.1f} L{bx - uy * 7:.1f} {by + ux * 7:.1f} L{bx + uy * 7:.1f} {by - ux * 7:.1f}z" style="fill:{col}"/>')
        if lab:
            mx, my = opt.get("at", label_at(pts))
            w = 12 + W_PILL * len(lab)
            rect = (mx - w / 2, my - 10, w, 20)
            for what, other in pills:
                if overlaps(rect, other, 2):
                    problems.append(f"{name}: label {lab!r} overlaps label {what!r}")
            pills.append((lab, rect))
            if rect[0] < 4 or rect[0] + rect[2] > W - 4:
                problems.append(f"{name}: label {lab!r} leaves the plate")
            labels.append(f'<rect x="{rect[0]:.1f}" y="{rect[1]:.1f}" width="{w:.1f}" height="20" rx="10" style="fill:var(--pill);stroke:{col}" stroke-width="1"/>'
                          f'<text x="{mx:.1f}" y="{my + 4:.1f}" text-anchor="middle" font-size="11.5" font-weight="600" style="fill:{col}">{e(lab)}</text>')
    for k in spec["nodes"]:
        n = nodes[k]
        x, y, w, h = n["x"], n["y"], n["w"], n["h"]
        boxes.append((f"node {k}", (x, y, w, h + 4)))
        acc = f"var(--{n.get('kind', 'net')})"
        risk = n.get("risk")
        stroke = "var(--risk)" if risk else "var(--body-s)"
        sw = 3 if risk else 1.5
        dash = ' stroke-dasharray="7 5"' if n.get("planned") else ""
        o.append(f'<g><rect x="{x}" y="{y + 4}" width="{w}" height="{h}" rx="12" style="fill:var(--shadow)" opacity=".22"/>'
                 f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" style="fill:var(--body);stroke:{stroke}" stroke-width="{sw}"{dash}/>'
                 f'<path d="M{x} {y + 12}a12 12 0 0 1 12-12h{w - 24}a12 12 0 0 1 12 12v2H{x}z" style="fill:{acc}"/>')
        ps = min(h - 30, 44)
        py = y + 14 + (h - 14 - ps) / 2
        o.append(f'<rect x="{x + 10}" y="{py:.1f}" width="{ps}" height="{ps}" rx="9" style="fill:var(--glyph-bg)"/>'
                 f'<g transform="translate({x + 10 + ps * 0.12:.1f} {py + ps * 0.12:.1f}) scale({ps * 0.76 / 48:.3f})">{glyph(n["glyph"])}</g>')
        tx = x + 10 + ps + 10
        sub = n.get("s", "").split("|") if n.get("s") else []
        block = 15 + 13.5 * len(sub)
        if block > h - 14 - 6:
            problems.append(f"{name}: node {k} has more lines than its height holds")
        y0 = y + 14 + (h - 14 - block) / 2 + 12
        title = n["t"]
        avail = w - (tx - x) - 8
        if W_TITLE * len(title) > avail or any(W_SUB * len(s) > avail for s in sub):
            problems.append(f"{name}: text overflows node {k}")
        o.append(f'<text x="{tx}" y="{y0:.1f}" font-size="13.5" font-weight="700" style="fill:var(--ink)">{e(title)}</text>')
        for i, line in enumerate(sub):
            o.append(f'<text x="{tx}" y="{y0 + 14 + i * 13.5:.1f}" font-size="11.5" style="fill:var(--sub)">{e(line)}</text>')
        if n.get("badge"):
            o.append(badge(x + w - 4, y + 2, n["badge"]))
        o.append("</g>")
    o += labels
    o += spec.get("over", [])
    boxes += [(f"drawn {w}", r) for w, r in spec.get("boxes", [])]
    for i, (wa, ra) in enumerate(boxes):
        for wb, rb in boxes[i + 1:]:
            if overlaps(ra, rb):
                problems.append(f"{name}: {wa} overlaps {wb}")
        for lab, rp in pills:
            if wa.startswith(("node", "drawn", "tray")) and overlaps(ra, rp):
                problems.append(f"{name}: label {lab!r} overlaps {wa}")
    # A connector may touch only its own two ends: never another block, a tray's label or drawn text.
    for what, ends, pts in runs:
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            seg = (min(x0, x1) - 2, min(y0, y1) - 2, abs(x1 - x0) + 4, abs(y1 - y0) + 4)
            for wb, rb in boxes:
                if wb not in ends and overlaps(seg, rb):
                    problems.append(f"{name}: connector {what} crosses {wb}")
    used = sorted({ed[4] for ed in spec["edges"]}, key=list(KINDS).index)
    lx = 28
    for kd in used:
        col = f"var(--{kd})"
        dash = ' stroke-dasharray="10 7"' if kd == "data" else (' stroke-dasharray="3 8"' if kd == "gap" else "")
        o.append(f'<path d="M{lx} {H - 24}h28" style="stroke:{col}" stroke-width="4" stroke-linecap="round"{dash}/><text x="{lx + 36}" y="{H - 20}" font-size="12" style="fill:var(--sub)">{KINDS[kd]}</text>')
        lx += 64 + 6.5 * len(KINDS[kd])
    if spec.get("legend_risk"):
        o.append(f'<rect x="{lx}" y="{H - 33}" width="26" height="18" rx="5" style="fill:var(--body);stroke:var(--risk)" stroke-width="3"/>'
                 f'<text x="{lx + 34}" y="{H - 20}" font-size="12" style="fill:var(--sub)">{e(spec["legend_risk"])}</text>')
        lx += 48 + 6.5 * len(spec["legend_risk"])
    if lx > W - 20:
        problems.append(f"{name}: the legend is wider than the figure")
    o.append("</svg>")
    return "\n".join(o) + "\n"


def txt(x, y, s, size=11.5, weight=None, fill="sub", anchor=None, family=None):
    w = f' font-weight="{weight}"' if weight else ""
    a = f' text-anchor="{anchor}"' if anchor else ""
    f = f' font-family="{family}"' if family else ""
    return f'<text x="{x}" y="{y}" font-size="{size}"{w}{a}{f} style="fill:var(--{fill})">{e(s)}</text>'


MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace"

# ---------------------------------------------------------------- 1. the three services and what they use
OVERVIEW = dict(
    file="central-hub-app-overview.svg", title="central-hub-app: three services and what they use", size=(1640, 980),
    sub="A person uses the web cockpit, an agent uses hub-mcp's 29 tools, and both reach loop-engine only through its HTTP API. Every store below is the platform's.",
    desc="Blocks: a person in a browser reaches the web app's pages (/, /runs, /facts, /agents, /harness, /profile) through its sign-in guard, "
         "which signs in against the platform's Keycloak. An agent reaches hub-mcp with a bearer token; hub-mcp has 18 read tools and 11 admin-gated tools: 4 for loops, 6 for the shared task board, 1 to assert a fact. "
         "The web app's API and hub-mcp's loop tools call loop-engine's serve API, which runs the 19 loop definitions with checkpoints, judge panels through OmniRoute, "
         "and emit-facts. The web app, hub-mcp and loop-engine use facts-db, PostgreSQL 16 holding the bi-temporal fact graph and the schema loop.",
    groups={
        "web": dict(x=240, y=104, w=380, h=600, label="services/web: the web cockpit"),
        "le": dict(x=670, y=104, w=340, h=600, label="services/loop-engine"),
        "mcp": dict(x=1060, y=104, w=340, h=600, label="services/mcp: hub-mcp"),
        "plat": dict(x=240, y=770, w=1160, h=160, label="From the platform"),
    },
    nodes={
        "person": dict(x=16, y=160, w=150, h=76, t="A person", s="in a browser", glyph="user"),
        "agent": dict(x=1474, y=160, w=150, h=76, t="An agent", s="MCP client", glyph="term"),
        "home": dict(x=256, y=144, w=170, h=64, t="/", s="Command Center", glyph="chart"),
        "runs": dict(x=436, y=144, w=170, h=64, t="/runs", s="loop cockpit", glyph="sync"),
        "facts": dict(x=256, y=222, w=170, h=64, t="/facts", s="knowledge graph", glyph="graph"),
        "agents": dict(x=436, y=222, w=170, h=64, t="/agents", s="character spec", glyph="badge"),
        "harness": dict(x=256, y=300, w=170, h=64, t="/harness", s="capability list", glyph="box"),
        "profile": dict(x=436, y=300, w=170, h=64, t="/profile", s="account, views", glyph="user"),
        "api": dict(x=256, y=392, w=350, h=84, t="/api/v1 and one data client", s="OpenAPI contract, read-only|opt-in, admin-only loop control", glyph="link"),
        "guard": dict(x=256, y=506, w=350, h=72, t="Sign-in guard", s="HUB_AUTH=oidc, session cookie", glyph="lock", kind="id"),
        "serve": dict(x=685, y=144, w=310, h=100, t="serve: the HTTP API", s="POST /runs · steer · approve · resume|GET /graphs · GET /graphs/<name>|pressure gate · changed_files 409", glyph="gauge", kind="ctl"),
        "graphs": dict(x=685, y=270, w=310, h=116, t="19 loop definitions", s="12 delivery: pr-review · bugfix …|research · audit · eval · plan …|7 operational, the hub's own:|task DAG · recovery · saga …", glyph="branch", kind="git"),
        "runner": dict(x=685, y=412, w=310, h=100, t="Runner", s="checkpointed script, worker, diamond|blind parallel judge panels|PAUSED_ASK, steer, resume", glyph="scales", kind="git"),
        "emit": dict(x=685, y=538, w=310, h=80, t="emit-facts", s="a SHA-256 receipt|as append-only SQL", glyph="receipt", kind="data"),
        "read": dict(x=1075, y=144, w=310, h=196, t="Read tools: 18", s="hub_orient · notebook_search|notebook_read · c1_read|github_read · graph_query|graph_stats · loop_runs|loop_run_detail · loop_graphs|work_list · work_get|ontology_read · rag_search|facts_neighbors · facts_path|facts_blast_radius|facts_contradictions", glyph="doc"),
        "loop": dict(x=1075, y=358, w=310, h=150, t="Admin-gated tools: 11", s="loop_start · loop_steer|loop_approve · loop_resume|work_create · claim · update|handoff · release · comment|facts_assert|admins only, off unless set", glyph="sync", kind="ctl"),
        "oauth": dict(x=1075, y=526, w=310, h=84, t="OAuth bearer check", s="tokens issued by Keycloak|a refusal names its metadata", glyph="shield", kind="id"),
        "kc": dict(x=256, y=812, w=200, h=92, t="Keycloak", s="OIDC sign-in|hub-mcp's tokens", glyph="key", kind="id"),
        "fdb": dict(x=496, y=812, w=420, h=92, t="facts-db: PostgreSQL 16", s="bi-temporal fact graph: entities, facts, evidence|schema loop: runs, steps, events, work_tasks|read-only roles for the web app and hub-mcp", glyph="db", kind="data"),
        "omni": dict(x=956, y=812, w=200, h=92, t="OmniRoute", s="judges and workers|OpenAI-compatible", glyph="cloud", kind="git"),
        "src": dict(x=1196, y=812, w=190, h=92, t="Read sources", s="notebook checkout|c1 API · GitHub", glyph="doc"),
    },
    edges=[
        ("person", "R", "web", "L", "net", "HTTPS", {"ob": -206}),
        ("agent", "L", "mcp", "R", "net", "bearer", {"ob": -206}),
        ("api", "R", "serve", "L", "ctl", "POST", {"at": (645, 300)}),
        ("loop", "L", "serve", "R", "ctl", "POST", {"at": (1035, 300)}),
        ("serve", "B", "graphs", "T", "git", "", {}),
        ("graphs", "B", "runner", "T", "git", "", {}),
        ("runner", "B", "emit", "T", "git", "", {}),
        ("guard", "B", "kc", "T", "id", "OIDC", {"oa": -11, "ob": 64, "at": (420, 650)}),
        ("web", "B", "fdb", "T", "data", "read-only", {"oa": 130, "ob": -146, "at": (560, 650)}),
        ("le", "B", "fdb", "T", "data", "checkpoints, facts", {"oa": -60, "ob": 74, "at": (780, 650)}),
        ("le", "B", "omni", "T", "git", "", {"oa": 150, "ob": -66}),
        ("mcp", "B", "fdb", "T", "data", "read-only", {"oa": -80, "ob": 184, "via": 742, "at": (1148, 650)}),
        ("mcp", "B", "src", "T", "net", "read", {"oa": 61, "ob": 0, "at": (1291, 650)}),
    ],
)

# ---------------------------------------------------------------- 2. one run, from POST /runs to the fact graph
LIFECYCLE = dict(
    file="loop-engine-lifecycle.svg", title="loop-engine: one run, from POST /runs to the fact graph", size=(1500, 1000),
    sub="Guards refuse before a slot is taken. Every settled step is written before the next. A run stops paused, delivered, aborted or failed, always with a receipt.",
    desc="Row 1: a caller sends POST /runs. The pressure gate refuses with 503 under load, low memory, swapping, or when it cannot read them. "
         "The changed_files check refuses with 409 when the files overlap an open run, unless a force reason is recorded. The graph is validated, then the run takes a slot. "
         "Row 2: the runner walks checkpointed nodes: script checks, a worker in its own git worktree, a diamond that routes on risk facts, and a judge panel of blind judges run in parallel. "
         "A failing panel sends the worker another bounded round. Row 3: a panel that escalates, or passes a high-risk change, reaches an ask, which pauses the run as PAUSED_ASK until a person steers or answers and it is resumed; "
         "a passing panel or a yes delivers the run with a SHA-256 receipt, which emit-facts turns into append-only SQL that the loader applies to facts-db.",
    legend_risk="a refusal",
    groups={
        "g1": dict(x=30, y=104, w=1440, h=270, label="1. POST /runs: fail-closed guards, before a slot is taken"),
        "g2": dict(x=30, y=414, w=1440, h=280, label="2. Checkpointed walk"),
        "panel": dict(x=770, y=450, w=680, h=150, label="judge_panel: blind, in parallel"),
        "g3": dict(x=30, y=734, w=1440, h=200, label="3. Stop, deliver and record"),
    },
    nodes={
        "caller": dict(x=50, y=150, w=200, h=84, t="Caller", s="web app, hub-mcp|or the CLI", glyph="user"),
        "gate": dict(x=300, y=150, w=240, h=84, t="Pressure gate", s="load, memory, swap|cannot read: refuse", glyph="gauge", kind="ctl"),
        "coll": dict(x=590, y=150, w=260, h=84, t="changed_files check", s="overlaps an open run?|409 unless force_reason", glyph="shield", kind="ctl"),
        "val": dict(x=900, y=150, w=250, h=84, t="Validate the graph", s="checks V01 to V08|invalid: nothing runs", glyph="doc", kind="ctl"),
        "slot": dict(x=1200, y=150, w=250, h=84, t="Takes a slot", s="RUNNING|UNKNOWN keeps its slot", glyph="clock", kind="git"),
        "r503": dict(x=320, y=290, w=200, h=64, t="503 refused", s="no slot taken", glyph="stop", kind="gap", risk=True),
        "r409": dict(x=620, y=290, w=200, h=64, t="409 conflict", s="no slot taken", glyph="stop", kind="gap", risk=True),
        "script": dict(x=50, y=470, w=200, h=84, t="script", s="argv, no shell|PASS, FAIL, BLOCKED", glyph="term", kind="git"),
        "worker": dict(x=290, y=470, w=200, h=84, t="worker", s="a builder in its own|git worktree", glyph="branch", kind="git"),
        "dia": dict(x=530, y=470, w=200, h=84, t="diamond", s="routes on risk facts|from the diff", glyph="diamond", kind="git"),
        "j1": dict(x=790, y=494, w=150, h=64, t="judge", s="own criteria", glyph="scales", kind="git"),
        "j2": dict(x=956, y=494, w=150, h=64, t="judge", s="own criteria", glyph="scales", kind="git"),
        "j3": dict(x=1122, y=494, w=150, h=64, t="judge", s="own criteria", glyph="scales", kind="git"),
        "join": dict(x=1290, y=494, w=150, h=64, t="join", s="all or quorum", glyph="link", kind="git"),
        "ask": dict(x=50, y=790, w=290, h=100, t="PAUSED_ASK", s="a person steers or answers|then POST /runs/<id>/resume|settled steps never rerun", glyph="pause", kind="ctl"),
        "deliv": dict(x=420, y=790, w=290, h=100, t="DELIVERED", s="receipt: every step and verdict|receipt_sha256 over its JSON|no time: same run, same bytes", glyph="receipt", kind="git"),
        "emit": dict(x=790, y=790, w=280, h=100, t="emit-facts", s="the receipt as evidence|append-only SQL text|applied by the loader", glyph="sync", kind="data"),
        "fdb": dict(x=1150, y=790, w=290, h=100, t="facts-db", s="PostgreSQL 16|evidence: content_sha256|facts graded measured_live", glyph="db", kind="data"),
    },
    edges=[
        ("caller", "R", "gate", "L", "ctl", "", {}),
        ("gate", "R", "coll", "L", "ctl", "ok", {}),
        ("coll", "R", "val", "L", "ctl", "ok", {}),
        ("val", "R", "slot", "L", "ctl", "valid", {}),
        ("gate", "B", "r503", "T", "gap", "", {}),
        ("coll", "B", "r409", "T", "gap", "", {}),
        ("slot", "B", "script", "T", "git", "walk from the entry", {"via": 394, "ob": 70, "at": (1000, 394)}),
        ("script", "R", "worker", "L", "git", "", {}),
        ("worker", "R", "dia", "L", "git", "", {}),
        ("dia", "R", "panel", "L", "git", "", {"ob": -13}),
        ("panel", "T", "worker", "T", "ctl", "FAIL: another round, bounded", {"oa": -100, "via": 440, "at": (580, 440)}),
        ("panel", "B", "deliv", "T", "git", "PASS", {"oa": 140, "via": 714, "ob": 60, "at": (1100, 714)}),
        ("panel", "B", "ask", "T", "ctl", "ESCALATE, or high risk: sign-off", {"oa": -200, "via": 640, "ob": 100, "at": (600, 640)}),
        ("ask", "R", "deliv", "L", "ctl", "YES", {}),
        ("deliv", "R", "emit", "L", "data", "", {}),
        ("emit", "R", "fdb", "L", "data", "", {}),
    ],
)

# ---------------------------------------------------------------- 3. the fact graph's two clocks and four grades
def bitemporal_drawing():
    """The two-clocks timeline and the grade ladder, drawn by hand inside their trays."""
    under, over, boxes = [], [], []
    # Timeline tray: x 30..930, y 470..880.
    x0, x1 = 230, 890                  # the axis
    days = 30                          # 2026-11-01 .. 2026-12-01
    X = lambda d: x0 + (x1 - x0) * d / days
    asof = 25
    rows = [("World time", "valid_from .. valid_to", 560), ("System time", "recorded_at .. superseded_at", 700)]
    for head, cols, y in rows:
        over.append(txt(56, y + 4, head, 13.5, 700, "ink"))
        over.append(txt(56, y + 22, cols, 11.5, None, "sub", family=MONO))
        boxes.append((head, (52, y - 10, 172, 38)))
        under.append(f'<path d="M{x0} {y + 46}H{x1}" style="stroke:var(--tray-s)" stroke-width="2"/>')
        for d, lab in ((0, "Nov 1"), (10, "Nov 11"), (20, "Nov 21"), (30, "Dec 1")):
            under.append(f'<path d="M{X(d):.1f} {y + 41}v10" style="stroke:var(--tray-s)" stroke-width="2"/>')
            over.append(txt(f"{X(d):.1f}", y + 68, lab, 11, None, "sub", "middle"))
    # fact v1 and v2: world time
    def bar(d0, d1, y, col, label, open_end=False):
        a, b = X(d0), X(d1)
        out = [f'<rect x="{a:.1f}" y="{y}" width="{b - a:.1f}" height="26" rx="8" style="fill:var(--body);stroke:var(--{col})" stroke-width="2.5"'
               + (' stroke-dasharray="8 5"' if open_end else "") + "/>",
               f'<path d="M{a:.1f} {y + 4}v18" style="stroke:var(--{col})" stroke-width="5" stroke-linecap="round"/>']
        if not open_end:
            out.append(f'<path d="M{b:.1f} {y + 4}v18" style="stroke:var(--{col})" stroke-width="5" stroke-linecap="round"/>')
        else:
            out.append(f'<path d="M{b - 4:.1f} {y + 13}l-10 -7v14z" style="fill:var(--{col})"/>')
        out.append(txt(f"{a + 12:.1f}", y + 17.5, label, 11.5, 700, "ink"))
        return out
    yw, ys = 560 - 12, 700 - 12
    over += bar(0, 18, yw, "net", "fact v1: the room is up")
    over += bar(18, 30, yw, "data", "fact v2: down", open_end=True)
    over += bar(2, 19, ys, "net", "v1 believed")
    over += bar(19, 30, ys, "data", "v2 believed", open_end=True)
    boxes += [("v1 world", (X(0), yw, X(18) - X(0), 26)), ("v1 sys", (X(2), ys, X(19) - X(2), 26))]
    # superseded mark
    sx = X(19)
    over.append(f'<path d="M{sx:.1f} {ys - 8}v42" style="stroke:var(--risk)" stroke-width="2.5" stroke-dasharray="4 4"/>')
    over.append(txt(f"{sx:.1f}", ys - 14, "v1.superseded_at = v2.recorded_at", 11, 600, "risk", "middle"))
    # the "as of" query line
    ax = X(asof)
    under.append(f'<path d="M{ax:.1f} 520V790" style="stroke:var(--ctl)" stroke-width="3" stroke-dasharray="2 6" stroke-linecap="round"/>')
    over.append(f'<rect x="{ax - 92:.1f}" y="796" width="184" height="24" rx="12" style="fill:var(--pill);stroke:var(--ctl)" stroke-width="1.5"/>')
    over.append(txt(f"{ax:.1f}", 812, "graph_query, as of Nov 26", 11.5, 700, "ctl", "middle"))
    over.append(txt(56, 852, "A replaced fact is closed on both clocks, never deleted: a query as of any time sees what held then, as the store knew it then.", 12, None, "sub"))
    # Grade ladder tray: x 970..1470, y 470..880.
    grades = [("measured_live", 4, "data", "seen on the live system"), ("sourced", 3, "net", "from a cited source"),
              ("inferred", 2, "ctl", "reasoned, not observed"), ("not_tested", 1, "gap", "claimed, never checked")]
    for i, (g, n, col, words) in enumerate(grades):
        y = 530 + i * 82
        under.append(f'<rect x="990" y="{y}" width="460" height="64" rx="12" style="fill:var(--body);stroke:var(--body-s)" stroke-width="1.5"/>')
        for j in range(4):
            fill = f"var(--{col})" if j < n else "none"
            under.append(f'<rect x="{1006 + j * 14}" y="{y + 44 - (j + 1) * 8}" width="10" height="{(j + 1) * 8}" rx="2" style="fill:{fill};stroke:var(--{col})" stroke-width="1.5"/>')
        over.append(f'<rect x="1078" y="{y + 12}" width="{14 + 7.2 * len(g):.1f}" height="22" rx="11" style="fill:var(--pill);stroke:var(--{col})" stroke-width="1.5"/>')
        over.append(txt(1085, y + 27, g, 12, 700, col, family=MONO))
        over.append(txt(1078, y + 52, words, 11.5, None, "sub"))
        over.append(txt(1436, y + 38, str(4 - i), 20, 700, col, "end"))
    over.append(txt(990, 862, "graph_query's min_trust keeps a grade and every grade above it.", 12, None, "sub"))
    return under, over, boxes


_UNDER, _OVER, _BOXES = bitemporal_drawing()
BITEMPORAL = dict(
    file="facts-bitemporal-model.svg", title="The fact graph: entities, facts on two clocks, append-only evidence", size=(1500, 904),
    sub="Each fact says something about one entity, names the evidence it came from, carries one of four trust grades, and holds on two time ranges.",
    desc="Three tables: entities (entity_id, kind, label, created_at); facts (fact_id, subject_id, predicate, object_value, trust_grade, evidence_id, "
         "valid_from, valid_to, recorded_at, superseded_at, superseded_by); evidence (evidence_id, source_kind, source_ref, content_sha256, observed_at, notes). "
         "A timeline shows fact v1 replaced by fact v2: v1 is closed in world time and in system time, and its superseded_at equals v2's recorded_at; "
         "a query as of a time sees the fact that held then, as the store knew it then. The four trust grades, highest first: measured_live, sourced, inferred, not_tested.",
    groups={
        "tables": dict(x=30, y=104, w=1440, h=290, label="Three tables in facts-db (PostgreSQL 16) or a SQLite file"),
        "clocks": dict(x=30, y=434, w=920, h=410, label="Two clocks: one fact replaced, never deleted"),
        "grades": dict(x=970, y=434, w=500, h=410, label="Four trust grades, highest first"),
    },
    nodes={
        "ent": dict(x=60, y=176, w=330, h=150, t="entities", s="entity_id|kind · label|created_at", glyph="box"),
        "fact": dict(x=560, y=150, w=380, h=206, t="facts", s="fact_id · subject_id|predicate · object_value|trust_grade · evidence_id|valid_from .. valid_to (world)|recorded_at .. superseded_at (system)|superseded_by", glyph="graph", kind="git"),
        "ev": dict(x=1110, y=176, w=330, h=150, t="evidence", s="evidence_id|source_kind · source_ref|content_sha256 · observed_at|notes", glyph="receipt", kind="data"),
    },
    edges=[
        ("fact", "L", "ent", "R", "net", "subject_id", {}),
        ("fact", "R", "ev", "L", "data", "evidence_id", {}),
    ],
    under=['<g transform="translate(0 -36)">'] + _UNDER + ["</g>"], over=['<g transform="translate(0 -36)">'] + _OVER + ["</g>"],
    boxes=[(w, (x, y - 36, bw, bh)) for w, (x, y, bw, bh) in _BOXES],
)

FIGURES = [OVERVIEW, LIFECYCLE, BITEMPORAL]


def main(argv):
    check = argv[1:] == ["--check"]
    if argv[1:] and not check:
        print("usage: build.py [--check]", file=sys.stderr)
        return 2
    problems, stale = [], []
    drawn = [(spec["file"], draw(spec, problems).encode("utf-8")) for spec in FIGURES]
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
    known = {spec["file"] for spec in FIGURES}
    stray = sorted(f for f in os.listdir(OUT) if f.endswith(".svg") and f not in known)
    for p in problems:
        print("layout:", p, file=sys.stderr)
    for f in stale:
        print(f"differs: {f}; run python3 -I docs/reference/images/build.py and commit the result", file=sys.stderr)
    for f in stray:
        print(f"not drawn by build.py: {f}", file=sys.stderr)
    if problems or stale or stray:
        return 1
    if check:
        print(f"images: {len(FIGURES)} SVGs match build.py")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
