"""Security utilities: HTTP headers, safe filenames, and path containment checks."""

from __future__ import annotations

import os
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from flask import Response

SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
UUID_STRING_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)

DOCUMENT_TYPE_FILENAME_LABELS: dict[str, str] = {
    "cv": "CV",
    "cover_letter": "Cover_Letter",
    "screening_response": "Application_Responses",
    "application_responses": "Application_Responses",
    "interview_preparation": "Interview_Preparation",
    "interview_prep": "Interview_Preparation",
    "job_analysis": "Job_Analysis",
    "application_package": "Application_Package",
    "personal_statement": "Personal_Statement",
    "statement_of_purpose": "Statement_of_Purpose",
    "professional_bio": "Professional_Bio",
    "other": "Document",
}


def apply_security_headers(response: Response, is_production: bool = True) -> Response:
    """Attach standard security headers to every Flask HTTP response."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-XSS-Protection"] = "0"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Cache-Control"] = "no-store"
    if is_production:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


def sanitize_filename(filename: str, fallback: str = "document") -> str:
    """Sanitize an uploaded filename to prevent path traversal and unsafe characters."""
    base = os.path.basename(filename or "").strip()
    cleaned = SAFE_FILENAME_RE.sub("_", base).strip("._")
    if not cleaned:
        return fallback
    return cleaned[:120]


def build_personalised_document_filename(
    full_name: str | None,
    document_type: str | None,
    extension: str | None = "pdf",
) -> str:
    """
    Build a clean download filename formatted as FirstName_LastName_DocumentType.extension
    using the user's confirmed profile full_name (or CareerCraft_<DocumentType>.<ext> fallback).
    Preserves middle names, hyphens, and apostrophes while stripping unsafe characters.
    """
    clean_ext = re.sub(r"[^A-Za-z0-9]", "", str(extension or "pdf").lstrip(".")).lower() or "pdf"
    doc_key = str(document_type or "").strip().lower()
    doc_label = DOCUMENT_TYPE_FILENAME_LABELS.get(doc_key, "Document")

    raw_name = str(full_name or "").strip()
    if not raw_name or "@" in raw_name or UUID_STRING_RE.match(raw_name):
        name_part = "CareerCraft"
    else:
        normalized = raw_name.replace("\u2019", "'").replace("\u2018", "'")
        normalized = re.sub(r"\s+", "_", normalized)
        # Keep word letters/digits, hyphens, apostrophes, and underscore separators; remove unsafe chars.
        cleaned = re.sub(r"[^\w'-]+", "", normalized)
        cleaned = re.sub(r"_+", "_", cleaned).strip("._-")
        if not cleaned or not any(ch.isalnum() for ch in cleaned):
            name_part = "CareerCraft"
        else:
            name_part = cleaned[:80].strip("._-") or "CareerCraft"

    return f"{name_part}_{doc_label}.{clean_ext}"


def validate_user_storage_path(storage_path: str, user_id: str) -> bool:
    """Verify a Supabase storage path strictly belongs to the authenticated user."""
    if not storage_path or not user_id:
        return False
    if ".." in storage_path or storage_path.startswith("/"):
        return False
    parts = storage_path.split("/")
    return len(parts) >= 3 and parts[0] == str(user_id)
