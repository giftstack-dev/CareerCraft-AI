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
            self.assertEqual(
                cfg.contact_config_summary,
                {
                    "RESEND_API_KEY_present": False,
                    "CONTACT_FROM_EMAIL_present": False,
                    "CONTACT_RECIPIENT_EMAIL_present": False,
                    "selected_provider": "resend",
                    "configured": False,
                },
            )

            with self.assertLogs("services.contact_service", level="INFO") as logs:
                with self.assertRaises(ServiceUnavailableError) as ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.10")
            self.assertEqual(ctx.exception.status_code, 503)
            self.assertEqual(ctx.exception.error_code, "contact_service_not_configured")
            joined_logs = "\n".join(logs.output)
            self.assertIn("RESEND_API_KEY present: false", joined_logs)
            self.assertIn("CONTACT_FROM_EMAIL present: false", joined_logs)
            self.assertIn("CONTACT_RECIPIENT_EMAIL present: false", joined_logs)
            self.assertIn("selected_provider=resend", joined_logs)
            self.assertIn("resend_request_attempted=false", joined_logs)
            self.assertIn("upstream_http_status=none", joined_logs)
            self.assertIn("error_category=missing_configuration", joined_logs)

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

    def test_env_normalization_and_onboarding_resend_sender_supported(self) -> None:
        env_with_quotes_and_onboarding = {
            "RESEND_API_KEY": '"Bearer re_secret_onboarding_123"',
            "CONTACT_FROM_EMAIL": '"CareerCraft AI <onboarding@resend.dev>"',
            "CONTACT_RECIPIENT_EMAIL": "'owner@example.com'",
        }
        with patch.dict(os.environ, env_with_quotes_and_onboarding, clear=True):
            cfg = Config(TESTING=True)
            self.assertEqual(cfg.RESEND_API_KEY, "re_secret_onboarding_123")
            self.assertEqual(cfg.CONTACT_FROM_EMAIL, "CareerCraft AI <onboarding@resend.dev>")
            self.assertEqual(cfg.CONTACT_RECIPIENT_EMAIL, "owner@example.com")
            self.assertTrue(cfg.resend_configured)

        # Bare onboarding@resend.dev and RFC quoted display name are also preserved cleanly
        with patch.dict(
            os.environ,
            {
                "RESEND_API_KEY": "re_secret_bare_123",
                "CONTACT_FROM_EMAIL": "onboarding@resend.dev",
                "CONTACT_RECIPIENT_EMAIL": "owner@example.com",
            },
            clear=True,
        ):
            cfg_bare = Config(TESTING=True)
            self.assertEqual(cfg_bare.CONTACT_FROM_EMAIL, "onboarding@resend.dev")

            fake_resp = MagicMock()
            fake_resp.status = 200
            fake_resp.read.return_value = json.dumps({"id": "email_onboarding_1"}).encode("utf-8")
            fake_cm = MagicMock()
            fake_cm.__enter__.return_value = fake_resp

            with self.assertLogs("services.contact_service", level="INFO") as logs:
                with patch("services.contact_service.urllib.request.urlopen", return_value=fake_cm) as urlopen_mock:
                    result = submit_contact_message(
                        cfg_bare,
                        _valid_payload(subject="Testing onboarding sender"),
                        client_ip="203.0.113.15",
                    )

            self.assertEqual(result["status"], "sent")
            self.assertEqual(result["delivery_ref"], "email_onboarding_1")
            sent_payload = json.loads(urlopen_mock.call_args[0][0].data.decode("utf-8"))
            self.assertEqual(sent_payload["from"], "onboarding@resend.dev")

            joined_logs = "\n".join(logs.output)
            self.assertIn("RESEND_API_KEY present: true", joined_logs)
            self.assertIn("CONTACT_FROM_EMAIL present: true", joined_logs)
            self.assertIn("CONTACT_RECIPIENT_EMAIL present: true", joined_logs)
            self.assertIn("selected_provider=resend", joined_logs)
            self.assertIn("resend_request_attempted=true", joined_logs)
            self.assertIn("upstream_http_status=200", joined_logs)
            self.assertIn("error_category=none", joined_logs)
            # Ensure sensitive fields are never logged
            for secret_or_pii in (
                "re_secret_bare_123",
                "onboarding@resend.dev",
                "owner@example.com",
                "ada@example.com",
                "Ada Lovelace",
                "Testing onboarding sender",
                "two-page PDF CV",
            ):
                self.assertNotIn(secret_or_pii, joined_logs)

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
                with self.assertLogs("services.contact_service", level="INFO") as rl_logs:
                    with self.assertRaises(RateLimitError) as rl_ctx:
                        submit_contact_message(
                            cfg,
                            _valid_payload(subject="Enquiry #6"),
                            client_ip="203.0.113.42",
                        )
                self.assertEqual(rl_ctx.exception.status_code, 429)
                self.assertEqual(rl_ctx.exception.error_code, "contact_rate_limit_exceeded")
                self.assertTrue(rl_ctx.exception.details.get("retry_after_seconds", 0) > 0)
                self.assertIn("error_category=rate_limited_local", "\n".join(rl_logs.output))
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

    def test_distinguishes_invalid_credentials_sender_restrictions_rate_limits_and_upstream_failures(self) -> None:
        cfg = Config(
            TESTING=True,
            CONTACT_RECIPIENT_EMAIL="inbox@example.com",
            CONTACT_FROM_EMAIL="onboarding@resend.dev",
            RESEND_API_KEY="re_test_key_value",
            CONTACT_RATE_LIMIT_MAX=20,
        )

        # 1. Invalid credentials (401 / 403 invalid_api_key)
        cred_err = urllib.error.HTTPError(
            RESEND_EMAILS_URL,
            401,
            "Unauthorized",
            hdrs=None,
            fp=io.BytesIO(b'{"name":"invalid_api_key","message":"API key is invalid"}'),
        )
        with self.assertLogs("services.contact_service", level="INFO") as logs_cred:
            with patch("services.contact_service.urllib.request.urlopen", side_effect=cred_err):
                with self.assertRaises(ServiceUnavailableError) as err_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.60")
        self.assertEqual(err_ctx.exception.error_code, "contact_invalid_credentials")
        self.assertIn("upstream_http_status=401", "\n".join(logs_cred.output))
        self.assertIn("error_category=invalid_credentials", "\n".join(logs_cred.output))

        # 2. Sender / onboarding@resend.dev recipient restriction (403 validation_error)
        sender_err = urllib.error.HTTPError(
            RESEND_EMAILS_URL,
            403,
            "Forbidden",
            hdrs=None,
            fp=io.BytesIO(
                b'{"name":"validation_error","message":"You can only send testing emails to your own email address (owner@example.com)."}'
            ),
        )
        with self.assertLogs("services.contact_service", level="INFO") as logs_sender:
            with patch("services.contact_service.urllib.request.urlopen", side_effect=sender_err):
                with self.assertRaises(ServiceUnavailableError) as sender_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.61")
        self.assertEqual(sender_ctx.exception.error_code, "contact_sender_restricted")
        joined_sender_logs = "\n".join(logs_sender.output)
        self.assertIn("upstream_http_status=403", joined_sender_logs)
        self.assertIn("error_category=sender_restriction", joined_sender_logs)
        self.assertNotIn("owner@example.com", joined_sender_logs)

        # 3. Upstream Resend rate limit (429)
        rate_err = urllib.error.HTTPError(
            RESEND_EMAILS_URL,
            429,
            "Too Many Requests",
            hdrs={"Retry-After": "45"},
            fp=io.BytesIO(b'{"name":"rate_limit_exceeded","message":"Too many requests"}'),
        )
        with self.assertLogs("services.contact_service", level="INFO") as logs_rl:
            with patch("services.contact_service.urllib.request.urlopen", side_effect=rate_err):
                with self.assertRaises(RateLimitError) as rl_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.62")
        self.assertEqual(rl_ctx.exception.status_code, 429)
        self.assertEqual(rl_ctx.exception.error_code, "contact_provider_rate_limit")
        self.assertEqual(rl_ctx.exception.details.get("retry_after_seconds"), 45)
        self.assertIn("upstream_http_status=429", "\n".join(logs_rl.output))
        self.assertIn("error_category=provider_rate_limit", "\n".join(logs_rl.output))

        # 4. Upstream 5xx service failure
        srv_err = urllib.error.HTTPError(
            RESEND_EMAILS_URL,
            502,
            "Bad Gateway",
            hdrs=None,
            fp=io.BytesIO(b'{"name":"application_error","message":"Upstream error"}'),
        )
        with self.assertLogs("services.contact_service", level="INFO") as logs_502:
            with patch("services.contact_service.urllib.request.urlopen", side_effect=srv_err):
                with self.assertRaises(ServiceUnavailableError) as srv_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.63")
        self.assertEqual(srv_ctx.exception.error_code, "contact_delivery_failed")
        self.assertIn("upstream_http_status=502", "\n".join(logs_502.output))
        self.assertIn("error_category=upstream_service_failure", "\n".join(logs_502.output))

        # 5. Provider connection failure
        with self.assertLogs("services.contact_service", level="INFO") as logs_net:
            with patch("services.contact_service.urllib.request.urlopen", side_effect=urllib.error.URLError("DNS error")):
                with self.assertRaises(ServiceUnavailableError) as net_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.64")
        self.assertEqual(net_ctx.exception.error_code, "contact_delivery_failed")
        self.assertIn("error_category=upstream_network_error", "\n".join(logs_net.output))

        # 6. Provider returns 200 without an acceptance ID
        empty_resp = MagicMock()
        empty_resp.status = 200
        empty_resp.read.return_value = json.dumps({}).encode("utf-8")
        empty_cm = MagicMock()
        empty_cm.__enter__.return_value = empty_resp
        with self.assertLogs("services.contact_service", level="INFO") as logs_id:
            with patch("services.contact_service.urllib.request.urlopen", return_value=empty_cm):
                with self.assertRaises(ServiceUnavailableError) as id_ctx:
                    submit_contact_message(cfg, _valid_payload(), client_ip="203.0.113.65")
        self.assertEqual(id_ctx.exception.error_code, "contact_delivery_failed")
        self.assertIn("error_category=upstream_invalid_response", "\n".join(logs_id.output))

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
