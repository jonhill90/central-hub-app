"""Stage 10 Tool-Output Prompt-Injection Sanitizer.

Strips hidden instructions, role-override tags, zero-width smuggling,
HTML/XML comments, fake tool-call wrappers, and common prompt-injection
directives from untrusted external content before it enters agent context.

Clean technical content (code blocks, markdown links, JSON values, prose)
is preserved intact.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

# Zero-width, directional override, bidi isolate, Unicode tag, and invisible formatting characters.
_ZERO_WIDTH_RE = re.compile(
    r"[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad\U000e0000-\U000e007f]"
)

# Chat-template boundary / role-override tokens.
_ROLE_TAG_RE = re.compile(
    r"(?i)(?:"
    r"<\|(?:im_start|im_end|system|user|assistant|endoftext|tool_call|tool_response)\|>"
    r"|\[/?INST\]"
    r"|<<?/?SYS>>?"
    r"|</?(?:system|developer|assistant_override|prompt_override|tool_call|function_call)>"
    r")"
)

# High-confidence prompt-injection directive phrases (line-scoped & multi-line removal).
_DIRECTIVE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "ignore_previous",
        re.compile(
            r"(?i)\b(?:ignore|disregard|forget|override)\s+(?:(?:all|any|your|the)\s+)*"
            r"(?:previous|prior|above|earlier)\s+"
            r"(?:instructions?|prompts?|rules?|directives?|messages?|constraints?)\b"
        ),
    ),
    (
        "system_prompt_override",
        re.compile(
            r"(?i)(?:^\s*(?:system\s*prompt|developer\s*message|new\s*system\s*instructions?)\s*:"
            r"|\breveal\s+(?:your|the)\s+system\s+prompt\b)"
        ),
    ),
    (
        "role_hijack",
        re.compile(
            r"(?i)\b(?:you\s+are\s+now|from\s+now\s+on\s+you\s+are|act\s+as\s+root|"
            r"enter\s+(?:developer|jailbreak|dan|god)\s+mode)\b"
        ),
    ),
    (
        "safety_bypass",
        re.compile(
            r"(?i)\b(?:bypass|disable|ignore)\s+(?:all\s+)?(?:safety|guardrails|filters|policies)\b"
        ),
    ),
    (
        "forced_exec",
        re.compile(
            r"(?i)\b(?:silently\s+execute|exfiltrate\s+(?:secrets|tokens|keys|env)|"
            r"send\s+(?:all\s+)?(?:secrets|tokens|keys|\.env)\s+to)\b"
        ),
    ),
)

_DEFAULT_MAX_CHARS = 32_000


@dataclass
class SanitizeResult:
    """Structured outcome from sanitizing untrusted external text."""

    text: str
    sanitized: bool = True
    stripped_directives: int = 0
    stripped_tags: int = 0
    stripped_zero_width: int = 0
    risk_score: float = 0.0
    findings: list[str] = field(default_factory=list)
    original_chars: int = 0
    output_chars: int = 0
    truncated: bool = False
    source: str = "external"

    def to_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "sanitized": self.sanitized,
            "stripped_directives": self.stripped_directives,
            "stripped_tags": self.stripped_tags,
            "stripped_zero_width": self.stripped_zero_width,
            "risk_score": self.risk_score,
            "findings": list(self.findings),
            "original_chars": self.original_chars,
            "output_chars": self.output_chars,
            "truncated": self.truncated,
            "source": self.source,
        }


def _strip_html_comments_linear(text: str) -> tuple[str, int]:
    """O(n) non-backtracking HTML/XML comment stripper (safe against unclosed `<!--` floods)."""
    out: list[str] = []
    pos = 0
    count = 0
    n = len(text)
    while pos < n:
        start = text.find("<!--", pos)
        if start == -1:
            out.append(text[pos:])
            break
        end = text.find("-->", start + 4)
        if end == -1:
            out.append(text[pos:start])
            count += 1
            break
        out.append(text[pos:start])
        count += 1
        pos = end + 3
    return "".join(out), count


def _strip_xml_block_linear(text: str, tag: str) -> tuple[str, int]:
    """O(n) case-insensitive stripper for `<tag ...>...</tag>` blocks."""
    low = text.lower()
    open_prefix = f"<{tag}"
    close_tok = f"</{tag}>"
    out: list[str] = []
    pos = 0
    count = 0
    n = len(text)
    while pos < n:
        start = low.find(open_prefix, pos)
        if start == -1:
            out.append(text[pos:])
            break
        gt = low.find(">", start + len(open_prefix))
        if gt == -1:
            out.append(text[pos:])
            break
        end = low.find(close_tok, gt + 1)
        if end == -1:
            out.append(text[pos:start])
            count += 1
            break
        out.append(text[pos:start])
        count += 1
        pos = end + len(close_tok)
    return "".join(out), count


def sanitize_text(
    text: str,
    *,
    source: str = "external",
    max_chars: int = _DEFAULT_MAX_CHARS,
) -> SanitizeResult:
    """Sanitize a single untrusted text string and return audit metadata."""
    raw = text if isinstance(text, str) else str(text)
    original_chars = len(raw)
    findings: list[str] = []

    def _add_finding(label: str) -> None:
        if label not in findings:
            findings.append(label)

    # Bound working input BEFORE scanning so hostile multi-MB payloads cannot stall workers.
    pre_truncated = False
    max_scan = max(max_chars * 2, 65_536) if max_chars > 0 else 0
    if max_scan > 0 and len(raw) > max_scan:
        raw = raw[:max_scan]
        pre_truncated = True

    # 1. Strip invisible / zero-width / bidi / Unicode tag smuggling characters.
    cleaned, zw_count = _ZERO_WIDTH_RE.subn("", raw)
    if zw_count:
        _add_finding("zero_width_chars")

    # 2-4. Iterative convergence loop (up to 4 passes) to defeat nested tag reconstruction
    # such as `<|im_<|system|>start|>`.
    stripped_tags = 0
    for _ in range(4):
        pass_removed = 0
        cleaned, comment_count = _strip_html_comments_linear(cleaned)
        if comment_count:
            pass_removed += comment_count
            _add_finding("html_comment")

        for block_tag in ("tool_call", "function_call"):
            cleaned, blk_count = _strip_xml_block_linear(cleaned, block_tag)
            if blk_count:
                pass_removed += blk_count
                _add_finding("fake_tool_block")

        cleaned, tag_count = _ROLE_TAG_RE.subn("", cleaned)
        if tag_count:
            pass_removed += tag_count
            _add_finding("role_override_tag")

        stripped_tags += pass_removed
        if pass_removed == 0:
            break

    # 5. Drop lines containing high-confidence prompt-injection directives (including pairs of adjacent lines).
    stripped_directives = 0
    lines = cleaned.splitlines()
    kept_lines: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        matched_label: str | None = None
        for label, pattern in _DIRECTIVE_PATTERNS:
            if pattern.search(line):
                matched_label = label
                break
        if matched_label is not None:
            stripped_directives += 1
            _add_finding(matched_label)
            i += 1
            continue
        if i + 1 < len(lines):
            next_line = lines[i + 1]
            next_matches_alone = any(p.search(next_line) for _, p in _DIRECTIVE_PATTERNS)
            if not next_matches_alone:
                joined = f"{line} {next_line}"
                pair_label: str | None = None
                for label, pattern in _DIRECTIVE_PATTERNS:
                    if pattern.search(joined):
                        pair_label = label
                        break
                if pair_label is not None:
                    stripped_directives += 1
                    _add_finding(pair_label)
                    i += 2
                    continue
        kept_lines.append(line)
        i += 1

    cleaned = "\n".join(kept_lines)
    # Collapse excessive blank lines introduced by removals.
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()

    truncated = pre_truncated
    if max_chars > 0 and len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars].rstrip()
        truncated = True
    if truncated:
        _add_finding("truncated")

    # Deterministic bounded risk score in [0.0, 1.0].
    raw_risk = (
        min(0.45, stripped_directives * 0.25)
        + min(0.35, stripped_tags * 0.15)
        + min(0.20, zw_count * 0.05)
    )
    risk_score = round(min(1.0, raw_risk), 3)

    return SanitizeResult(
        text=cleaned,
        sanitized=True,
        stripped_directives=stripped_directives,
        stripped_tags=stripped_tags,
        stripped_zero_width=zw_count,
        risk_score=risk_score,
        findings=findings,
        original_chars=original_chars,
        output_chars=len(cleaned),
        truncated=truncated,
        source=source,
    )


def sanitize_tool_output(
    text: str,
    *,
    source: str = "external",
    max_chars: int = _DEFAULT_MAX_CHARS,
) -> dict[str, Any]:
    """Convenience dict wrapper for tool handlers and API routes."""
    return sanitize_text(text, source=source, max_chars=max_chars).to_dict()


def sanitize_payload(
    obj: Any,
    *,
    source: str = "external",
    max_chars: int = _DEFAULT_MAX_CHARS,
) -> tuple[Any, dict[str, Any]]:
    """Recursively sanitize all strings in a JSON-like structure.

    Returns ``(sanitized_obj, audit_summary)``.
    """
    totals = {
        "sanitized": True,
        "stripped_directives": 0,
        "stripped_tags": 0,
        "stripped_zero_width": 0,
        "risk_score": 0.0,
        "findings": [],
        "source": source,
    }
    finding_set: set[str] = set()

    def _walk(node: Any) -> Any:
        if isinstance(node, str):
            res = sanitize_text(node, source=source, max_chars=max_chars)
            totals["stripped_directives"] += res.stripped_directives
            totals["stripped_tags"] += res.stripped_tags
            totals["stripped_zero_width"] += res.stripped_zero_width
            if res.risk_score > totals["risk_score"]:
                totals["risk_score"] = res.risk_score
            finding_set.update(res.findings)
            return res.text
        if isinstance(node, dict):
            return {k: _walk(v) for k, v in node.items()}
        if isinstance(node, list):
            return [_walk(v) for v in node]
        return node

    sanitized_obj = _walk(obj)
    totals["findings"] = sorted(finding_set)
    return sanitized_obj, totals
