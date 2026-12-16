"""Unit and API tests for contact validation, anti-spam defense, rate limiting, and email delivery."""

from __future__ import annotations

import json
import os
import smtplib
import sys
import time
import unittest
from unittest.mock import MagicMock, patch

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from config import Config
from services.contact_service import (
    CONTACT_CATEGORIES,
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

    def test_unconfigured_email_service_raises_service_unavailable_honestly(self) -> None:
        cfg = Config(TESTING=True)
        self.assertFalse(cfg.contact_email_configured)
        with self.assertRaises(ServiceUnavailableError) as ctx:
            submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.10")
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertEqual(ctx.exception.error_code, "contact_service_not_configured")
        self.assertIn("CONTACT_RECIPIENT_EMAIL", ctx.exception.message)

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

    def test_rate_limits_excessive_submissions_with_retry_after(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RATE_LIMIT_MAX=2,
            CONTACT_RATE_LIMIT_WINDOW_SEC=600,
        )

        # First 2 reach config check (503), third triggers 429 rate limit
        for _ in range(2):
            with self.assertRaises(ServiceUnavailableError):
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.42")

        with self.assertRaises(RateLimitError) as rl_ctx:
            submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.42")
        self.assertEqual(rl_ctx.exception.status_code, 429)
        self.assertEqual(rl_ctx.exception.error_code, "contact_rate_limit_exceeded")
        self.assertTrue(rl_ctx.exception.details.get("retry_after_seconds", 0) > 0)

    def test_smtp_delivery_success_across_all_categories(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            SMTP_HOST="smtp.example.com",
            SMTP_PORT=587,
            SMTP_USERNAME="smtp-user",
            SMTP_PASSWORD="smtp-password",
            CONTACT_RATE_LIMIT_MAX=20,
        )
        self.assertTrue(cfg.smtp_configured)
        self.assertTrue(cfg.contact_email_configured)

        mock_smtp_instance = MagicMock()
        mock_smtp_ctx = MagicMock()
        mock_smtp_ctx.__enter__.return_value = mock_smtp_instance

        with patch("services.contact_service.smtplib.SMTP", return_value=mock_smtp_ctx) as smtp_cls:
            for idx, category_key in enumerate(CONTACT_CATEGORIES.keys()):
                result = submit_contact_message(
                    cfg,
                    _valid_payload(category=category_key, subject=f"Subject #{idx + 1}"),
                    client_ip=f"198.51.100.{idx + 10}",
                )
                self.assertEqual(result["status"], "sent")
                self.assertEqual(result["category"], category_key)
                self.assertEqual(result["provider"], "smtp")

            self.assertEqual(smtp_cls.call_count, len(CONTACT_CATEGORIES))
            self.assertEqual(mock_smtp_instance.starttls.call_count, len(CONTACT_CATEGORIES))
            self.assertEqual(mock_smtp_instance.login.call_count, len(CONTACT_CATEGORIES))
            self.assertEqual(mock_smtp_instance.send_message.call_count, len(CONTACT_CATEGORIES))

            sent_msg = mock_smtp_instance.send_message.call_args_list[0][0][0]
            self.assertEqual(sent_msg["From"], "noreply@example.com")
            self.assertEqual(sent_msg["To"], "inbox@example.com")
            self.assertEqual(sent_msg["Reply-To"], "ada@example.com")

    def test_smtp_failure_raises_service_unavailable(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            SMTP_HOST="smtp.example.com",
            SMTP_PORT=587,
        )

        with patch("services.contact_service.smtplib.SMTP", side_effect=smtplib.SMTPConnectError(421, "Busy")):
            with self.assertRaises(ServiceUnavailableError) as ctx:
                submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.50")
            self.assertEqual(ctx.exception.error_code, "contact_delivery_failed")

    def test_resend_delivery_success(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="noreply@example.com",
            RESEND_API_KEY="re_test_key_value",
        )
        self.assertTrue(cfg.resend_configured)

        fake_resp = MagicMock()
        fake_resp.status = 200
        fake_resp.read.return_value = json.dumps({"id": "email_123"}).encode("utf-8")
        fake_cm = MagicMock()
        fake_cm.__enter__.return_value = fake_resp

        with patch("services.contact_service.urllib.request.urlopen", return_value=fake_cm) as urlopen_mock:
            result = submit_contact_message(
                cfg,
                _valid_payload(category="partnerships"),
                client_ip="203.0.113.55",
            )
            self.assertEqual(result["status"], "sent")
            self.assertEqual(result["provider"], "resend")
            self.assertEqual(result["delivery_ref"], "email_123")
            req_obj = urlopen_mock.call_args[0][0]
            self.assertEqual(req_obj.full_url, "https://api.resend.com/emails")
            sent_payload = json.loads(req_obj.data.decode("utf-8"))
            self.assertEqual(sent_payload["to"], ["inbox@example.com"])
            self.assertEqual(sent_payload["reply_to"], "ada@example.com")
            self.assertIn("Partnerships", sent_payload["subject"])


@unittest.skipUnless(HAS_FLASK, "Full Flask stack not installed in current Python runtime")
class TestContactFlaskRoute(unittest.TestCase):
    def setUp(self) -> None:
        reset_contact_rate_limiter()

    def tearDown(self) -> None:
        reset_contact_rate_limiter()

    def test_route_returns_201_on_delivery_and_429_on_rate_limit(self) -> None:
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
