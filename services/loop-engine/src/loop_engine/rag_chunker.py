"""A deterministic chunker for retrieval (spec 0033). Standard library only.

`chunk_document(text, source_ref)` splits a document into overlapping windows of tokens, 500 with 50 shared by default,
and names the document by `content_sha256`, the sha256 of its UTF-8 bytes: the same key the fact graph's
`evidence.content_sha256` holds, so a chunk can be traced to the evidence a fact cites.

A token is a maximal run of non-whitespace characters. A chunk is the text from its first token's first character to its
last token's last character, spacing kept, so `text[chunk.char_start:chunk.char_end] == chunk.content`. Windows start
every `target_tokens - overlap_tokens` tokens, and the last window is the first that reaches the document's end, so no
chunk is only overlap. The same text and parameters always give the same chunks and hashes.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass

DEFAULT_TARGET_TOKENS = 500
DEFAULT_OVERLAP_TOKENS = 50
MAX_SOURCE_REF = 2048
_TOKEN = re.compile(r"\S+")


class ChunkError(ValueError):
    """A document or parameter the chunker refuses; nothing was chunked."""


@dataclass(frozen=True)
class TextChunk:
    chunk_index: int
    content: str
    char_start: int
    char_end: int
    token_count: int
    chunk_sha256: str


@dataclass(frozen=True)
class ChunkedDocument:
    source_ref: str
    content_sha256: str
    char_count: int
    token_count: int
    target_tokens: int
    overlap_tokens: int
    chunks: tuple[TextChunk, ...]


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def check_source_ref(source_ref: object) -> str:
    """A source reference is 1 to 2048 characters with no control character (a NUL, a newline, a tab)."""
    if not isinstance(source_ref, str) or not 1 <= len(source_ref) <= MAX_SOURCE_REF:
        raise ChunkError(f"source_ref is a string of 1 to {MAX_SOURCE_REF} characters")
    if any(unicodedata.category(ch) == "Cc" for ch in source_ref) or not _encodes(source_ref):
        raise ChunkError("source_ref holds a control character or is not valid Unicode")
    return source_ref


def chunk_document(
    text: str,
    source_ref: str,
    *,
    target_tokens: int = DEFAULT_TARGET_TOKENS,
    overlap_tokens: int = DEFAULT_OVERLAP_TOKENS,
) -> ChunkedDocument:
    """The document's chunks; ChunkError for text that is not a string, holds a NUL or is not valid Unicode, a bad
    source reference, `target_tokens` below 1, or `overlap_tokens` outside `0 <= overlap < target`. Text that is empty
    or only whitespace has no chunks."""
    for name, value in (("target_tokens", target_tokens), ("overlap_tokens", overlap_tokens)):
        if isinstance(value, bool) or not isinstance(value, int):
            raise ChunkError(f"{name} is an integer")
    if target_tokens < 1:
        raise ChunkError("target_tokens is at least 1")
    if not 0 <= overlap_tokens < target_tokens:
        raise ChunkError("overlap_tokens is from 0 to target_tokens - 1")
    check_source_ref(source_ref)
    if not isinstance(text, str):
        raise ChunkError("text is a string")
    if "\x00" in text or not _encodes(text):
        raise ChunkError("text holds a NUL or is not valid Unicode")

    spans = [m.span() for m in _TOKEN.finditer(text)]
    step = target_tokens - overlap_tokens
    chunks: list[TextChunk] = []
    for first in range(0, len(spans), step):
        window = spans[first : first + target_tokens]
        start, end = window[0][0], window[-1][1]
        content = text[start:end]
        chunks.append(TextChunk(len(chunks), content, start, end, len(window), sha256_text(content)))
        if first + target_tokens >= len(spans):
            break
    return ChunkedDocument(
        source_ref=source_ref,
        content_sha256=sha256_text(text),
        char_count=len(text),
        token_count=len(spans),
        target_tokens=target_tokens,
        overlap_tokens=overlap_tokens,
        chunks=tuple(chunks),
    )


def _encodes(text: str) -> bool:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:  # a lone surrogate
        return False
    return True
