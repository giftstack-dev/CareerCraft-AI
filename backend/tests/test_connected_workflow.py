"""Tests for Auth Performance Caching, Minimalist Home, 6-Item Nav & Connected 6-Stage Application Workflow."""

from __future__ import annotations

import os
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

ROOT_DIR = Path(__file__).resolve().parents[2]

try:
    from app import create_app
    from config import Config
    from services.profile_service import execute_write_with_optional_columns
    from utils.auth import clear_auth_user_cache

    FLASK_DEPS_AVAILABLE = True
except ImportError:
    FLASK_DEPS_AVAILABLE = False


class _FakeResult:
    def __init__(self, data):
        self.data = data


@unittest.skipUnless(FLASK_DEPS_AVAILABLE, "Flask/Supabase dependencies not installed in current Python runtime")
class TestOptionalColumnsFallback(unittest.TestCase):
    def test_execute_write_strips_missing_006_columns_gracefully(self) -> None:
        calls: list[dict] = []

        def fake_write(payload: dict):
            calls.append(dict(payload))
            if "workflow_stage" in payload or "job_url" in payload:
                raise Exception("PGRST204: Could not find the 'workflow_stage' column of 'applications' in the schema cache")
            return _FakeResult([payload])

        res = execute_write_with_optional_columns(
            fake_write,
            {
                "company_name": "Acme",
                "job_title": "Engineer",
                "status": "Saved",
                "workflow_stage": 2,
                "job_url": "https://example.com/jobs/1",
            },
            optional_cols=("workflow_stage", "job_url"),
        )
        self.assertEqual(len(calls), 2)
        self.assertEqual(res.data[0]["company_name"], "Acme")
        self.assertNotIn("workflow_stage", res.data[0])
        self.assertNotIn("job_url", res.data[0])


class TestFrontendArchitectureAndWorkflowSource(unittest.TestCase):
    def test_auth_listeners_bind_synchronously_before_network_waits(self) -> None:
        src = (ROOT_DIR / "frontend" / "js" / "auth.js").read_text(encoding="utf-8")
        dom_idx = src.index("document.addEventListener('DOMContentLoaded'")
        login_idx = src.index("document.getElementById('login-form')")
        between = src[dom_idx:login_idx]
        self.assertNotIn("await ", between, "DOMContentLoaded setup must bind login-form listener synchronously without waiting on network")

        cfg_src = (ROOT_DIR / "frontend" / "js" / "config.js").read_text(encoding="utf-8")
        self.assertIn("cc_public_config_v1", cfg_src)
        self.assertIn("sessionStorage", cfg_src)

        sb_src = (ROOT_DIR / "frontend" / "js" / "supabase-client.js").read_text(encoding="utf-8")
        self.assertIn("cc_workspace_profile_v1", sb_src)
        self.assertIn("fastResolveVerifiedProfile", sb_src)
        self.assertIn("clearCachedWorkspaceProfile", sb_src)

    def test_consolidated_six_item_navigation_and_minimal_home(self) -> None:
        shell_src = (ROOT_DIR / "frontend" / "js" / "workspace-shell.js").read_text(encoding="utf-8")
        nav_match = re.search(r"const NAV_ITEMS = \[(.*?)\];", shell_src, re.S)
        self.assertIsNotNone(nav_match)
        hrefs = re.findall(r"href:\s*'([^']+)'", nav_match.group(1))
        self.assertEqual(
            hrefs,
            [
                "/dashboard.html",
                "/applications.html",
                "/profile.html",
                "/documents.html",
                "/interview-prep.html",
                "/settings.html",
            ],
        )

        dash_html = (ROOT_DIR / "frontend" / "dashboard.html").read_text(encoding="utf-8")
        self.assertIn("+ New Application", dash_html)
        self.assertIn("What would you like to work on today?", dash_html)
        self.assertIn("Continue where you left off", dash_html)
        self.assertNotIn("Gemini AI Engine", dash_html)
        self.assertNotIn("System Status", dash_html)

    def test_connected_six_stage_studio_structure_and_rules(self) -> None:
        studio_html = (ROOT_DIR / "frontend" / "application-studio.html").read_text(encoding="utf-8")
        for stage_num in range(1, 7):
            self.assertIn(f'data-stage="{stage_num}"', studio_html)

        studio_js = (ROOT_DIR / "frontend" / "js" / "application-studio.js").read_text(encoding="utf-8")
        self.assertNotIn(".slice(0, 4)", studio_js)
        self.assertIn("/api/applications/draft", studio_js)
        self.assertIn("/api/jobs/analyze", studio_js)
        self.assertIn("/api/documents/generate", studio_js)
        self.assertIn("/regenerate-section", studio_js)
        self.assertIn("Ready to Apply", studio_js)
        self.assertIn("mark_submitted: true", studio_js)
        self.assertIn("/interview-prep.html", studio_js)

    def test_schema_and_migration_006_present(self) -> None:
        mig = (ROOT_DIR / "database" / "migrations" / "006_connected_workflow.sql").read_text(encoding="utf-8")
        schema = (ROOT_DIR / "database" / "schema.sql").read_text(encoding="utf-8")
        for col in ("workflow_stage", "completed_stages", "job_url", "application_deadline", "Ready to Apply"):
            self.assertIn(col, mig)
            self.assertIn(col, schema)

    def test_workspace_shell_parent_validation_and_route_guard_error_separation(self) -> None:
        shell_src = (ROOT_DIR / "frontend" / "js" / "workspace-shell.js").read_text(encoding="utf-8")
        self.assertIn("titleEl.parentNode === topbar", shell_src)
        self.assertIn("ensureTopbarLeftGroup", shell_src)
        self.assertIn("ccDrawerEscBound", shell_src)

        guard_src = (ROOT_DIR / "frontend" / "js" / "route-guard.js").read_text(encoding="utf-8")
        self.assertIn("export function classifyRouteGuardError", guard_src)
        self.assertIn("WORKSPACE_RENDER_ERROR", guard_src)
        self.assertIn("Workspace Display Error", guard_src)
        self.assertIn("safeRevealWorkspace", guard_src)


class _TableQuery:
    def __init__(self, store: dict, table_name: str):
        self.store = store
        self.table_name = table_name
        self._op = "select"
        self._payload = None
        self._filters: list[tuple[str, object]] = []
        self._limit: int | None = None

    def select(self, *_args, **_kwargs):
        self._op = "select"
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = payload
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col, val):
        self._filters.append((col, val))
        return self

    def neq(self, *_args):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, n):
        self._limit = n
        return self

    def _matches(self, row: dict) -> bool:
        return all(row.get(k) == v for k, v in self._filters)

    def execute(self):
        rows = self.store.setdefault(self.table_name, [])
        if self._op == "select":
            out = [dict(r) for r in rows if self._matches(r)]
            if self._limit is not None:
                out = out[: self._limit]
            return _FakeResult(out)
        if self._op == "insert":
            new_row = dict(self._payload)
            if "id" not in new_row:
                new_row["id"] = f"33333333-3333-4333-8333-{len(rows) + 1:012d}"
            rows.append(new_row)
            return _FakeResult([dict(new_row)])
        if self._op == "update":
            updated = []
            for r in rows:
                if self._matches(r):
                    r.update(self._payload)
                    updated.append(dict(r))
            return _FakeResult(updated)
        if self._op == "delete":
            kept = []
            deleted = []
            for r in rows:
                if self._matches(r):
                    deleted.append(dict(r))
                else:
                    kept.append(r)
            self.store[self.table_name] = kept
            return _FakeResult(deleted)
        return _FakeResult([])


class _MemorySupabase:
    def __init__(self, store: dict):
        self.store = store

    def table(self, name: str):
        return _TableQuery(self.store, name)


@unittest.skipUnless(FLASK_DEPS_AVAILABLE, "Flask dependencies not installed in local test interpreter")
class TestConnectedWorkflowRoutes(unittest.TestCase):
    def setUp(self) -> None:
        class _TestCfg(Config):
            TESTING = True
            SECRET_KEY = "test-secret"
            SUPABASE_URL = "https://example.supabase.co"
            SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test"
            SUPABASE_SECRET_KEY = "sb_secret_test"
            GEMINI_API_KEY = "test-gemini-key"
            GEMINI_MODEL = "gemini-3.1-flash-lite"

        self.app = create_app(_TestCfg)
        self.client = self.app.test_client()
        self.uid = "11111111-1111-4111-8111-111111111111"
        self.other_uid = "22222222-2222-4222-8222-222222222222"
        self.job_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        self.doc_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        clear_auth_user_cache()

    def _auth_headers(self, uid: str | None = None):
        return {"Authorization": f"Bearer token-for-{uid or self.uid}"}

    def _fake_verified_user(self, token: str):
        uid = self.other_uid if self.other_uid in token else self.uid
        return {
            "id": uid,
            "email": "ada@example.com",
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "user_metadata": {"full_name": "Ada Lovelace"},
        }

    def test_auth_ttl_cache_reduces_repeated_supabase_user_lookups(self) -> None:
        self.app.config["ENABLE_AUTH_CACHE_IN_TESTS"] = True
        store = {"profiles": [{"id": self.uid, "full_name": "Ada", "email": "ada@example.com"}], "applications": [], "job_opportunities": [], "job_analyses": [], "generated_documents": []}
        db = _MemorySupabase(store)
        with (
            patch("utils.auth._fetch_supabase_auth_user", side_effect=lambda *_a, **_k: self._fake_verified_user("token-1")) as mock_fetch,
            patch("routes.dashboard.get_user_client", return_value=db),
            patch("routes.dashboard.get_full_profile", return_value={"profile": store["profiles"][0], "experience": [], "education": [], "skills": [], "projects": [], "certifications": []}),
        ):
            r1 = self.client.get("/api/dashboard", headers=self._auth_headers())
            r2 = self.client.get("/api/dashboard", headers=self._auth_headers())
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(mock_fetch.call_count, 1)
            clear_auth_user_cache()
            r3 = self.client.get("/api/dashboard", headers=self._auth_headers())
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(mock_fetch.call_count, 2)

    def test_draft_deduplication_ownership_and_explicit_submission(self) -> None:
        store = {
            "profiles": [{"id": self.uid, "full_name": "Ada", "email": "ada@example.com"}],
            "job_opportunities": [{"id": self.job_id, "user_id": self.uid, "job_title": "Backend Eng", "company_name": "Acme", "original_job_description": "Build Flask services and APIs."}],
            "job_analyses": [{"id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "user_id": self.uid, "job_opportunity_id": self.job_id, "structured_analysis": {"job_title": "Backend Eng"}, "compatibility_results": {"alignment_score": 82}}],
            "applications": [],
            "generated_documents": [{"id": self.doc_id, "user_id": self.uid, "job_opportunity_id": self.job_id, "document_type": "cv", "document_title": "CV Draft", "template": "classic_professional", "document_status": "approved", "structured_content": {"header": {"full_name": "Ada"}}, "current_version": 1}],
            "application_documents": [],
            "career_experience": [],
            "career_education": [],
            "career_skills": [],
            "career_projects": [],
            "career_certifications": [],
        }
        db = _MemorySupabase(store)

        with (
            patch("utils.auth._fetch_supabase_auth_user", side_effect=lambda cfg, tok: self._fake_verified_user(tok)),
            patch("routes.applications.get_user_client", return_value=db),
            patch("routes.applications.get_full_profile", return_value={"profile": store["profiles"][0], "experience": [], "education": [], "skills": [], "projects": [], "certifications": []}),
        ):
            # Create draft for job_id
            r1 = self.client.post(
                "/api/applications/draft",
                json={"job_opportunity_id": self.job_id, "workflow_stage": 2, "completed_stages": [1]},
                headers=self._auth_headers(),
            )
            self.assertEqual(r1.status_code, 200)
            app_id = r1.get_json()["data"]["item"]["id"]

            # Second draft request for same job_id resumes existing row rather than duplicating
            r2 = self.client.post(
                "/api/applications/draft",
                json={"job_opportunity_id": self.job_id, "workflow_stage": 3, "completed_stages": [1, 2]},
                headers=self._auth_headers(),
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.get_json()["data"]["item"]["id"], app_id)
            self.assertEqual(len(store["applications"]), 1)

            # Another user cannot read or overwrite this workspace
            r_other = self.client.get(
                f"/api/applications/{app_id}/workspace",
                headers=self._auth_headers(self.other_uid),
            )
            self.assertEqual(r_other.status_code, 404)

            # Owner loads workspace successfully
            r_ws = self.client.get(f"/api/applications/{app_id}/workspace", headers=self._auth_headers())
            self.assertEqual(r_ws.status_code, 200)
            ws_data = r_ws.get_json()["data"]
            self.assertEqual(ws_data["job"]["id"], self.job_id)
            self.assertEqual(len(ws_data["documents"]), 1)

            # Ready to Apply stays Ready to Apply unless explicitly marked submitted
            r_ready = self.client.put(
                f"/api/applications/{app_id}",
                json={"status": "Ready to Apply", "workflow_stage": 6},
                headers=self._auth_headers(),
            )
            self.assertEqual(r_ready.status_code, 200)
            self.assertEqual(r_ready.get_json()["data"]["item"]["status"], "Ready to Apply")

            r_sub = self.client.put(
                f"/api/applications/{app_id}",
                json={"mark_submitted": True, "workflow_stage": 6},
                headers=self._auth_headers(),
            )
            self.assertEqual(r_sub.status_code, 200)
            self.assertEqual(r_sub.get_json()["data"]["item"]["status"], "Applied")
            self.assertIsNotNone(r_sub.get_json()["data"]["item"]["application_date"])

    def test_regenerate_section_preserves_confirmed_links_and_increments_version(self) -> None:
        confirmed_url = "https://github.com/adalovelace/engine"
        doc_row = {
            "id": self.doc_id,
            "user_id": self.uid,
            "job_opportunity_id": None,
            "document_type": "cv",
            "document_title": "Ada CV",
            "template": "classic_professional",
            "document_status": "draft",
            "current_version": 1,
            "validation_info": {},
            "structured_content": {
                "header": {
                    "full_name": "Ada Lovelace",
                    "email": "ada@example.com",
                    "links": [{"label": "GitHub", "url": confirmed_url, "category": "github", "confirmed": True}],
                },
                "summary": "Original summary text.",
                "sections": [],
                "paragraphs": [],
                "closing": "",
            },
        }
        store = {
            "profiles": [{"id": self.uid, "full_name": "Ada Lovelace", "email": "ada@example.com", "links": [{"label": "GitHub", "url": confirmed_url, "category": "github", "confirmed": True}]}],
            "generated_documents": [doc_row],
            "document_versions": [],
            "notifications": [],
        }
        db = _MemorySupabase(store)
        profile_bundle = {
            "profile": store["profiles"][0],
            "experience": [],
            "education": [],
            "skills": [{"skill_name": "Python"}],
            "projects": [],
            "certifications": [],
        }
        mock_gemini = MagicMock()
        mock_gemini.generate_structured.return_value = {
            "parsed": {
                "updated_text": "Concise Python engineer summary.",
                "updated_bullets": [],
                "updated_paragraphs": [],
                "grounding_notes": ["Grounded in Ada's Python skill record."],
            },
            "usage": None,
        }

        with (
            patch("utils.auth._fetch_supabase_auth_user", side_effect=lambda cfg, tok: self._fake_verified_user(tok)),
            patch("routes.documents.get_user_client", return_value=db),
            patch("routes.documents.get_full_profile", return_value=profile_bundle),
            patch("routes.documents.enforce_daily_ai_quota"),
            patch("routes.documents.record_usage"),
            patch("routes.documents.GeminiService.from_app_config", return_value=mock_gemini),
        ):
            res = self.client.post(
                f"/api/documents/{self.doc_id}/regenerate-section",
                json={"target_section": "summary", "instruction": "Make it concise"},
                headers=self._auth_headers(),
            )
            self.assertEqual(res.status_code, 200)
            item = res.get_json()["data"]["item"]
            self.assertEqual(item["structured_content"]["summary"], "Concise Python engineer summary.")
            header_urls = [l["url"] for l in item["structured_content"]["header"]["links"]]
            self.assertIn(confirmed_url, header_urls)
            self.assertEqual(item["current_version"], 2)
            self.assertEqual(len(store["document_versions"]), 1)
            self.assertEqual(store["document_versions"][0]["version_number"], 2)


if __name__ == "__main__":
    unittest.main()
