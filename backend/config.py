"""Centralised configuration for the CareerCraft AI Flask backend."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from typing import List


def _parse_origins(raw: str) -> List[str]:
    if not raw:
        return []
    origins = [item.strip() for item in raw.split(",") if item.strip()]
    # Never allow wildcard CORS in authenticated API configurations
    return [origin for origin in origins if origin != "*"]


def _parse_int(value: str | None, default: int, minimum: int = 1) -> int:
    if not value or not value.strip():
        return default
    try:
        parsed = int(value.strip())
        return max(parsed, minimum)
    except ValueError:
        return default


def _clean_env_value(value: str | None) -> str:
    cleaned = (value or "").strip()
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ('"', "'"):
        cleaned = cleaned[1:-1].strip()
    if cleaned.startswith(("your_", "replace_", "backend_only_secret")):
        return ""
    return cleaned


def _clean_api_key_value(value: str | None) -> str:
    cleaned = _clean_env_value(value)
    if cleaned.lower().startswith("bearer "):
        cleaned = cleaned[7:].strip()
    return cleaned


@dataclass(frozen=True)
class Config:
    """Application configuration loaded from environment variables."""

    FLASK_ENV: str = field(default_factory=lambda: os.getenv("FLASK_ENV", "production"))
    SECRET_KEY: str = field(
        default_factory=lambda: os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32)
    )
    SUPABASE_URL: str = field(default_factory=lambda: os.getenv("SUPABASE_URL", "").strip())
    SUPABASE_PUBLISHABLE_KEY: str = field(
        default_factory=lambda: os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
    )
    SUPABASE_SECRET_KEY: str = field(
        default_factory=lambda: os.getenv("SUPABASE_SECRET_KEY", "").strip()
    )
    SUPABASE_JWKS_URL: str = field(
        default_factory=lambda: os.getenv("SUPABASE_JWKS_URL", "").strip()
    )
    GEMINI_API_KEY: str = field(default_factory=lambda: os.getenv("GEMINI_API_KEY", "").strip())
    GEMINI_MODEL: str = field(
        default_factory=lambda: os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip()
        or "gemini-3.8-flash"
    )
    FRONTEND_URL: str = field(
        default_factory=lambda: os.getenv("FRONTEND_URL", "http://localhost:3000").strip()
    )
    ALLOWED_ORIGINS: List[str] = field(
        default_factory=lambda: _parse_origins(
            os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
        )
    )
    MAX_UPLOAD_SIZE_MB: int = field(
        default_factory=lambda: _parse_int(os.getenv("MAX_UPLOAD_SIZE_MB"), default=10, minimum=1)
    )
    AI_DAILY_REQUEST_LIMIT: int = field(
        default_factory=lambda: _parse_int(
            os.getenv("AI_DAILY_REQUEST_LIMIT"), default=30, minimum=1
        )
    )
    AI_REQUEST_TIMEOUT: int = field(
        default_factory=lambda: _parse_int(os.getenv("AI_REQUEST_TIMEOUT"), default=45, minimum=5)
    )
    CONTACT_RECIPIENT_EMAIL: str = field(
        default_factory=lambda: _clean_env_value(os.getenv("CONTACT_RECIPIENT_EMAIL"))
    )
    CONTACT_FROM_EMAIL: str = field(
        default_factory=lambda: _clean_env_value(os.getenv("CONTACT_FROM_EMAIL"))
    )
    RESEND_API_KEY: str = field(
        default_factory=lambda: _clean_api_key_value(os.getenv("RESEND_API_KEY"))
    )
    CONTACT_RATE_LIMIT_MAX: int = field(
        default_factory=lambda: _parse_int(
            os.getenv("CONTACT_RATE_LIMIT_MAX"), default=5, minimum=1
        )
    )
    CONTACT_RATE_LIMIT_WINDOW_SEC: int = field(
        default_factory=lambda: _parse_int(
            os.getenv("CONTACT_RATE_LIMIT_WINDOW_SEC"), default=900, minimum=10
        )
    )
    ADMIN_USER_EMAILS: str = field(
        default_factory=lambda: _clean_env_value(os.getenv("ADMIN_USER_EMAILS"))
    )
    TESTIMONIALS_ADMIN_TOKEN: str = field(
        default_factory=lambda: _clean_env_value(os.getenv("TESTIMONIALS_ADMIN_TOKEN"))
    )
    TESTIMONIAL_RATE_LIMIT_MAX: int = field(
        default_factory=lambda: _parse_int(
            os.getenv("TESTIMONIAL_RATE_LIMIT_MAX"), default=5, minimum=1
        )
    )
    TESTIMONIAL_RATE_LIMIT_WINDOW_SEC: int = field(
        default_factory=lambda: _parse_int(
            os.getenv("TESTIMONIAL_RATE_LIMIT_WINDOW_SEC"), default=900, minimum=10
        )
    )
    TESTING: bool = False

    @property
    def admin_email_set(self) -> set[str]:
        if not self.ADMIN_USER_EMAILS:
            return set()
        return {
            item.strip().lower()
            for item in self.ADMIN_USER_EMAILS.split(",")
            if item.strip()
        }

    @property
    def max_content_length_bytes(self) -> int:
        return self.MAX_UPLOAD_SIZE_MB * 1024 * 1024

    @property
    def is_production(self) -> bool:
        return self.FLASK_ENV.lower() == "production"

    @property
    def resolved_jwks_url(self) -> str:
        if self.SUPABASE_JWKS_URL and not self.SUPABASE_JWKS_URL.startswith("your_"):
            return self.SUPABASE_JWKS_URL
        if self.SUPABASE_URL and not self.SUPABASE_URL.startswith("your_"):
            return f"{self.SUPABASE_URL.rstrip('/')}/auth/v1/.well-known/jwks.json"
        return ""

    @property
    def supabase_public_configured(self) -> bool:
        return bool(
            self.SUPABASE_URL
            and not self.SUPABASE_URL.startswith("your_")
            and self.SUPABASE_PUBLISHABLE_KEY
            and not self.SUPABASE_PUBLISHABLE_KEY.startswith("your_")
        )

    @property
    def supabase_configured(self) -> bool:
        return bool(
            self.supabase_public_configured
            and self.SUPABASE_SECRET_KEY
            and self.SUPABASE_SECRET_KEY != "backend_only_secret"
            and self.resolved_jwks_url
        )

    @property
    def gemini_configured(self) -> bool:
        return bool(
            self.GEMINI_API_KEY
            and self.GEMINI_API_KEY != "backend_only_secret"
            and self.GEMINI_MODEL
            and not self.GEMINI_MODEL.startswith("your_")
        )

    @property
    def resend_configured(self) -> bool:
        return bool(
            self.CONTACT_RECIPIENT_EMAIL
            and self.RESEND_API_KEY
            and self.CONTACT_FROM_EMAIL
        )

    @property
    def contact_email_configured(self) -> bool:
        return self.resend_configured

    @property
    def contact_config_summary(self) -> dict[str, object]:
        return {
            "RESEND_API_KEY_present": bool(self.RESEND_API_KEY),
            "CONTACT_FROM_EMAIL_present": bool(self.CONTACT_FROM_EMAIL),
            "CONTACT_RECIPIENT_EMAIL_present": bool(self.CONTACT_RECIPIENT_EMAIL),
            "selected_provider": "resend",
            "configured": self.resend_configured,
        }
