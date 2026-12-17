"""Unit & integration tests for Success Stories validation, consent gating, photo safety, and moderation."""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
ROOT_DIR = Path(__file__).resolve().parents[2]

from config import Config
from services.testimonial_service import (
    TestimonialRateLimiter,
    detect_and_validate_photo,
    serialize_public_testimonial,
    serialize_public_testimonials,
    validate_testimonial_submission,
)
from utils.errors import RateLimitError, ValidationError

try:
    from app import create_app
    from routes.testimonials import _require_admin_moderator  # noqa: F401
    FLASK_AVAILABLE = True
except ImportError:
    FLASK_AVAILABLE = False


def _valid_payload(**overrides):
    base = {
        "display_name": "Ada Lovelace",
        "role_or_category": "Backend Engineer",
        "experience_type": "interview_invitations",
        "feature_used": "application_studio",
        "career_outcome": "Invited to 3 backend engineering interviews",
        "testimonial_text": (
            "CareerCraft AI helped structure my CV bullet points and tailor my cover letter to the exact engineering role."
        ),
        "rating": "5",
        "consent_testimonial": True,
        "consent_display_name": True,
        "consent_photo": False,
        "website_url": "",
        "form_rendered_at": 1_700_000_000,
    }
    base.update(overrides)
    return base


class TestTestimonialServiceValidationAndPrivacy(unittest.TestCase):
    def test_valid_submission_normalizes_and_allows_optional_rating_empty(self) -> None:
        cleaned = validate_testimonial_submission(
            _valid_payload(rating=""),
            has_photo=False,
            now_epoch=1_700_000_010,
        )
        self.assertEqual(cleaned["display_name"], "Ada Lovelace")
        self.assertEqual(cleaned["experience_type"], "interview_invitations")
        self.assertEqual(cleaned["feature_used"], "application_studio")
        self.assertIsNone(cleaned["rating"])
        self.assertTrue(cleaned["consent_testimonial"])
        self.assertTrue(cleaned["consent_display_name"])
        self.assertFalse(cleaned["consent_photo"])

    def test_requires_explicit_consent_for_testimonial_display_name_and_photo(self) -> None:
        with self.assertRaises(ValidationError) as ctx1:
            validate_testimonial_submission(
                _valid_payload(consent_testimonial=False),
                now_epoch=1_700_000_010,
            )
        self.assertIn("consent_testimonial", ctx1.exception.details["fields"])

        with self.assertRaises(ValidationError) as ctx2:
            validate_testimonial_submission(
                _valid_payload(consent_display_name=False),
                now_epoch=1_700_000_010,
            )
        self.assertIn("consent_display_name", ctx2.exception.details["fields"])

        with self.assertRaises(ValidationError) as ctx3:
            validate_testimonial_submission(
                _valid_payload(consent_photo=False),
                has_photo=True,
                now_epoch=1_700_000_010,
            )
        self.assertIn("consent_photo", ctx3.exception.details["fields"])

    def test_anti_spam_honeypot_and_dwell_time_enforced(self) -> None:
        with self.assertRaises(ValidationError):
            validate_testimonial_submission(
                _valid_payload(website_url="https://spam.example"),
                now_epoch=1_700_000_010,
            )
        with self.assertRaises(ValidationError):
            validate_testimonial_submission(
                _valid_payload(form_rendered_at=1_700_000_009.8),
                now_epoch=1_700_000_010,
            )

    def test_photo_magic_bytes_accepts_png_jpeg_webp_and_blocks_svg_or_mismatch(self) -> None:
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
        jpeg_bytes = b"\xff\xd8\xff\xe0" + b"\x00" * 64
        webp_bytes = b"RIFF\x12\x00\x00\x00WEBP" + b"\x00" * 64

        self.assertEqual(detect_and_validate_photo("avatar.png", png_bytes), ("image/png", "png"))
        self.assertEqual(detect_and_validate_photo("avatar.jpg", jpeg_bytes), ("image/jpeg", "jpg"))
        self.assertEqual(detect_and_validate_photo("avatar.webp", webp_bytes), ("image/webp", "webp"))

        # Reject SVG XSS payload even if renamed .png
        with self.assertRaises(ValidationError):
            detect_and_validate_photo("evil.png", b"<svg onload=alert(1)></svg>")

        # Reject extension spoofing
        with self.assertRaises(ValidationError):
            detect_and_validate_photo("spoof.jpg", png_bytes)

        # Reject oversized file
        with self.assertRaises(ValidationError):
            detect_and_validate_photo("huge.png", png_bytes + b"a" * (2 * 1024 * 1024))

    def test_serializer_strictly_filters_unapproved_and_masks_unconsented_fields(self) -> None:
        rows = [
            {
                "id": "11111111-1111-1111-1111-111111111111",
                "display_name": "Pending User",
                "role_or_category": "Engineer",
                "experience_type": "secured_employment",
                "feature_used": "cv_builder",
                "career_outcome": "Got hired",
                "testimonial_text": "Pending stories must never be visible publicly.",
                "rating": 5,
                "photo_path": "submissions/111/avatar.png",
                "consent_testimonial": True,
                "consent_display_name": True,
                "consent_photo": True,
                "moderation_status": "pending",
            },
            {
                "id": "22222222-2222-2222-2222-222222222222",
                "display_name": "Rejected User",
                "role_or_category": "Designer",
                "experience_type": "cover_letter_improvement",
                "feature_used": "cover_letter_generator",
                "career_outcome": "Improved letter",
                "testimonial_text": "Rejected stories must never be visible publicly.",
                "rating": 4,
                "consent_testimonial": True,
                "consent_display_name": True,
                "consent_photo": False,
                "moderation_status": "rejected",
            },
            {
                "id": "33333333-3333-3333-3333-333333333333",
                "display_name": "No Consent User",
                "role_or_category": "Analyst",
                "experience_type": "application_quality",
                "feature_used": "job_analyser",
                "career_outcome": "Better fit",
                "testimonial_text": "Stories without publication consent must stay private.",
                "consent_testimonial": False,
                "consent_display_name": True,
                "consent_photo": True,
                "moderation_status": "approved",
            },
            {
                "id": "44444444-4444-4444-4444-444444444444",
                "display_name": "Hidden Name User",
                "role_or_category": "Product Manager",
                "experience_type": "interview_preparation",
                "feature_used": "interview_prep",
                "career_outcome": "Passed final interview",
                "testimonial_text": "Approved testimonial with display name & photo consent disabled.",
                "rating": 5,
                "photo_path": "submissions/444/avatar.png",
                "consent_testimonial": True,
                "consent_display_name": False,
                "consent_photo": False,
                "moderation_status": "approved",
            },
            {
                "id": "55555555-5555-5555-5555-555555555555",
                "display_name": "Ada Lovelace",
                "role_or_category": "Software Engineer",
                "experience_type": "secured_employment",
                "feature_used": "application_studio",
                "career_outcome": "Secured Platform Engineer role",
                "testimonial_text": "Approved story with full consent and photo.",
                "rating": 5,
                "photo_path": "submissions/555/avatar.png",
                "consent_testimonial": True,
                "consent_display_name": True,
                "consent_photo": True,
                "moderation_status": "approved",
            },
        ]

        public_items = serialize_public_testimonials(rows)
        self.assertEqual(len(public_items), 2)
        self.assertEqual(public_items[0]["id"], "44444444-4444-4444-4444-444444444444")
        self.assertEqual(public_items[0]["display_name"], "Verified CareerCraft User")
        self.assertIsNone(public_items[0]["photo_url"])

        self.assertEqual(public_items[1]["id"], "55555555-5555-5555-5555-555555555555")
        self.assertEqual(public_items[1]["display_name"], "Ada Lovelace")
        self.assertEqual(
            public_items[1]["photo_url"],
            "/api/testimonials/55555555-5555-5555-5555-555555555555/photo",
        )
        self.assertNotIn("photo_path", public_items[1])
        self.assertNotIn("user_id", public_items[1])
        self.assertIsNone(serialize_public_testimonial(rows[0]))

    def test_rate_limiter_enforces_5_per_window_default(self) -> None:
        cfg = Config(TESTING=True)
        self.assertEqual(cfg.TESTIMONIAL_RATE_LIMIT_MAX, 5)
        self.assertEqual(cfg.TESTIMONIAL_RATE_LIMIT_WINDOW_SEC, 900)
        self.assertEqual(cfg.admin_email_set, set())

        limiter = TestimonialRateLimiter()
        for idx in range(5):
            limiter.check_and_record(["ip:203.0.113.5"], max_requests=5, window_seconds=900, now=100.0 + idx)
        with self.assertRaises(RateLimitError):
            limiter.check_and_record(["ip:203.0.113.5"], max_requests=5, window_seconds=900, now=106.0)

    def test_migration_007_sql_enforces_rls_and_no_fabricated_seed_rows(self) -> None:
        sql = (ROOT_DIR / "database" / "migrations" / "007_success_stories.sql").read_text(encoding="utf-8")
        self.assertIn("CREATE TABLE IF NOT EXISTS public.testimonials", sql)
        self.assertIn("moderation_status text NOT NULL DEFAULT 'pending'", sql)
        self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("USING (moderation_status = 'approved' AND consent_testimonial = true)", sql)
        self.assertIn("'testimonial-photos'", sql)
        self.assertIn("false,", sql)
        self.assertNotIn("INSERT INTO public.testimonials", sql)


@unittest.skipUnless(FLASK_AVAILABLE, "Flask dependencies not installed in current Python runtime")
class TestTestimonialsApiRoutes(unittest.TestCase):
    def setUp(self) -> None:
        cfg = Config(
            TESTING=True,
            FLASK_ENV="development",
            SUPABASE_URL="https://demo.supabase.co",
            ADMIN_USER_EMAILS="admin@careercraft.example",
            TESTIMONIALS_ADMIN_TOKEN="super-secret-admin-token",
        )
        self.app = create_app(config_override=cfg)
        self.client = self.app.test_client()

    def test_admin_endpoints_reject_unauthenticated_or_wrong_token(self) -> None:
        res1 = self.client.get("/api/testimonials/admin")
        self.assertEqual(res1.status_code, 401)

        res2 = self.client.post(
            "/api/testimonials/11111111-1111-1111-1111-111111111111/moderate",
            headers={"X-Admin-Token": "wrong-token"},
            json={"moderation_status": "approved"},
        )
        self.assertEqual(res2.status_code, 403)

    def test_public_get_and_admin_moderate_routes(self) -> None:
        with patch("routes.testimonials.list_approved_testimonials", return_value=[]):
            res = self.client.get("/api/testimonials")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.get_json()["data"]["items"], [])

        with patch(
            "routes.testimonials.moderate_testimonial",
            return_value={"id": "11111111-1111-1111-1111-111111111111", "moderation_status": "approved"},
        ):
            res = self.client.post(
                "/api/testimonials/11111111-1111-1111-1111-111111111111/moderate",
                headers={"X-Admin-Token": "super-secret-admin-token"},
                json={"moderation_status": "approved"},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.get_json()["data"]["item"]["moderation_status"], "approved")


if __name__ == "__main__":
    unittest.main()
