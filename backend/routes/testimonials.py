"""Public success stories & administrative moderation routes."""

from __future__ import annotations

import hmac
import logging

from flask import Blueprint, Response, current_app, request

from config import Config
from services.testimonial_service import (
    EXPERIENCE_TYPES,
    FEATURE_OPTIONS,
    fetch_approved_testimonial_photo,
    list_approved_testimonials,
    list_testimonials_for_admin,
    moderate_testimonial,
    submit_testimonial,
)
from utils.auth import decode_supabase_jwt, extract_bearer_token, fetch_authenticated_supabase_user, has_authoritative_email_verification
from utils.errors import AuthError, ForbiddenError, ValidationError, success_response

logger = logging.getLogger(__name__)
testimonials_bp = Blueprint("testimonials", __name__, url_prefix="/api/testimonials")


def _extract_client_ip() -> str:
    forwarded = request.headers.get("X-Forwarded-For", "").strip()
    if forwarded:
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    return (request.remote_addr or "unknown").strip()


def _try_optional_authenticated_user_id() -> str | None:
    """Resolve authenticated user_id if a valid Bearer token is present, without blocking anonymous visitors."""
    auth_header = (request.headers.get("Authorization") or "").strip()
    if not auth_header:
        return None
    try:
        token = extract_bearer_token(auth_header)
        claims = decode_supabase_jwt(token)
        sub = str(claims.get("sub") or "").strip()
        role = str(claims.get("role") or "").strip()
        if sub and role == "authenticated":
            return sub
    except Exception:  # noqa: BLE001
        return None
    return None


def _require_admin_moderator(cfg: Config) -> str:
    """Enforce administrative authorization via X-Admin-Token or verified ADMIN_USER_EMAILS JWT."""
    admin_token_header = (request.headers.get("X-Admin-Token") or "").strip()
    if cfg.TESTIMONIALS_ADMIN_TOKEN and admin_token_header:
        if hmac.compare_digest(admin_token_header, cfg.TESTIMONIALS_ADMIN_TOKEN):
            return "admin_token"
        raise ForbiddenError("Invalid administrative token.", error_code="admin_forbidden")

    auth_header = request.headers.get("Authorization")
    if not auth_header:
        raise AuthError("Administrator authentication is required.", error_code="missing_token")

    token = extract_bearer_token(auth_header)
    claims = decode_supabase_jwt(token)
    user_id = str(claims.get("sub") or "").strip()
    role = str(claims.get("role") or "").strip()
    if not user_id or role != "authenticated":
        raise AuthError("Invalid authenticated user claims.", error_code="invalid_claims")

    user_obj = fetch_authenticated_supabase_user(token=token, expected_user_id=user_id)
    if not has_authoritative_email_verification(user_obj):
        raise ForbiddenError(
            "Verified administrator account is required.",
            error_code="email_not_verified",
        )

    email = str(user_obj.get("email") or "").strip().lower()
    if not email or email not in cfg.admin_email_set:
        logger.warning("Unauthorized moderation access attempt by user_id=%s", user_id)
        raise ForbiddenError(
            "You do not have permission to moderate success stories.",
            error_code="admin_forbidden",
        )
    return email


@testimonials_bp.get("")
def get_public_testimonials():
    """Return ONLY approved, explicitly consented testimonials (never pending/rejected)."""
    raw_limit = request.args.get("limit", "18")
    try:
        limit = max(1, min(int(raw_limit), 50))
    except ValueError:
        limit = 18

    items = list_approved_testimonials(limit=limit)
    return success_response(
        data={
            "items": items,
            "total": len(items),
            "experience_types": EXPERIENCE_TYPES,
            "feature_options": FEATURE_OPTIONS,
        },
        message="Success stories loaded.",
    )


@testimonials_bp.post("")
def create_testimonial():
    """Accept a user-submitted success story for pending administrative review."""
    photo_filename = ""
    photo_bytes: bytes | None = None

    if request.content_type and "multipart/form-data" in request.content_type.lower():
        payload = {
            "display_name": request.form.get("display_name", ""),
            "role_or_category": request.form.get("role_or_category", ""),
            "experience_type": request.form.get("experience_type", ""),
            "feature_used": request.form.get("feature_used", ""),
            "career_outcome": request.form.get("career_outcome", ""),
            "testimonial_text": request.form.get("testimonial_text", ""),
            "rating": request.form.get("rating", ""),
            "consent_testimonial": request.form.get("consent_testimonial", ""),
            "consent_display_name": request.form.get("consent_display_name", ""),
            "consent_photo": request.form.get("consent_photo", ""),
            "website_url": request.form.get("website_url", ""),
            "form_rendered_at": request.form.get("form_rendered_at", ""),
        }
        photo_file = request.files.get("photo")
        if photo_file and (photo_file.filename or "").strip():
            photo_filename = photo_file.filename or ""
            photo_bytes = photo_file.read()
    else:
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be valid JSON or multipart form data.")

    cfg: Config = current_app.config["APP_CONFIG"]
    result = submit_testimonial(
        cfg,
        payload,
        photo_filename=photo_filename,
        photo_bytes=photo_bytes,
        user_id=_try_optional_authenticated_user_id(),
        client_ip=_extract_client_ip(),
    )
    return success_response(
        data=result,
        message="Thank you for sharing your story. It has been submitted for administrative review before publication.",
        status_code=201,
    )


@testimonials_bp.get("/<testimonial_id>/photo")
def get_public_testimonial_photo(testimonial_id: str):
    """Serve an approved testimonial photo strictly when published and consented."""
    image_bytes, mime_type = fetch_approved_testimonial_photo(testimonial_id)
    resp = Response(image_bytes, status=200, mimetype=mime_type)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "public, max-age=3600"
    return resp


@testimonials_bp.get("/admin")
def admin_list_testimonials():
    """List pending, approved, and rejected testimonials strictly for administrators."""
    cfg: Config = current_app.config["APP_CONFIG"]
    _require_admin_moderator(cfg)

    status_filter = request.args.get("status")
    items = list_testimonials_for_admin(status_filter=status_filter)
    return success_response(
        data={"items": items, "total": len(items)},
        message="Testimonials loaded for moderation.",
    )


@testimonials_bp.post("/<testimonial_id>/moderate")
def admin_moderate_testimonial(testimonial_id: str):
    """Approve, reject, or reset a testimonial moderation status strictly for administrators."""
    cfg: Config = current_app.config["APP_CONFIG"]
    moderator = _require_admin_moderator(cfg)

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ValidationError("Request body must be valid JSON.")

    updated = moderate_testimonial(
        testimonial_id,
        moderation_status=payload.get("moderation_status", ""),
        moderator_label=moderator,
        moderation_notes=payload.get("moderation_notes"),
    )
    return success_response(
        data={"item": updated},
        message=f"Testimonial status updated to '{updated.get('moderation_status')}'.",
    )
