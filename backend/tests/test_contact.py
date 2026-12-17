"""Unit and API tests for Resend-only contact delivery, validation, anti-spam defense, and rate limiting."""

from __future__ import annotations

import io
import json
import os
import sys
import time
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import MagicMock, patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO_ROOT = Path(BACKEND_DIR).parent
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from config import Config
from services.contact_service import (
    CONTACT_CATEGORIES,
    RESEND_EMAILS_URL,
    reset_contact_rate_limiter,
    submit_contact_message,
    validate_contact_submission,
)
from utils.errors import RateLimitError, ServiceUnavailableError, ValidationError

try:
    from app import create_app

    HAS_FLASK = True
except ImportError:
    create_app = None
    HAS_FLASK = False


def _valid_payload(**overrides):
    base = {
        "full_name": "Ada Lovelace",
        "email": "ada@example.com",
        "category": "technical_support",
        "subject": "Unable to reprocess my uploaded PDF CV",
        "message": "Hello team, I uploaded a two-page PDF CV and noticed one section needs clarification.",
        "website_url": "",
        "form_rendered_at": int((time.time() - 8) * 1000),
    }
    base.update(overrides)
    return base


class TestContactServiceUnit(unittest.TestCase):
    def setUp(self) -> None:
        reset_contact_rate_limiter()

    def tearDown(self) -> None:
        reset_contact_rate_limiter()

    def test_startup_succeeds_without_optional_contact_or_smtp_env_vars(self) -> None:
        clean_env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("SMTP_", "CONTACT_", "RESEND_"))
        }
        with patch.dict(os.environ, clean_env, clear=True):
            cfg = Config(TESTING=True)
            self.assertFalse(cfg.resend_configured)
            self.assertFalse(cfg.contact_email_configured)
            self.assertEqual(cfg.CONTACT_RATE_LIMIT_MAX, 5)
            self.assertEqual(cfg.CONTACT_RATE_LIMIT_WINDOW_SEC, 900)

            with self.assertRaises(ServiceUnavailableError) as ctx:
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.10")
            self.assertEqual(ctx.exception.status_code, 503)
            self.assertEqual(ctx.exception.error_code, "contact_service_not_configured")

    def test_validates_required_fields_categories_and_header_injection(self) -> None:
        with self.assertRaises(ValidationError) as ctx:
            validate_contact_submission(
                {
                    "full_name": "A\r\nBcc: evil@attacker.test",
                    "email": "not-an-email",
                    "category": "unknown_category",
                    "subject": "Hi\nBcc: attacker@test",
                    "message": "Too short",
                    "website_url": "",
                    "form_rendered_at": int((time.time() - 5) * 1000),
                }
            )
        fields = ctx.exception.details["fields"]
        self.assertIn("full_name", fields)
        self.assertIn("email", fields)
        self.assertIn("category", fields)
        self.assertIn("subject", fields)
        self.assertIn("message", fields)

    def test_rejects_honeypot_and_instant_bot_submissions(self) -> None:
        with self.assertRaises(ValidationError) as hp_ctx:
            validate_contact_submission(_valid_payload(website_url="https://spam-links.example"))
        self.assertTrue(hp_ctx.exception.details.get("spam_blocked"))

        with self.assertRaises(ValidationError):
            validate_contact_submission(_valid_payload(form_rendered_at=int((time.time() - 0.2) * 1000)))

    def test_resend_operates_without_smtp_and_defaults_to_5_per_15_minutes(self) -> None:
        env_without_smtp_or_limits = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("SMTP_", "CONTACT_RATE_LIMIT_"))
        }
        env_without_smtp_or_limits.update(
            {
                "RESEND_API_KEY": "re_test_key_only",
                "CONTACT_FROM_EMAIL": "CareerCraft <noreply@example.com>",
                "CONTACT_RECIPIENT_EMAIL": "inbox@example.com",
            }
        )

        with patch.dict(os.environ, env_without_smtp_or_limits, clear=True):
            cfg = Config(TESTING=True)
            self.assertTrue(cfg.resend_configured)
            self.assertTrue(cfg.contact_email_configured)
            self.assertEqual(cfg.CONTACT_RATE_LIMIT_MAX, 5)
            self.assertEqual(cfg.CONTACT_RATE_LIMIT_WINDOW_SEC, 900)

            fake_resp = MagicMock()
            fake_resp.status = 200
            fake_resp.read.return_value = json.dumps({"id": "email_ok_1"}).encode("utf-8")
            fake_cm = MagicMock()
            fake_cm.__enter__.return_value = fake_resp

            with patch("services.contact_service.urllib.request.urlopen", return_value=fake_cm) as urlopen_mock:
                # Default rate limit allows exactly 5 submissions in 15 minutes
                for i in range(5):
                    result = submit_contact_message(
                        cfg,
                        _valid_payload(subject=f"Enquiry #{i + 1}"),
                        client_ip="203.0.113.42",
                    )
                    self.assertEqual(result["status"], "sent")
                    self.assertEqual(result["provider"], "resend")
                    self.assertEqual(result["delivery_ref"], "email_ok_1")

                self.assertEqual(urlopen_mock.call_count, 5)

                # 6th submission within window is blocked with 429
                with self.assertRaises(RateLimitError) as rl_ctx:
                    submit_contact_message(
                        cfg,
                        _valid_payload(subject="Enquiry #6"),
                        client_ip="203.0.113.42",
                    )
                self.assertEqual(rl_ctx.exception.status_code, 429)
                self.assertEqual(rl_ctx.exception.error_code, "contact_rate_limit_exceeded")
                self.assertTrue(rl_ctx.exception.details.get("retry_after_seconds", 0) > 0)
                # Ensure rejected 6th attempt never calls Resend
                self.assertEqual(urlopen_mock.call_count, 5)

    def test_resend_delivery_across_all_categories(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            RESEND_API_KEY="re_test_key_value",
            CONTACT_RATE_LIMIT_MAX=20,
        )

        fake_resp = MagicMock()
        fake_resp.status = 201
        fake_resp.read.return_value = json.dumps({"id": "email_123"}).encode("utf-8")
        fake_cm = MagicMock()
        fake_cm.__enter__.return_value = fake_resp

        with patch("services.contact_service.urllib.request.urlopen", return_value=fake_cm) as urlopen_mock:
            for idx, category_key in enumerate(CONTACT_CATEGORIES.keys()):
                result = submit_contact_message(
                    cfg,
                    _valid_payload(category=category_key, subject=f"Subject #{idx + 1}"),
                    client_ip=f"198.51.100.{idx + 10}",
                )
                self.assertEqual(result["status"], "sent")
                self.assertEqual(result["category"], category_key)
                self.assertEqual(result["provider"], "resend")
                self.assertEqual(result["delivery_ref"], "email_123")

            self.assertEqual(urlopen_mock.call_count, len(CONTACT_CATEGORIES))
            first_req = urlopen_mock.call_args_list[0][0][0]
            self.assertEqual(first_req.full_url, RESEND_EMAILS_URL)
            self.assertEqual(first_req.get_header("Authorization"), "Bearer re_test_key_value")
            sent_payload = json.loads(first_req.data.decode("utf-8"))
            self.assertEqual(sent_payload["from"], "noreply@example.com")
            self.assertEqual(sent_payload["to"], ["inbox@example.com"])
            self.assertEqual(sent_payload["reply_to"], "ada@example.com")

    def test_resend_rejection_timeout_or_missing_id_never_reports_success(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            RESEND_API_KEY="re_test_key_value",
            CONTACT_RATE_LIMIT_MAX=10,
        )

        # 1. Provider returns HTTP 403 / 422 / 500
        http_err = urllib.error.HTTPError(
            RESEND_EMAILS_URL,
            403,
            "Forbidden",
            hdrs=None,
            fp=io.BytesIO(b'{"message":"Invalid API key"}'),
        )
        with patch("services.contact_service.urllib.request.urlopen", side_effect=http_err):
            with self.assertRaises(ServiceUnavailableError) as err_ctx:
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.60")
            self.assertEqual(err_ctx.exception.error_code, "contact_delivery_failed")

        # 2. Provider connection failure
        with patch("services.contact_service.urllib.request.urlopen", side_effect=urllib.error.URLError("DNS error")):
            with self.assertRaises(ServiceUnavailableError) as net_ctx:
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.61")
            self.assertEqual(net_ctx.exception.error_code, "contact_delivery_failed")

        # 3. Provider returns 200 without an acceptance ID
        empty_resp = MagicMock()
        empty_resp.status = 200
        empty_resp.read.return_value = json.dumps({}).encode("utf-8")
        empty_cm = MagicMock()
        empty_cm.__enter__.return_value = empty_resp
        with patch("services.contact_service.urllib.request.urlopen", return_value=empty_cm):
            with self.assertRaises(ServiceUnavailableError) as id_ctx:
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.62")
            self.assertEqual(id_ctx.exception.error_code, "contact_delivery_failed")

    def test_frontend_never_exposes_resend_or_contact_secrets(self) -> None:
        sensitive_tokens = (
            "RESEND_API_KEY",
            "CONTACT_FROM_EMAIL",
            "CONTACT_RECIPIENT_EMAIL",
            "SMTP_PASSWORD",
        )
        frontend_dir = REPO_ROOT / "frontend"
        for asset in frontend_dir.rglob("*"):
            if not asset.is_file() or asset.suffix not in {".html", ".js", ".ts", ".css"}:
                continue
            src = asset.read_text(encoding="utf-8")
            for token in sensitive_tokens:
                self.assertNotIn(token, src, f"Frontend asset {asset} must never reference {token}")

        vite_cfg = (REPO_ROOT / "vite.config.ts").read_text(encoding="utf-8")
        for token in sensitive_tokens:
            self.assertNotIn(token, vite_cfg, f"vite.config.ts must never forward {token} to frontend")


@unittest.skipUnless(HAS_FLASK, "Full Flask stack not installed in current Python runtime")
class TestContactFlaskRoute(unittest.TestCase):
    def setUp(self) -> None:
        reset_contact_rate_limiter()

    def tearDown(self) -> None:
        reset_contact_rate_limiter()

    def test_route_returns_201_on_resend_acceptance_and_429_on_rate_limit(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            RESEND_API_KEY="re_test_key_value",
            CONTACT_RATE_LIMIT_MAX=1,
            CONTACT_RATE_LIMIT_WINDOW_SEC=600,
        )
        app = create_app(cfg)
        client = app.test_client()

        fake_resp = MagicMock()
        fake_resp.status = 200
        fake_resp.read.return_value = json.dumps({"id": "email_999"}).encode("utf-8")
        fake_cm = MagicMock()
        fake_cm.__enter__.return_value = fake_resp

        with patch("services.contact_service.urllib.request.urlopen", return_value=fake_cm):
            r1 = client.post("/api/contact", json=_valid_payload(), headers={"X-Forwarded-For": "198.51.100.77"})
            self.assertEqual(r1.status_code, 201)
            self.assertTrue(r1.get_json()["success"])

            r2 = client.post("/api/contact", json=_valid_payload(), headers={"X-Forwarded-For": "198.51.100.77"})
            self.assertEqual(r2.status_code, 429)
            self.assertTrue(int(r2.headers.get("Retry-After", "0")) > 0)


if __name__ == "__main__":
    unittest.main()
