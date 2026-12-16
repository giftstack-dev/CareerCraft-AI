"""Public contact form submission route."""

from __future__ import annotations

from flask import Blueprint, current_app, request

from config import Config
from services.contact_service import CONTACT_CATEGORIES, submit_contact_message
from utils.errors import ValidationError, success_response

contact_bp = Blueprint("contact", __name__, url_prefix="/api")


def _extract_client_ip() -> str:
    forwarded = request.headers.get("X-Forwarded-For", "").strip()
    if forwarded:
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    return (request.remote_addr or "unknown").strip()


@contact_bp.route("/contact", methods=["POST"])
def submit_contact():
    """Validate and deliver a public contact enquiry."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ValidationError("Request body must be valid JSON.")

    cfg: Config = current_app.config["APP_CONFIG"]
    result = submit_contact_message(
        cfg,
        payload,
        client_ip=_extract_client_ip(),
    )
    return success_response(
        data={
            "category": result["category"],
            "category_label": result["category_label"],
            "categories": list(CONTACT_CATEGORIES.keys()),
        },
        message="Your message has been sent successfully. Thank you for contacting CareerCraft AI.",
        status_code=201,
    )
