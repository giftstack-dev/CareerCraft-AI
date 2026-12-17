"""Contact form validation, anti-spam verification, rate limiting, and Resend email delivery."""

from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from typing import Any, Deque

from config import Config
from utils.errors import RateLimitError, ServiceUnavailableError, ValidationError

logger = logging.getLogger(__name__)

CONTACT_CATEGORIES: dict[str, str] = {
    "general_enquiries": "General Enquiries",
    "technical_support": "Technical Support",
    "bug_reports": "Bug Reports",
    "feature_suggestions": "Feature Suggestions",
    "account_assistance": "Account Assistance",
    "partnerships": "Partnerships",
}

EMAIL_RE = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$"
)
CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
HEADER_NEWLINE_RE = re.compile(r"[\r\n]")
MIN_FORM_DWELL_SECONDS = 1.5
RESEND_EMAILS_URL = "https://api.resend.com/emails"


class ContactRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter keyed by client IP and sender email."""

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
                            f"Too many contact requests. Please wait about {wait_minutes} minute(s) "
                            "before submitting another message."
                        ),
                        error_code="contact_rate_limit_exceeded",
                        details={"retry_after_seconds": retry_after},
                    )

            for key in keys:
                self._buckets[key].append(current)

    def clear(self) -> None:
        with self._lock:
            self._buckets.clear()


_contact_rate_limiter = ContactRateLimiter()


def reset_contact_rate_limiter() -> None:
    """Clear tracked rate-limit buckets (used in automated tests)."""
    _contact_rate_limiter.clear()


def _normalize_single_line(value: Any) -> str:
    text = str(value or "").strip()
    return re.sub(r"[ \t]+", " ", text)


def validate_contact_submission(payload: dict[str, Any], *, now_epoch: float | None = None) -> dict[str, str]:
    """Validate and sanitize contact form fields plus anti-spam traps."""
    if not isinstance(payload, dict):
        raise ValidationError("Invalid request payload.")

    # 1. Honeypot trap check
    honeypot_value = str(payload.get("website_url") or "").strip()
    if honeypot_value:
        raise ValidationError(
            "Unable to process this submission. Please clear hidden anti-spam fields and try again.",
            details={"spam_blocked": True},
        )

    # 2. Minimum form dwell time anti-bot check (when client provides render timestamp)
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
                "Please wait a moment and review your message before submitting.",
                details={"form": "Submission occurred too quickly; please try again."},
            )

    errors: dict[str, str] = {}

    raw_full_name = str(payload.get("full_name") or "")
    if HEADER_NEWLINE_RE.search(raw_full_name) or CONTROL_CHAR_RE.search(raw_full_name):
        errors["full_name"] = "Full name contains unsupported control characters."
        full_name = ""
    else:
        full_name = _normalize_single_line(raw_full_name)
        if len(full_name) < 2 or len(full_name) > 100:
            errors["full_name"] = "Enter your full name (2 to 100 characters)."

    raw_email = str(payload.get("email") or "")
    if HEADER_NEWLINE_RE.search(raw_email) or CONTROL_CHAR_RE.search(raw_email):
        errors["email"] = "Enter a valid email address."
        email = ""
    else:
        email = raw_email.strip().lower()
        if not email or len(email) > 254 or not EMAIL_RE.match(email):
            errors["email"] = "Enter a valid email address."

    category = str(payload.get("category") or "").strip().lower()
    if category not in CONTACT_CATEGORIES:
        errors["category"] = "Select a valid enquiry category."

    raw_subject = str(payload.get("subject") or "")
    if HEADER_NEWLINE_RE.search(raw_subject) or CONTROL_CHAR_RE.search(raw_subject):
        errors["subject"] = "Subject must be a single line without control characters."
        subject = ""
    else:
        subject = _normalize_single_line(raw_subject)
        if len(subject) < 3 or len(subject) > 140:
            errors["subject"] = "Enter a subject between 3 and 140 characters."

    raw_message = str(payload.get("message") or "")
    normalized_message = raw_message.replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(normalized_message) < 15 or len(normalized_message) > 3000:
        errors["message"] = "Enter a message between 15 and 3000 characters."

    if errors:
        raise ValidationError(
            "Please correct the highlighted fields and try again.",
            details={"fields": errors},
        )

    return {
        "full_name": full_name,
        "email": email,
        "category": category,
        "category_label": CONTACT_CATEGORIES[category],
        "subject": subject,
        "message": normalized_message,
    }


def _build_email_body(cleaned: dict[str, str], client_ip: str) -> str:
    return (
        "New CareerCraft AI Contact Form Submission\n"
        "==========================================\n\n"
        f"Category:  {cleaned['category_label']} ({cleaned['category']})\n"
        f"From Name: {cleaned['full_name']}\n"
        f"Reply-To:  {cleaned['email']}\n"
        f"Subject:   {cleaned['subject']}\n"
        f"Client IP: {client_ip or 'unknown'}\n\n"
        "Message:\n"
        "--------\n"
        f"{cleaned['message']}\n"
    )


def _bool_flag(value: bool) -> str:
    return "true" if value else "false"


def _log_contact_diagnostic(
    cfg: Config,
    *,
    level: int,
    resend_attempted: bool,
    upstream_http_status: int | None,
    error_category: str,
) -> None:
    """Log safe contact delivery diagnostics without secrets, emails, or message content."""
    logger.log(
        level,
        "Contact delivery diagnostic | RESEND_API_KEY present: %s | CONTACT_FROM_EMAIL present: %s | "
        "CONTACT_RECIPIENT_EMAIL present: %s | selected_provider=resend | "
        "resend_request_attempted=%s | upstream_http_status=%s | error_category=%s",
        _bool_flag(bool(cfg.RESEND_API_KEY)),
        _bool_flag(bool(cfg.CONTACT_FROM_EMAIL)),
        _bool_flag(bool(cfg.CONTACT_RECIPIENT_EMAIL)),
        _bool_flag(resend_attempted),
        upstream_http_status if upstream_http_status is not None else "none",
        error_category,
    )


def _classify_resend_http_error(
    status_code: int,
    raw_body: str,
    headers: Any = None,
) -> tuple[str, str, str, int]:
    """Classify Resend HTTP errors into sanitized category, error_code, safe message, and status."""
    name = ""
    message = ""
    if raw_body:
        try:
            parsed = json.loads(raw_body)
            if isinstance(parsed, dict):
                name = str(parsed.get("name") or "").strip().lower()
                message = str(parsed.get("message") or "").strip().lower()
        except json.JSONDecodeError:
            message = raw_body.strip().lower()

    if status_code == 429 or name in (
        "rate_limit_exceeded",
        "daily_quota_exceeded",
        "monthly_quota_exceeded",
    ):
        retry_after = 60
        if headers is not None and hasattr(headers, "get"):
            raw_retry = str(headers.get("Retry-After") or "").strip()
            if raw_retry.isdigit():
                retry_after = max(1, int(raw_retry))
        return (
            "provider_rate_limit",
            "contact_provider_rate_limit",
            "The email delivery service is temporarily rate limited. Please wait a few minutes and try again.",
            retry_after,
        )

    if (
        status_code == 401
        or name in ("missing_api_key", "invalid_api_key", "restricted_api_key")
        or "api key" in message
        or "invalid_api_key" in message
        or "unauthorized" in message
    ):
        return (
            "invalid_credentials",
            "contact_invalid_credentials",
            "Email provider authentication failed on the backend server. Please verify the Resend API key.",
            0,
        )

    if (
        status_code in (403, 422)
        or name in ("validation_error", "invalid_from_address")
        or any(
            token in message
            for token in (
                "testing emails",
                "not verified",
                "verify a domain",
                "sender",
                "from address",
                "onboarding@resend.dev",
            )
        )
    ):
        return (
            "sender_restriction",
            "contact_sender_restricted",
            (
                "Email delivery was blocked by an email provider sender or recipient restriction "
                "(such as an unverified domain or Resend testing-sender recipient rule)."
            ),
            0,
        )

    if status_code == 400:
        if any(token in message for token in ("from", "to", "domain", "recipient", "sender")):
            return (
                "sender_restriction",
                "contact_sender_restricted",
                (
                    "Email delivery was blocked by an email provider sender or recipient restriction "
                    "(such as an unverified domain or invalid sender format)."
                ),
                0,
            )
        return (
            "upstream_client_error",
            "contact_delivery_failed",
            "Unable to deliver your message through the email provider right now. Please try again shortly.",
            0,
        )

    return (
        "upstream_service_failure",
        "contact_delivery_failed",
        "The email delivery provider is temporarily unavailable. Please try again shortly.",
        0,
    )


def _send_via_resend(cfg: Config, cleaned: dict[str, str], body_text: str) -> str:
    """Deliver contact email through the Resend HTTPS API and require an accepted delivery ID."""
    payload = json.dumps(
        {
            "from": cfg.CONTACT_FROM_EMAIL,
            "to": [cfg.CONTACT_RECIPIENT_EMAIL],
            "reply_to": cleaned["email"],
            "subject": f"[CareerCraft AI — {cleaned['category_label']}] {cleaned['subject']}",
            "text": body_text,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        RESEND_EMAILS_URL,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {cfg.RESEND_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "CareerCraft-AI-Contact/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if resp.status < 200 or resp.status >= 300:
                _log_contact_diagnostic(
                    cfg,
                    level=logging.WARNING,
                    resend_attempted=True,
                    upstream_http_status=resp.status,
                    error_category="upstream_service_failure",
                )
                raise ServiceUnavailableError(
                    "Unable to deliver your message right now. Please try again later.",
                    error_code="contact_delivery_failed",
                )
            parsed = json.loads(raw) if raw else None
            delivery_id = (
                str(parsed.get("id") or "").strip() if isinstance(parsed, dict) else ""
            )
            if not delivery_id:
                _log_contact_diagnostic(
                    cfg,
                    level=logging.WARNING,
                    resend_attempted=True,
                    upstream_http_status=resp.status,
                    error_category="upstream_invalid_response",
                )
                raise ServiceUnavailableError(
                    "Email provider did not confirm message acceptance. Please try again shortly.",
                    error_code="contact_delivery_failed",
                )
            _log_contact_diagnostic(
                cfg,
                level=logging.INFO,
                resend_attempted=True,
                upstream_http_status=resp.status,
                error_category="none",
            )
            return delivery_id
    except urllib.error.HTTPError as exc:
        raw_err = ""
        try:
            raw_err = exc.read().decode("utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            raw_err = ""

        error_category, app_error_code, user_message, retry_after = _classify_resend_http_error(
            exc.code,
            raw_err,
            getattr(exc, "headers", None),
        )
        _log_contact_diagnostic(
            cfg,
            level=logging.WARNING,
            resend_attempted=True,
            upstream_http_status=exc.code,
            error_category=error_category,
        )
        if error_category == "provider_rate_limit":
            raise RateLimitError(
                message=user_message,
                error_code=app_error_code,
                details={"retry_after_seconds": retry_after},
            ) from exc
        raise ServiceUnavailableError(
            user_message,
            error_code=app_error_code,
        ) from exc
    except json.JSONDecodeError as exc:
        _log_contact_diagnostic(
            cfg,
            level=logging.WARNING,
            resend_attempted=True,
            upstream_http_status=None,
            error_category="upstream_invalid_response",
        )
        raise ServiceUnavailableError(
            "Unable to deliver your message through the email provider right now. Please try again shortly.",
            error_code="contact_delivery_failed",
        ) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        _log_contact_diagnostic(
            cfg,
            level=logging.WARNING,
            resend_attempted=True,
            upstream_http_status=None,
            error_category="upstream_network_error",
        )
        raise ServiceUnavailableError(
            "Unable to reach the email delivery provider right now. Please try again shortly.",
            error_code="contact_delivery_failed",
        ) from exc


def submit_contact_message(
    cfg: Config,
    payload: dict[str, Any],
    *,
    client_ip: str = "unknown",
) -> dict[str, str]:
    """Validate, rate-limit, and deliver a contact submission exclusively via Resend."""
    cleaned = validate_contact_submission(payload)

    ip_key = f"ip:{(client_ip or 'unknown').strip()}"
    email_key = f"email:{cleaned['email']}"
    try:
        _contact_rate_limiter.check_and_record(
            [ip_key, email_key],
            max_requests=cfg.CONTACT_RATE_LIMIT_MAX,
            window_seconds=cfg.CONTACT_RATE_LIMIT_WINDOW_SEC,
        )
    except RateLimitError:
        _log_contact_diagnostic(
            cfg,
            level=logging.WARNING,
            resend_attempted=False,
            upstream_http_status=None,
            error_category="rate_limited_local",
        )
        raise

    if not cfg.resend_configured:
        _log_contact_diagnostic(
            cfg,
            level=logging.ERROR,
            resend_attempted=False,
            upstream_http_status=None,
            error_category="missing_configuration",
        )
        raise ServiceUnavailableError(
            "Contact form email delivery is currently unavailable on the backend server. Please verify the Resend configuration.",
            error_code="contact_service_not_configured",
        )

    body_text = _build_email_body(cleaned, client_ip)
    delivery_ref = _send_via_resend(cfg, cleaned, body_text)

    return {
        "status": "sent",
        "category": cleaned["category"],
        "category_label": cleaned["category_label"],
        "provider": "resend",
        "delivery_ref": delivery_ref,
    }
