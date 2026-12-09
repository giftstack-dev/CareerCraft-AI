"""Input validation helpers for REST API payloads and identifiers."""

from __future__ import annotations

import re
import uuid
from typing import Any
from urllib.parse import urlparse

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def is_valid_uuid(value: str) -> bool:
    """Return True if value is a valid UUID string."""
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
        return True
    except (ValueError, TypeError):
        return False


def is_valid_email(value: str) -> bool:
    """Basic structural email validation."""
    if not isinstance(value, str):
        return False
    return bool(EMAIL_RE.match(value.strip()))


_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")


def sanitize_external_url(value: Any, *, max_length: int = 1000) -> str | None:
    """Validate and clean an external http/https URL (blocks javascript:, data:, file:, vbscript:, control chars)."""
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw or len(raw) > max_length:
        return None
    if _CONTROL_CHAR_RE.search(raw):
        return None
    # Reject internal spaces or embedded angle brackets/quotes that break markup
    if any(ch in raw for ch in (" ", "\t", "<", ">", '"')):
        return None

    parsed = urlparse(raw)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        return None
    netloc = (parsed.netloc or "").strip()
    if not netloc or "@" in netloc and not netloc.split("@")[-1]:
        return None
    host = netloc.split("@")[-1].split(":")[0]
    if not host or ("." not in host and host.lower() != "localhost"):
        return None
    # Reconstruct canonical scheme lowercase without corrupting case-sensitive path/query
    idx = raw.find("://")
    if idx <= 0:
        return None
    return f"{scheme}://{raw[idx + 3:]}"


def is_safe_http_url(value: Any) -> bool:
    """Validate URL uses http or https scheme only (blocks javascript: and data:)."""
    return sanitize_external_url(value) is not None


def sanitize_mailto_url(email_value: Any) -> str | None:
    """Validate email address and return a safe mailto: URI without header/query injection."""
    if not isinstance(email_value, str):
        return None
    cleaned = email_value.strip()
    if not cleaned or _CONTROL_CHAR_RE.search(cleaned):
        return None
    if any(ch in cleaned for ch in ("?", "&", "#", "<", ">", '"', "'", " ")):
        return None
    if not is_valid_email(cleaned):
        return None
    return f"mailto:{cleaned}"

