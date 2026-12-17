"""Success stories & testimonials validation, consent gating, photo safety, and moderation service."""

from __future__ import annotations

import logging
import math
import os
import re
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Deque

from config import Config
from utils.errors import NotFoundError, RateLimitError, ServiceUnavailableError, ValidationError

logger = logging.getLogger(__name__)

TESTIMONIALS_BUCKET = "testimonial-photos"
MAX_PHOTO_BYTES = 2 * 1024 * 1024  # 2 MB
MIN_FORM_DWELL_SECONDS = 1.5

CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
HEADER_NEWLINE_RE = re.compile(r"[\r\n]")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

EXPERIENCE_TYPES: dict[str, str] = {
    "secured_employment": "Secured employment after improving CV",
    "interview_invitations": "Received interview invitations",
    "cover_letter_improvement": "Created better cover letters",
    "application_quality": "Improved job application quality",
    "interview_preparation": "Prepared successfully for interviews",
    "other_features": "Benefited from other CareerCraft AI features",
}

FEATURE_OPTIONS: dict[str, str] = {
    "cv_builder": "Tailored CV Builder",
    "cover_letter_generator": "Cover Letter Generator",
    "job_analyser": "Job Description Analyser",
    "application_studio": "Application Studio Workflow",
    "interview_prep": "Interview Preparation",
    "cv_upload_extraction": "CV Upload & Extraction",
    "application_tracker": "Application Tracker",
    "other": "CareerCraft AI Toolkit",
}

MODERATION_STATUSES = frozenset({"pending", "approved", "rejected"})


class TestimonialRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter keyed by client IP / user ID."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, Deque[float]] = {}

    def check_and_record(
        self,
        keys: list[str],
        *,
        max_requests: int,
        window_seconds: int,
        now: float | None = None,
    ) -> None:
        current = time.monotonic() if now is None else now
        cutoff = current - max(1, window_seconds)

        with self._lock:
            for key in keys:
                bucket = self._buckets.get(key)
                if bucket is None:
                    bucket = deque()
                    self._buckets[key] = bucket
                while bucket and bucket[0] <= cutoff:
                    bucket.popleft()
                if len(bucket) >= max_requests:
                    retry_after = max(1, int(math.ceil(bucket[0] + window_seconds - current)))
                    wait_minutes = max(1, (retry_after + 59) // 60)
                    raise RateLimitError(
                        message=(
                            f"Too many story submissions from this connection. Please wait about "
                            f"{wait_minutes} minute(s) before submitting again."
                        ),
                        error_code="testimonial_rate_limit_exceeded",
                        details={"retry_after_seconds": retry_after},
                    )

            for key in keys:
                self._buckets[key].append(current)

    def clear(self) -> None:
        with self._lock:
            self._buckets.clear()


_testimonial_rate_limiter = TestimonialRateLimiter()


def reset_testimonial_rate_limiter() -> None:
    """Clear tracked testimonial rate-limit buckets (used in automated tests)."""
    _testimonial_rate_limiter.clear()


def _normalize_single_line(value: Any) -> str:
    return re.sub(r"[ \t]+", " ", str(value or "").strip())


def _parse_bool_flag(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value == 1
    text = str(value or "").strip().lower()
    return text in ("true", "1", "yes", "on")


def _parse_optional_rating(value: Any) -> int | None:
    if value is None or str(value).strip() == "":
        return None
    try:
        parsed = int(str(value).strip())
    except (TypeError, ValueError) as exc:
        raise ValidationError(
            "Star rating must be an integer between 1 and 5.",
            details={"fields": {"rating": "Select a rating between 1 and 5 stars or leave blank."}},
        ) from exc
    if parsed < 1 or parsed > 5:
        raise ValidationError(
            "Star rating must be between 1 and 5.",
            details={"fields": {"rating": "Select a rating between 1 and 5 stars or leave blank."}},
        )
    return parsed


def detect_and_validate_photo(
    filename: str,
    file_bytes: bytes,
    *,
    max_bytes: int = MAX_PHOTO_BYTES,
) -> tuple[str, str]:
    """Validate optional profile image via magic bytes (PNG, JPEG, WEBP only) and size bounds."""
    if not file_bytes:
        raise ValidationError(
            "Uploaded photograph file is empty.",
            details={"fields": {"photo": "Choose a valid PNG, JPEG, or WEBP image or remove the file."}},
        )
    if len(file_bytes) > max_bytes:
        max_mb = max_bytes / (1024 * 1024)
        raise ValidationError(
            f"Profile photograph exceeds the {max_mb:.0f} MB limit.",
            details={"fields": {"photo": f"Please choose an image smaller than {max_mb:.0f} MB."}},
        )

    ext = os.path.splitext((filename or "").strip().lower())[1]
    if file_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        if ext and ext not in (".png",):
            raise ValidationError(
                "Photo file extension does not match PNG image contents.",
                details={"fields": {"photo": "Upload a valid PNG, JPEG, or WEBP photograph."}},
            )
        return "image/png", "png"

    if file_bytes.startswith(b"\xff\xd8\xff"):
        if ext and ext not in (".jpg", ".jpeg"):
            raise ValidationError(
                "Photo file extension does not match JPEG image contents.",
                details={"fields": {"photo": "Upload a valid PNG, JPEG, or WEBP photograph."}},
            )
        return "image/jpeg", "jpg"

    if len(file_bytes) >= 12 and file_bytes[:4] == b"RIFF" and file_bytes[8:12] == b"WEBP":
        if ext and ext not in (".webp",):
            raise ValidationError(
                "Photo file extension does not match WEBP image contents.",
                details={"fields": {"photo": "Upload a valid PNG, JPEG, or WEBP photograph."}},
            )
        return "image/webp", "webp"

    raise ValidationError(
        "Unsupported image format. Only PNG, JPEG, and WEBP photographs are allowed.",
        details={"fields": {"photo": "Only PNG, JPEG, and WEBP photographs are supported."}},
    )


def validate_testimonial_submission(
    payload: dict[str, Any],
    *,
    has_photo: bool = False,
    now_epoch: float | None = None,
) -> dict[str, Any]:
    """Validate and sanitize testimonial submission fields, anti-spam traps, and explicit consents."""
    if not isinstance(payload, dict):
        raise ValidationError("Invalid request payload.")

    honeypot_value = str(payload.get("website_url") or "").strip()
    if honeypot_value:
        raise ValidationError(
            "Unable to process this submission. Please clear hidden anti-spam fields and try again.",
            details={"spam_blocked": True},
        )

    raw_rendered_at = payload.get("form_rendered_at")
    if raw_rendered_at is not None and str(raw_rendered_at).strip() != "":
        try:
            rendered_num = float(raw_rendered_at)
        except (TypeError, ValueError) as exc:
            raise ValidationError(
                "Invalid form security timestamp. Please reload the page and try again.",
                details={"form": "Invalid form timestamp."},
            ) from exc

        if not math.isfinite(rendered_num) or rendered_num <= 0:
            raise ValidationError(
                "Invalid form security timestamp. Please reload the page and try again.",
                details={"form": "Invalid form timestamp."},
            )

        rendered_sec = rendered_num / 1000.0 if rendered_num > 1e12 else rendered_num
        current_epoch = time.time() if now_epoch is None else now_epoch
        elapsed = current_epoch - rendered_sec
        if 0 <= elapsed < MIN_FORM_DWELL_SECONDS:
            raise ValidationError(
                "Please wait a moment and review your story before submitting.",
                details={"form": "Submission occurred too quickly; please try again."},
            )

    errors: dict[str, str] = {}

    raw_name = str(payload.get("display_name") or "")
    if HEADER_NEWLINE_RE.search(raw_name) or CONTROL_CHAR_RE.search(raw_name):
        errors["display_name"] = "Display name contains unsupported control characters."
        display_name = ""
    else:
        display_name = _normalize_single_line(raw_name)
        if len(display_name) < 2 or len(display_name) > 100:
            errors["display_name"] = "Enter your display name (2 to 100 characters)."

    raw_role = str(payload.get("role_or_category") or "")
    if HEADER_NEWLINE_RE.search(raw_role) or CONTROL_CHAR_RE.search(raw_role):
        errors["role_or_category"] = "Role or career category contains unsupported control characters."
        role_or_category = ""
    else:
        role_or_category = _normalize_single_line(raw_role)
        if len(role_or_category) < 2 or len(role_or_category) > 100:
            errors["role_or_category"] = "Enter your role or career category (2 to 100 characters)."

    experience_type = str(payload.get("experience_type") or "").strip().lower()
    if experience_type not in EXPERIENCE_TYPES:
        errors["experience_type"] = "Select the experience type that best describes your story."

    feature_used = str(payload.get("feature_used") or "").strip().lower()
    if feature_used not in FEATURE_OPTIONS:
        errors["feature_used"] = "Select the CareerCraft AI feature you used."

    raw_outcome = str(payload.get("career_outcome") or "")
    if HEADER_NEWLINE_RE.search(raw_outcome) or CONTROL_CHAR_RE.search(raw_outcome):
        errors["career_outcome"] = "Career outcome contains unsupported control characters."
        career_outcome = ""
    else:
        career_outcome = _normalize_single_line(raw_outcome)
        if len(career_outcome) < 3 or len(career_outcome) > 160:
            errors["career_outcome"] = "Enter your career outcome (3 to 160 characters)."

    raw_text = str(payload.get("testimonial_text") or "")
    normalized_text = raw_text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if CONTROL_CHAR_RE.search(normalized_text.replace("\n", "")):
        errors["testimonial_text"] = "Testimonial contains unsupported control characters."
    elif len(normalized_text) < 20 or len(normalized_text) > 1200:
        errors["testimonial_text"] = "Share between 20 and 1,200 characters about your experience."

    rating: int | None = None
    try:
        rating = _parse_optional_rating(payload.get("rating"))
    except ValidationError as rating_err:
        if isinstance(rating_err.details, dict) and isinstance(rating_err.details.get("fields"), dict):
            errors.update(rating_err.details["fields"])
        else:
            errors["rating"] = rating_err.message

    consent_testimonial = _parse_bool_flag(payload.get("consent_testimonial"))
    consent_display_name = _parse_bool_flag(payload.get("consent_display_name"))
    consent_photo = _parse_bool_flag(payload.get("consent_photo"))

    if not consent_testimonial:
        errors["consent_testimonial"] = (
            "Confirm explicit consent to review and publish your testimonial."
        )
    if not consent_display_name:
        errors["consent_display_name"] = (
            "Confirm explicit consent to display your name and role if approved."
        )
    if has_photo and not consent_photo:
        errors["consent_photo"] = (
            "Confirm consent to publicly display your uploaded photograph, or remove the file."
        )

    if errors:
        raise ValidationError(
            "Please review the highlighted fields before submitting your story.",
            details={"fields": errors},
        )

    return {
        "display_name": display_name,
        "role_or_category": role_or_category,
        "experience_type": experience_type,
        "feature_used": feature_used,
        "career_outcome": career_outcome,
        "testimonial_text": normalized_text,
        "rating": rating,
        "consent_testimonial": consent_testimonial,
        "consent_display_name": consent_display_name,
        "consent_photo": bool(consent_photo and has_photo),
    }


def serialize_public_testimonial(row: dict[str, Any]) -> dict[str, Any] | None:
    """Serialize a database row for public consumption strictly if approved and consented."""
    if not isinstance(row, dict):
        return None
    if row.get("moderation_status") != "approved":
        return None
    if not bool(row.get("consent_testimonial")):
        return None

    testimonial_id = str(row.get("id") or "").strip()
    if not testimonial_id:
        return None

    feature_key = str(row.get("feature_used") or "other").strip().lower()
    exp_key = str(row.get("experience_type") or "other_features").strip().lower()

    has_consented_name = bool(row.get("consent_display_name"))
    display_name = str(row.get("display_name") or "").strip() if has_consented_name else "Verified CareerCraft User"

    has_consented_photo = bool(row.get("consent_photo")) and bool(str(row.get("photo_path") or "").strip())
    photo_url = f"/api/testimonials/{testimonial_id}/photo" if has_consented_photo else None

    raw_rating = row.get("rating")
    rating = int(raw_rating) if isinstance(raw_rating, int) and 1 <= raw_rating <= 5 else None

    return {
        "id": testimonial_id,
        "display_name": display_name,
        "role_or_category": str(row.get("role_or_category") or "").strip(),
        "experience_type": exp_key,
        "experience_label": EXPERIENCE_TYPES.get(exp_key, "CareerCraft AI Experience"),
        "feature_used": feature_key,
        "feature_label": FEATURE_OPTIONS.get(feature_key, "CareerCraft AI"),
        "career_outcome": str(row.get("career_outcome") or "").strip(),
        "testimonial_text": str(row.get("testimonial_text") or "").strip(),
        "rating": rating,
        "photo_url": photo_url,
        "created_at": row.get("created_at"),
    }


def serialize_public_testimonials(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Filter and serialize a list of rows so only approved, consented testimonials are ever returned."""
    out: list[dict[str, Any]] = []
    for row in rows or []:
        serialized = serialize_public_testimonial(row)
        if serialized is not None:
            out.append(serialized)
    return out


def _get_backend_client():
    from services.supabase_service import get_secret_client

    return get_secret_client()


def _handle_db_error(exc: Exception, operation: str):
    from services.supabase_service import classify_supabase_exception

    classify_supabase_exception(exc, operation=operation)


def list_approved_testimonials(limit: int = 18) -> list[dict[str, Any]]:
    """Fetch approved and consented testimonials ordered newest first."""
    safe_limit = max(1, min(int(limit or 18), 50))
    client = _get_backend_client()
    try:
        res = (
            client.table("testimonials")
            .select(
                "id, display_name, role_or_category, experience_type, feature_used, "
                "career_outcome, testimonial_text, rating, photo_path, "
                "consent_testimonial, consent_display_name, consent_photo, "
                "moderation_status, created_at"
            )
            .eq("moderation_status", "approved")
            .eq("consent_testimonial", True)
            .order("created_at", desc=True)
            .limit(safe_limit)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raw = str(exc).lower()
        if "pgrst205" in raw or "schema cache" in raw or "does not exist" in raw:
            logger.info("Testimonials table not yet migrated; returning empty approved list.")
            return []
        _handle_db_error(exc, "loading approved testimonials")

    return serialize_public_testimonials(res.data or [])


def submit_testimonial(
    cfg: Config,
    payload: dict[str, Any],
    *,
    photo_filename: str = "",
    photo_bytes: bytes | None = None,
    user_id: str | None = None,
    client_ip: str = "unknown",
) -> dict[str, Any]:
    """Validate, rate-limit, optionally store validated photo, and insert pending testimonial."""
    has_photo = bool(photo_bytes is not None and len(photo_bytes) > 0)
    cleaned = validate_testimonial_submission(payload, has_photo=has_photo)

    photo_mime: str | None = None
    photo_ext: str | None = None
    if has_photo and photo_bytes is not None:
        photo_mime, photo_ext = detect_and_validate_photo(photo_filename, photo_bytes)

    ip_key = f"ip:{(client_ip or 'unknown').strip()}"
    keys = [ip_key]
    if user_id:
        keys.append(f"user:{user_id}")

    _testimonial_rate_limiter.check_and_record(
        keys,
        max_requests=cfg.TESTIMONIAL_RATE_LIMIT_MAX,
        window_seconds=cfg.TESTIMONIAL_RATE_LIMIT_WINDOW_SEC,
    )

    testimonial_id = str(uuid.uuid4())
    photo_path: str | None = None
    client = _get_backend_client()

    if has_photo and photo_bytes is not None and photo_mime and photo_ext:
        photo_path = f"submissions/{testimonial_id}/avatar.{photo_ext}"
        try:
            client.storage.from_(TESTIMONIALS_BUCKET).upload(
                path=photo_path,
                file=photo_bytes,
                file_options={"content-type": photo_mime, "upsert": "false"},
            )
        except Exception as exc:  # noqa: BLE001
            raise ServiceUnavailableError(
                "Unable to upload your profile photograph right now. Please try submitting without a photo or retry shortly.",
                error_code="testimonial_photo_upload_failed",
            ) from exc

    row = {
        "id": testimonial_id,
        "user_id": user_id,
        "display_name": cleaned["display_name"],
        "role_or_category": cleaned["role_or_category"],
        "experience_type": cleaned["experience_type"],
        "feature_used": cleaned["feature_used"],
        "career_outcome": cleaned["career_outcome"],
        "testimonial_text": cleaned["testimonial_text"],
        "rating": cleaned["rating"],
        "photo_path": photo_path,
        "photo_mime_type": photo_mime,
        "consent_testimonial": cleaned["consent_testimonial"],
        "consent_display_name": cleaned["consent_display_name"],
        "consent_photo": cleaned["consent_photo"],
        # Server unconditionally forces 'pending'; clients can never self-approve.
        "moderation_status": "pending",
    }

    try:
        client.table("testimonials").insert(row).execute()
    except Exception as exc:  # noqa: BLE001
        if photo_path:
            try:
                client.storage.from_(TESTIMONIALS_BUCKET).remove([photo_path])
            except Exception:  # noqa: BLE001
                logger.warning("Cleanup of orphaned testimonial photo failed for id=%s", testimonial_id)
        _handle_db_error(exc, "saving testimonial submission")

    return {
        "id": testimonial_id,
        "moderation_status": "pending",
    }


def fetch_approved_testimonial_photo(testimonial_id: str) -> tuple[bytes, str]:
    """Download photo bytes ONLY if the testimonial is approved and photo consent is granted."""
    if not UUID_RE.match(str(testimonial_id or "").strip()):
        raise NotFoundError("Testimonial photo not found.")

    client = _get_backend_client()
    try:
        res = (
            client.table("testimonials")
            .select("id, photo_path, photo_mime_type, moderation_status, consent_testimonial, consent_photo")
            .eq("id", testimonial_id)
            .limit(1)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        _handle_db_error(exc, "loading testimonial photo")

    if not res.data:
        raise NotFoundError("Testimonial photo not found.")

    row = res.data[0]
    if (
        row.get("moderation_status") != "approved"
        or not bool(row.get("consent_testimonial"))
        or not bool(row.get("consent_photo"))
        or not row.get("photo_path")
    ):
        raise NotFoundError("Testimonial photo not found.")

    photo_path = str(row["photo_path"]).strip()
    if ".." in photo_path or photo_path.startswith("/") or not photo_path.startswith("submissions/"):
        raise NotFoundError("Testimonial photo not found.")

    mime_type = str(row.get("photo_mime_type") or "image/jpeg").strip().lower()
    if mime_type not in ("image/jpeg", "image/png", "image/webp"):
        mime_type = "image/jpeg"

    try:
        image_bytes = client.storage.from_(TESTIMONIALS_BUCKET).download(photo_path)
    except Exception as exc:  # noqa: BLE001
        raise NotFoundError("Testimonial photo could not be retrieved.") from exc

    return bytes(image_bytes), mime_type


def list_testimonials_for_admin(
    status_filter: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """List testimonials across moderation statuses strictly for verified administrators."""
    cleaned_status = str(status_filter or "").strip().lower()
    if cleaned_status and cleaned_status not in MODERATION_STATUSES:
        raise ValidationError("Invalid moderation status filter.")

    safe_limit = max(1, min(int(limit or 50), 100))
    client = _get_backend_client()
    try:
        query = client.table("testimonials").select(
            "id, user_id, display_name, role_or_category, experience_type, feature_used, "
            "career_outcome, testimonial_text, rating, photo_path, "
            "consent_testimonial, consent_display_name, consent_photo, "
            "moderation_status, moderation_notes, moderated_by, moderated_at, created_at, updated_at"
        )
        if cleaned_status:
            query = query.eq("moderation_status", cleaned_status)
        res = query.order("created_at", desc=True).limit(safe_limit).execute()
    except Exception as exc:  # noqa: BLE001
        _handle_db_error(exc, "listing testimonials for moderation")

    return list(res.data or [])


def moderate_testimonial(
    testimonial_id: str,
    *,
    moderation_status: str,
    moderator_label: str,
    moderation_notes: str | None = None,
) -> dict[str, Any]:
    """Update moderation status ('pending', 'approved', 'rejected') strictly on the server."""
    if not UUID_RE.match(str(testimonial_id or "").strip()):
        raise ValidationError("Invalid testimonial ID.")

    next_status = str(moderation_status or "").strip().lower()
    if next_status not in MODERATION_STATUSES:
        raise ValidationError(
            "Moderation status must be 'approved', 'rejected', or 'pending'.",
            details={"fields": {"moderation_status": "Choose approved, rejected, or pending."}},
        )

    notes_clean = _normalize_single_line(moderation_notes or "")[:500] or None
    client = _get_backend_client()

    try:
        existing = (
            client.table("testimonials")
            .select("id, consent_testimonial")
            .eq("id", testimonial_id)
            .limit(1)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        _handle_db_error(exc, "checking testimonial record")

    if not existing.data:
        raise NotFoundError("Testimonial not found.")

    if next_status == "approved" and not bool(existing.data[0].get("consent_testimonial")):
        raise ValidationError("Cannot approve a testimonial that lacks explicit publication consent.")

    updates = {
        "moderation_status": next_status,
        "moderation_notes": notes_clean,
        "moderated_by": str(moderator_label or "admin")[:160],
        "moderated_at": datetime.now(timezone.utc).isoformat(),
    }

    try:
        updated = (
            client.table("testimonials")
            .update(updates)
            .eq("id", testimonial_id)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        _handle_db_error(exc, "updating testimonial moderation status")

    return (updated.data or [updates])[0]
