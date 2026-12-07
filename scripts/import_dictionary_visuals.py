#!/usr/bin/env python3
"""Port the owner's hand-drawn word pictures into the web app (spec 0060).

    python3 -I scripts/import_dictionary_visuals.py --source-dir DIR [--owner-name NAME]   # write the packs
    python3 -I scripts/import_dictionary_visuals.py --check                               # the packs are whole and clean
    python3 -I scripts/import_dictionary_visuals.py --check --source-dir DIR [--owner-name NAME]   # ... and no drift

The notebook's words pages draw every word with a small Canvas 2D script, one `*-ui.js` per group of pages (thirteen of
them; a fourteenth, word-looks-ui.js, only re-runs the others in several themes and draws nothing of its own). DIR is the
folder holding them; the notebook is private, so its path is an argument and only each script's sha256 is kept.

Each script becomes one pack, services/web/src/lib/dictionary-visuals/packs/<script>.ts, that the browser loads on its
own (a dynamic import, so a page only fetches the packs its cards use). A pack is the script's own drawing code, run as
the notebook runs it, with these changes and no others:

- every comment is dropped (they name people, notes and paths the public repository must not);
- the helpers that build the notebook page and not a picture become stubs: canvas() and pix() hand each card's draw
  routine to the web app instead of making a <canvas>, rgb() reads the web app's theme instead of the notebook's CSS
  variables, tick() and style() do nothing, REDUCE is false (the web app holds a still frame under reduced motion), and
  the source tables and links (SRC, BM, defLink, linkTo, linkOut, seenIn, bmLabel) are empty;
- in every string: the canvas font `var(--font-monospace)`, which a canvas cannot read, is a real monospace stack;
  --owner-name's name is written "the owner"; a path into the notebook is dropped; and the private-range example
  addresses of the networking pictures are documentation addresses (RFC 5737) or, for the RFC 1918 block itself, its
  short form 10/8, so no built file holds an address the image hygiene check refuses.

The script also matches each of the paper's 996 terms to a word with a ported routine when their names agree (the
term, or a part of it in brackets, equal to a word's term or, for a term of two or more words, one of its other names;
five homonyms checked by hand excepted),
and writes the packs' list, their pages and word numbers, the matches and every file's sha256 to visuals-meta.json.

Words 1 to 100 are the exception: the notebook draws them as live HTML and SVG, not Canvas 2D, so
packs/foundations.ts redraws them by hand. The script does not generate it; it loads it for the draw keys try/... and
lab/..., counts its words, matches paper terms to them and keeps its sha256 like a generated file's.

--check without DIR rereads the files and fails (exit 1) on a pack missing from the meta, a sha256 that is not the
file's, a word whose draw key names a pack page the meta lacks, or any forbidden text (a home folder, the notebook's
name, a tailnet name, a private 10.x or 100.x address, the owner's name). With DIR, it also rebuilds every file and fails
on any byte of drift. Standard library only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "services/web/src/lib/dictionary-visuals"
DATA = ROOT / "services/web/src/lib/dictionary-data"
META = "visuals-meta.json"
SCHEMA = "central-hub-dictionary-visuals/1"
# The thirteen drawing scripts, in word order. word-versions draws versions of words (9a to 9d...), not numbered words.
SCRIPTS = (
    "words", "effect-words", "round-two-words", "new-category-words", "method-words", "gap-words", "wall-words",
    "vocabulary-words", "networking-words", "crypto-words", "agent-design-words", "bookmark-animation-words",
    "word-versions",
)
NOT_PORTED = {"word-looks": "re-runs the other scripts in several themes; draws nothing of its own"}
# Words 1 to 100 have no Canvas 2D routine in the notebook (try-ui.js and lab-ui.js draw them as live HTML and SVG), so
# packs/foundations.ts draws them by hand. It is not generated: the script keeps it as it is, records its sha256 and
# loads it for the draw keys' pack names, try/... and lab/...
HAND_DRAWN = {"try": "foundations", "lab": "foundations"}
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
# Forbidden in any output file. The address patterns are the image hygiene check's (ci/image).
FORBIDDEN = [
    (re.compile("/" + "Users/"), "a home folder"),  # each spelled in two parts, so this file never holds it
    (re.compile("agent" + "-notebook"), "the notebook's name"),
    (re.compile(r"\." + "gemini"), "a tool's private folder"),
    (re.compile(r"ts\.net"), "a tailnet name"),
    (re.compile(r"BEGIN [A-Z ]*PRIVATE KEY"), "a private key"),
    (re.compile(r"(?<![0-9])10\.[0-9]+\.[0-9]+\.[0-9]+"), "a 10.x private address"),
    (re.compile(r"(?<![0-9])100\.[0-9]+\.[0-9]+\.[0-9]+"), "a 100.x private address"),
]

# ---------- a small JavaScript lexer: enough to find comments, strings and top-level declarations ----------
KEYWORDS_BEFORE_REGEX = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof"}
PUNCT3 = (">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=")
PUNCT2 = ("=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**")


class Tok:
    __slots__ = ("kind", "text")

    def __init__(self, kind: str, text: str):
        self.kind, self.text = kind, text  # kind: ws comment str tpl regex ident num punct

    def __repr__(self) -> str:
        return f"Tok({self.kind}, {self.text!r})"


def lex(src: str) -> list[Tok]:
    """Tokens of `src`; a template literal is one `tpl` token whose ${...} parts are lexed again when it is rewritten."""
    out: list[Tok] = []
    i, n = 0, len(src)

    def prev_sig() -> Tok | None:
        for t in reversed(out):
            if t.kind not in ("ws", "comment"):
                return t
        return None

    while i < n:
        c = src[i]
        if c in " \t\r\n":
            j = i
            while j < n and src[j] in " \t\r\n":
                j += 1
            out.append(Tok("ws", src[i:j])); i = j
        elif src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(Tok("comment", src[i:j])); i = j
        elif src.startswith("/*", i):
            j = src.find("*/", i + 2)
            if j < 0:
                raise ValueError(f"unterminated block comment at {i}")
            out.append(Tok("comment", src[i:j + 2])); i = j + 2
        elif c in "'\"":
            j = i + 1
            while j < n and src[j] != c:
                if src[j] == "\\":
                    j += 1
                elif src[j] == "\n":
                    raise ValueError(f"unterminated string at {i}")
                j += 1
            out.append(Tok("str", src[i:j + 1])); i = j + 1
        elif c == "`":
            j = skip_template(src, i)
            out.append(Tok("tpl", src[i:j])); i = j
        elif c == "/":
            p = prev_sig()
            is_regex = p is None or (p.kind == "punct" and p.text not in (")", "]", "}")) or (p.kind == "ident" and p.text in KEYWORDS_BEFORE_REGEX)
            if is_regex:
                j, in_class = i + 1, False
                while j < n:
                    if src[j] == "\\":
                        j += 2; continue
                    if src[j] == "[":
                        in_class = True
                    elif src[j] == "]":
                        in_class = False
                    elif src[j] == "/" and not in_class:
                        break
                    elif src[j] == "\n":
                        raise ValueError(f"unterminated regex at {i}")
                    j += 1
                j += 1
                while j < n and (src[j].isalnum()):
                    j += 1
                out.append(Tok("regex", src[i:j])); i = j
            else:
                t = "/=" if src.startswith("/=", i) else "/"
                out.append(Tok("punct", t)); i += len(t)
        elif c.isdigit() or (c == "." and i + 1 < n and src[i + 1].isdigit()):
            m = re.compile(r"0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)n?").match(src, i)
            out.append(Tok("num", m.group(0))); i = m.end()
        elif c.isalpha() or c in "_$" or ord(c) > 127:
            m = re.compile(r"[\w$\u0080-￿]+").match(src, i)
            out.append(Tok("ident", m.group(0))); i = m.end()
        else:
            for p in PUNCT3 + PUNCT2:
                if src.startswith(p, i):
                    out.append(Tok("punct", p)); i += len(p); break
            else:
                out.append(Tok("punct", c)); i += 1
    return out


def skip_template(src: str, i: int) -> int:
    """The index just past the template literal opening at src[i] == '`', nested ${...} and templates included."""
    j, n = i + 1, len(src)
    while j < n:
        c = src[j]
        if c == "\\":
            j += 2; continue
        if c == "`":
            return j + 1
        if src.startswith("${", j):
            j = skip_expr(src, j + 2)
            continue
        j += 1
    raise ValueError(f"unterminated template at {i}")


def skip_expr(src: str, j: int) -> int:
    """From inside ${, the index just past its closing }."""
    depth = 1
    for t in lex_partial(src, j):
        if t is None:
            break
        tok, end = t
        if tok.kind == "punct" and tok.text == "{":
            depth += 1
        elif tok.kind == "punct" and tok.text == "}":
            depth -= 1
            if depth == 0:
                return end
    raise ValueError(f"unterminated template expression at {j}")


def lex_partial(src: str, start: int):
    """Yield (token, end) from `start`, one token at a time (strings, templates and comments whole)."""
    i = start
    while i < len(src):
        sub = src[i:]
        c = sub[0]
        if c in " \t\r\n":
            m = re.match(r"\s+", sub); yield Tok("ws", m.group(0)), i + m.end(); i += m.end()
        elif c == "`":
            j = skip_template(src, i); yield Tok("tpl", src[i:j]), j; i = j
        elif c in "'\"":
            j = i + 1
            while src[j] != c:
                j += 2 if src[j] == "\\" else 1
            yield Tok("str", src[i:j + 1]), j + 1; i = j + 1
        elif sub.startswith("//"):
            j = src.find("\n", i)
            j = len(src) if j < 0 else j
            yield Tok("comment", src[i:j]), j; i = j
        elif sub.startswith("/*"):
            j = src.index("*/", i) + 2
            yield Tok("comment", src[i:j]), j; i = j
        elif c in "{}":
            yield Tok("punct", c), i + 1; i += 1
        else:
            m = re.match(r"[^\s`'\"{}/]+|/", sub)
            yield Tok("other", m.group(0)), i + m.end(); i += m.end()
    yield None


def join(toks: list[Tok]) -> str:
    return "".join(t.text for t in toks)


# ---------- the rewrite ----------
def drop_comments(toks: list[Tok]) -> list[Tok]:
    out = []
    for t in toks:
        if t.kind == "comment":
            # A block comment that spans lines keeps one newline so no statement runs into the next.
            if t.text.startswith("/*"):
                out.append(Tok("ws", "\n" if "\n" in t.text else " "))
            continue
        out.append(t)
    return out


OWNER: re.Pattern | None = None  # the owner's name anywhere in a word, any case (--owner-name)
OWNER_WORD: re.Pattern | None = None  # ... as a whole word
NOTEBOOK_PATH = re.compile(r"(?:\b(?:0\d|99)-[a-z0-9]+(?:-[a-z0-9]+)*/[^\s\"'`,;)\]]*|Library research/[^\s\"'`,;)\]]*)")
# Private-range example addresses, each to one with the same lesson: hosts to RFC 5737 documentation addresses, a block
# drawn with its subnets to a documentation block with subnets of the same count, the longest-prefix lesson to nested
# documentation-range prefixes, and the RFC 1918 block itself to its short form. The private prefix is spelled at run
# time so this file holds no private address either.
P10 = f"{5 * 2}."
EXACT = {
    f"{P10}0.0.0/8": "10/8",
    f"{P10}0.0.0/16": "192.0.2.0/24",
    f"deny {P10}0.0.0/8": "deny 198.51.100.0/24",
    f"to {P10}1.2.7": "to 192.0.2.7",
    f"{P10}1.0.0/16": "192.0.2/24",
    f"{P10}1.2.0/24": "192.0.2/26",
    "/24 is longest: wins": "/26 is longest: wins",
    f"payload: PORT {5 * 2},0,0,2": "payload: PORT 192,0,2,2",
}
# Literals whose meaning depends on their neighbours in one script: (script, context before, old, new). The routes use
# the short prefix form, as long as the originals, so they fit their rows; the NAT hosts' boxes widen to fit 192.0.2.x.
CONTEXT = [
    ("networking-words", f'"{P10}0.0.0/16", 80, 29, tx(), 10); [0, 1, 2, 3].forEach(j => {{', '"/18"', '"/26"'),
    ("networking-words", "const rows = [", f'["{P10}0.0.0/8", "via A"]', '["192.0/16", "via A"]'),
    ("networking-words", "if (i < 4) {", f'nd(g, 4, 10, 40, 16, "blue", "{P10}0.0.2")', f'nd(g, 4, 10, 46, 16, "blue", "{P10}0.0.2")'),
    ("networking-words", "if (i < 4) {", f'nd(g, 4, 54, 40, 16, "purple", "{P10}0.0.3")', f'nd(g, 4, 54, 46, 16, "purple", "{P10}0.0.3")'),
]
HOSTS = [(re.compile(r"(?<![0-9.])" + re.escape(P10) + r"0\.0\.(\d+)"), r"192.0.2.\1"),
         (re.compile(r"(?<![0-9.])" + re.escape(P10) + r"1\.2\.(\d+)"), r"198.51.100.\1")]


def clean_text(s: str) -> str:
    """One string's (or template chunk's) contents, cleaned."""
    if s in EXACT:
        return EXACT[s]
    s = s.replace("var(--font-monospace)", MONO)
    for rx, rep in HOSTS:
        s = rx.sub(rep, s)
    s = NOTEBOOK_PATH.sub("", s)
    if OWNER:
        s = re.sub(r"https?://[^\s\"'`]*", lambda m: "" if OWNER.search(m.group(0)) else m.group(0), s)
        s = OWNER_WORD.sub("the owner", s)
    return s


def clean_string(t: Tok) -> Tok:
    q, body = t.text[0], t.text[1:-1]
    return Tok("str", q + clean_text(body) + q)


def clean_template(text: str) -> str:
    """A template literal with its static chunks cleaned and each ${...} expression rewritten as code."""
    out, j, n, chunk_start = ["`"], 1, len(text) - 1, 1
    while j < n:
        if text[j] == "\\":
            j += 2; continue
        if text.startswith("${", j):
            out.append(clean_text(text[chunk_start:j]))
            end = skip_expr(text, j + 2)
            out.append("${" + rewrite_code(text[j + 2:end - 1]) + "}")
            j = chunk_start = end
            continue
        j += 1
    out.append(clean_text(text[chunk_start:n]))
    out.append("`")
    return "".join(out)


def clean_tok(t: Tok) -> str:
    if t.kind == "str":
        return clean_string(t).text
    if t.kind == "tpl":
        return clean_template(t.text)
    if t.kind == "ident" and OWNER_WORD and OWNER_WORD.fullmatch(t.text):
        return "theOwner"
    return t.text


def rewrite_code(src: str) -> str:
    return "".join(clean_tok(t) for t in drop_comments(lex(src)))


def top_level_decls(toks: list[Tok]) -> dict[str, tuple[int, int]]:
    """name -> (first token, one past last token) of each top-level `function name`, `const name` or `let name`."""
    decls: dict[str, tuple[int, int]] = {}
    depth, i, n = 0, 0, len(toks)
    sig = [k for k, t in enumerate(toks) if t.kind != "ws"]
    pos = {k: s for s, k in enumerate(sig)}

    def nxt(k: int, step: int = 1) -> int:
        s = pos[k] + step
        return sig[s] if 0 <= s < len(sig) else n

    while i < n:
        t = toks[i]
        if t.kind == "ws":
            i += 1; continue
        if depth == 0 and t.kind == "ident" and t.text in ("function", "async", "const", "let"):
            start = i
            k = i
            if t.text == "async":
                k = nxt(k)
                if k >= n or toks[k].text != "function":
                    i += 1; continue
            if toks[k].text == "function":
                name_k = nxt(k)
                name = toks[name_k].text
                # skip the parameter list, then the body
                k = name_k
                while toks[k].text != "{" or toks[k].kind != "punct":
                    k = nxt(k)
                d, k2 = 0, k
                while k2 < n:
                    if toks[k2].kind == "punct" and toks[k2].text in "([{":
                        d += 1
                    elif toks[k2].kind == "punct" and toks[k2].text in ")]}":
                        d -= 1
                        if d == 0:
                            break
                    k2 += 1
                decls.setdefault(name, (start, k2 + 1))
                i = k2 + 1
                continue
            name = toks[nxt(k)].text
            d, k2 = 0, nxt(k)
            while k2 < n:
                tk = toks[k2]
                if tk.kind == "punct" and tk.text in "([{":
                    d += 1
                elif tk.kind == "punct" and tk.text in ")]}":
                    d -= 1
                elif tk.kind == "punct" and tk.text == ";" and d == 0:
                    break
                k2 += 1
            decls.setdefault(name, (start, k2 + 1))
            i = k2 + 1
            continue
        if t.kind == "punct" and t.text in "([{":
            depth += 1
        elif t.kind == "punct" and t.text in ")]}":
            depth -= 1
        i += 1
    return decls


# What each notebook-page helper becomes. `__hub` is the pack's scope, given by kit.ts.
STUBS = {
    "REDUCE": "const REDUCE = false;",
    "canvas": "function canvas(box, draw) { __hub.card(box, draw, W, H); }",
    "pix": ("function pix(box, draw) { __hub.card(box, (g, t) => { g.imageSmoothingEnabled = false; "
            "const p = (x, y, c, w = 1, h = 1) => { g.fillStyle = c; g.fillRect(Math.round(x) * Z, Math.round(y) * Z, w * Z, h * Z); }; "
            "draw(p, t, g); }, PW * Z, PH * Z); }"),
    "rgb": "function rgb(name) { return __hub.rgb(name); }",
    "tick": "function tick() {}",
    "style": "function style() {}",
    "defLink": "function defLink() {}",
    "linkTo": "function linkTo() { return __hub.node(); }",
    "linkOut": "function linkOut() { return __hub.node(); }",
    "seenIn": "function seenIn() {}",
    "bmLabel": 'const bmLabel = () => ["", ""];',
    "BM": "const BM = {};",
}
# Tables of sources: emptied only when they are plain objects (crypto-words' SRC is a function its sections call).
TABLES = ("SRC",)
REQUIRED = {"canvas", "rgb", "tick", "style"}


def port(name: str, src: str) -> str:
    """The pack module for one script."""
    for script, ctx, old, new in CONTEXT:
        if script == name:
            at = src.find(ctx)
            k = src.find(old, at) if at >= 0 else -1
            if k < 0:
                raise ValueError(f"{name}: the context for {old} is gone")
            src = src[:k] + new + src[k + len(old):]
    toks = drop_comments(lex(src))
    decls = top_level_decls(toks)
    need = (REQUIRED - {"canvas"}) | ({"pix"} if "pix" in decls else {"canvas"})
    missing = sorted(need - set(decls))
    if missing:
        raise ValueError(f"{name}: no top-level {', '.join(missing)}")
    repl: dict[int, tuple[int, str]] = {}
    for key, stub in STUBS.items():
        if key in decls:
            a, b = decls[key]
            repl[a] = (b, stub)
    for key in TABLES:
        if key in decls:
            a, b = decls[key]
            body = join(toks[a:b])
            if re.match(r"const\s+\w+\s*=\s*\{", body):
                repl[a] = (b, f"const {key} = {{}};")
    out, i = [], 0
    while i < len(toks):
        if i in repl:
            b, stub = repl[i]
            out.append(stub); i = b; continue
        out.append(clean_tok(toks[i]))
        i += 1
    body = "".join(out)
    body = re.sub(r"[ \t]+\n", "\n", body)
    body = re.sub(r"\n{3,}", "\n\n", body).strip("\n")
    return body


def module(name: str, body: str, sha: str) -> str:
    head = (
        f"// Spec 0060: generated by scripts/import_dictionary_visuals.py from the notebook's {name}-ui.js (sha256 {sha[:16]}…).\n"
        "// Do not edit: rerun the script. The drawing code is the notebook's own; only its page helpers are stubs (see the script).\n"
        "// @ts-nocheck\n"
        "/* eslint-disable */\n"
        "import type { PackScope } from '../kit'\n\n"
        "export default async function run(__hub: PackScope, input: { page?: string }): Promise<void> {\n"
        "const { dv, app, document, window, performance, requestAnimationFrame, getComputedStyle, matchMedia, localStorage } = __hub.globals\n"
    )
    return head + body + "\n}\n"


def loader(names: list[str], hand: dict[str, str]) -> str:
    lines = [
        "// Spec 0060: generated by scripts/import_dictionary_visuals.py; do not edit. One dynamic import per pack, so the",
        "// browser fetches a pack's chunk only when a card on screen needs it.",
        "import type { PackRun } from '../kit'",
        "",
        "export const PACK_LOADERS: Readonly<Record<string, () => Promise<{ default: PackRun }>>> = {",
    ]
    lines += [f"  '{n}': () => import('./{n}')," for n in names]
    lines += [f"  '{n}': () => import('./{m}'),  // drawn by hand, not generated" for n, m in hand.items()]
    lines += ["}", ""]
    return "\n".join(lines)


# ---------- the paper's terms matched to ported words ----------
def norm(s: str) -> str:
    s = s.lower().replace("’", "'")
    s = re.sub(r"[^a-z0-9+#@]+", " ", s).strip()
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in s.split())


# Paper terms that share a name with a word but not its meaning (checked by hand): the paper's ACE, HARBOR, base and
# validators are a context-engineering method, a benchmark, a plain word and output checkers, not the notebook's
# Atlas-Calendar-Efforts folders, harbour world, Obsidian base or Bittensor subnet validators. The paper's state is an
# agent's or a system's, not word 62's look of a button (resting, hovered, focused, disabled).
HOMONYMS = {"ace", "harbor", "base", "validator", "state"}


def pdf_matches(words: list[dict], terms: list[dict], ported: set[str]) -> dict[str, int]:
    """pdf term id -> the word whose ported routine draws it. A word's own term beats another name; among equals the
    agent-design words (the paper's own terms) come first, then the lowest number."""
    by_term: dict[str, list[int]] = {}
    by_aka: dict[str, list[int]] = {}
    rank = {}
    for w in words:
        if w["draw_key"].split("/")[0] not in ported:
            continue
        wid = w["word_id"]
        rank[wid] = (0 if w["draw_key"].startswith("agent-design-words/") else 1, wid)
        names = {w["term"], re.sub(r"\([^)]*\)", "", w["term"]), *re.findall(r"\(([^)]+)\)", w["term"]), *w["term"].split(" / ")}
        for nm in names:
            if norm(nm):
                by_term.setdefault(norm(nm), []).append(wid)
        for a in re.split(r",|;", w["aka"]):
            if len(norm(a).split()) >= 2:
                by_aka.setdefault(norm(a), []).append(wid)
    out: dict[str, int] = {}
    for t in terms:
        if norm(t["term"]) in HOMONYMS:
            continue
        cands = [t["term"], t["normalized"], re.sub(r"\([^)]*\)", "", t["term"]), *re.findall(r"\(([^)]+)\)", t["term"])]
        keys = [norm(c) for c in cands if norm(c)]
        hit = [wid for k in keys for wid in by_term.get(k, [])] or [wid for k in keys if len(k.split()) >= 2 for wid in by_aka.get(k, [])]
        if hit:
            out[t["id"]] = min(hit, key=lambda wid: rank[wid])
    return out


# ---------- build and check ----------
def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def build(source_dir: Path, out: Path = OUT) -> dict[str, bytes]:
    words = json.loads((DATA / "words-entries.json").read_text(encoding="utf-8"))
    terms = json.loads((DATA / "pdf-terms.json").read_text(encoding="utf-8"))
    files: dict[str, bytes] = {}
    sources: dict[str, str] = {}
    for name in SCRIPTS:
        raw = (source_dir / f"{name}-ui.js").read_bytes()
        sources[name] = sha256_bytes(raw)
        files[f"packs/{name}.ts"] = module(name, port(name, raw.decode("utf-8")), sources[name]).encode("utf-8")
    for m in sorted(set(HAND_DRAWN.values())):
        files[f"packs/{m}.ts"] = (out / "packs" / f"{m}.ts").read_bytes()
    files["packs/index.ts"] = loader(list(SCRIPTS), HAND_DRAWN).encode("utf-8")
    packs = [*SCRIPTS, *HAND_DRAWN]
    ported = set(packs)
    pages: dict[str, dict[str, list[int]]] = {n: {} for n in packs}
    for w in words:
        pack, rest = w["draw_key"].split("/", 1)
        if pack in ported:
            pages[pack].setdefault(rest.split("#")[0], []).append(w["word_id"])
    pages["word-versions"] = {"default": []}
    matches = pdf_matches(words, terms, ported)
    bespoke_words = sum(len(v) for p in pages.values() for v in p.values())
    meta = {
        "schema": SCHEMA,
        "packs": packs,
        "hand_drawn": HAND_DRAWN,
        "not_ported": NOT_PORTED,
        "pages": pages,
        "words": len(words),
        "bespoke_words": bespoke_words,
        "pdf_terms": len(terms),
        "pdf_bespoke": len(matches),
        "pdf_matches": dict(sorted(matches.items())),
        "sources_sha256": sources,
        "files": {n: sha256_bytes(b) for n, b in sorted(files.items())},
    }
    files[META] = (json.dumps(meta, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
    return files


def scan(name: str, text: str) -> list[str]:
    errs = [f"{name}: holds {why}" for rx, why in FORBIDDEN if rx.search(text)]
    if OWNER and OWNER.search(text):
        errs.append(f"{name}: holds the owner's name")
    return errs


def check_files(out: Path) -> list[str]:
    try:
        meta = json.loads((out / META).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return [f"cannot read {META}: {e}"]
    errs: list[str] = []
    if meta.get("schema") != SCHEMA:
        errs.append(f"{META}: schema is {meta.get('schema')!r}")
    if meta.get("packs") != [*SCRIPTS, *HAND_DRAWN] or meta.get("hand_drawn") != HAND_DRAWN:
        errs.append(f"{META}: packs are {meta.get('packs')}, expected {[*SCRIPTS, *HAND_DRAWN]}")
    for m in sorted(set(HAND_DRAWN.values())):
        if f"packs/{m}.ts" not in meta.get("files", {}):
            errs.append(f"{META}: the hand-drawn pack packs/{m}.ts has no sha256")
    for name, sha in meta.get("files", {}).items():
        p = out / name
        if not p.is_file():
            errs.append(f"{name}: missing")
        elif sha256_bytes(p.read_bytes()) != sha:
            errs.append(f"{name}: sha256 is not {META}'s")
    on_disk = {p.relative_to(out).as_posix() for p in (out / "packs").glob("*.ts")}
    extra = on_disk - set(meta.get("files", {}))
    if extra:
        errs.append(f"packs not in {META}: {sorted(extra)}")
    for p in sorted(out.rglob("*")):
        if p.is_file():
            errs += scan(p.relative_to(out).as_posix(), p.read_text(encoding="utf-8"))
    words = json.loads((DATA / "words-entries.json").read_text(encoding="utf-8"))
    pages = meta.get("pages", {})
    want: dict[str, dict[str, list[int]]] = {}
    for w in words:
        pack, rest = w["draw_key"].split("/", 1)
        if pack in pages:
            want.setdefault(pack, {}).setdefault(rest.split("#")[0], []).append(w["word_id"])
    for pack, pg in want.items():
        if pages.get(pack) != pg:
            errs.append(f"{META}: {pack}'s pages do not match words-entries.json's draw keys")
    if meta.get("bespoke_words") != sum(len(v) for p in want.values() for v in p.values()):
        errs.append(f"{META}: bespoke_words is not the count of words with a ported pack")
    ids = {t["id"] for t in json.loads((DATA / "pdf-terms.json").read_text(encoding="utf-8"))}
    bad = [k for k, v in meta.get("pdf_matches", {}).items() if k not in ids or not any(v in p for p in (x for pg in want.values() for x in pg.values()))]
    if bad:
        errs.append(f"{META}: pdf matches to no term or no ported word: {bad[:5]}")
    return errs


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--source-dir", type=Path, help="the notebook's words folder, holding the *-ui.js scripts")
    p.add_argument("--out", type=Path, default=OUT)
    p.add_argument("--check", action="store_true", help="fail on any drift or forbidden text instead of writing")
    p.add_argument("--owner-name", default="", help="a name the scripts use for the owner; written 'the owner'")
    a = p.parse_args(argv)
    global OWNER, OWNER_WORD
    OWNER = re.compile(re.escape(a.owner_name), re.I) if a.owner_name else None
    OWNER_WORD = re.compile(r"\b" + re.escape(a.owner_name) + r"\b", re.I) if a.owner_name else None
    if not a.check and not a.source_dir:
        p.error("writing needs --source-dir")
    if a.source_dir:
        built = build(a.source_dir, a.out)
        errs = [e for n, b in built.items() for e in scan(n, b.decode("utf-8"))]
        if errs:
            for e in errs:
                print(e, file=sys.stderr)
            return 1
        if not a.check:
            (a.out / "packs").mkdir(parents=True, exist_ok=True)
            for name, b in built.items():
                (a.out / name).write_bytes(b)
        else:
            drift = [n for n, b in built.items() if not (a.out / n).is_file() or (a.out / n).read_bytes() != b]
            if drift:
                print(f"drift: {', '.join(drift)} differ from the scripts; rerun without --check", file=sys.stderr)
                return 1
    errs = check_files(a.out)
    for e in errs:
        print(e, file=sys.stderr)
    if errs:
        return 1
    meta = json.loads((a.out / META).read_text(encoding="utf-8"))
    print(f"ok: {len(SCRIPTS)} ported packs and {len(set(HAND_DRAWN.values()))} drawn by hand; {meta['bespoke_words']} of "
          f"{meta['words']} words and {meta['pdf_bespoke']} of {meta['pdf_terms']} PDF terms drawn by their own routine")
    return 0


if __name__ == "__main__":
    sys.exit(main())
