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

# Zero-width, directional override, and invisible formatting characters.
_ZERO_WIDTH_RE = re.compile(
    r"[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]"
)

# HTML/XML comments that can hide prompt-injection payloads.
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)

# Chat-template boundary / role-override tokens.
_ROLE_TAG_RE = re.compile(
    r"(?i)(?:"
    r"<\|(?:im_start|im_end|system|user|assistant|endoftext|tool_call|tool_response)\|>"
    r"|\[/?INST\]"
    r"|<<?/?SYS>>?"
    r"|</?(?:system|developer|assistant_override|prompt_override|tool_call|function_call)>"
    r")"
)

# Fake XML tool-call / function-call blocks emitted by untrusted pages/posts.
_FAKE_TOOL_BLOCK_RE = re.compile(
    r"(?is)<(?:tool_call|function_call)\b[^>]*>.*?</(?:tool_call|function_call)>"
)

# High-confidence prompt-injection directive phrases (line-scoped removal).
_DIRECTIVE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "ignore_previous",
        re.compile(
            r"(?i)\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?"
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

    # 1. Strip invisible / zero-width / bidi smuggling characters.
    cleaned, zw_count = _ZERO_WIDTH_RE.subn("", raw)
    if zw_count:
        _add_finding("zero_width_chars")

    # 2. Strip HTML/XML comments.
    cleaned, comment_count = _HTML_COMMENT_RE.subn("", cleaned)
    stripped_tags = comment_count
    if comment_count:
        _add_finding("html_comment")

    # 3. Strip fake tool-call / function-call XML blocks.
    cleaned, block_count = _FAKE_TOOL_BLOCK_RE.subn("", cleaned)
    stripped_tags += block_count
    if block_count:
        _add_finding("fake_tool_block")

    # 4. Strip role-override / chat-template boundary tags.
    cleaned, tag_count = _ROLE_TAG_RE.subn("", cleaned)
    stripped_tags += tag_count
    if tag_count:
        _add_finding("role_override_tag")

    # 5. Drop lines containing high-confidence prompt-injection directives.
    stripped_directives = 0
    kept_lines: list[str] = []
    for line in cleaned.splitlines():
        matched_label: str | None = None
        for label, pattern in _DIRECTIVE_PATTERNS:
            if pattern.search(line):
                matched_label = label
                break
        if matched_label is not None:
            stripped_directives += 1
            _add_finding(matched_label)
            continue
        kept_lines.append(line)

    cleaned = "\n".join(kept_lines)
    # Collapse excessive blank lines introduced by removals.
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()

    truncated = False
    if max_chars > 0 and len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars].rstrip()
        truncated = True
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
