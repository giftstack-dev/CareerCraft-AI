"""Regression tests for CareerCraft AI minimalist homepage, responsive UI/UX, and workspace link editors."""

from __future__ import annotations

import os
import re
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
FRONTEND_DIR = os.path.join(REPO_ROOT, "frontend")


def _read(rel_path: str) -> str:
    with open(os.path.join(FRONTEND_DIR, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


class TestUiRedesign(unittest.TestCase):
    def test_minimalist_homepage_structure_and_copy(self) -> None:
        html = _read("index.html")
        # Exact minimalist hero copy
        self.assertIn("Your Next Career Move Starts Here.", html)
        self.assertIn(
            "Create tailored CVs, write compelling cover letters and prepare for your next opportunity with AI.",
            html,
        )
        self.assertIn("Get Started — It's Free", html)
        self.assertIn("Tailored applications. Real experience. No subscription.", html)

        # Minimal header: Sign In + Get Started only
        header_match = re.search(r'<header class="site-header">(.*?)</header>', html, re.DOTALL)
        self.assertIsNotNone(header_match)
        header_html = header_match.group(1)
        self.assertIn('href="/login"', header_html)
        self.assertIn("Sign In", header_html)
        self.assertIn('href="/register"', header_html)
        self.assertIn("Get Started", header_html)
        self.assertNotIn("Free Access", header_html)

        # No fake KPIs or sample workspace clutter on homepage
        for removed in ("Sample Workspace Preview", "92%", "4 Saved Roles", "6 Approved Docs"):
            self.assertNotIn(removed, html)

        # Exact 3 compact core benefits & 3 steps
        for benefit in ("Build", "Analyse", "Prepare"):
            self.assertIn(benefit, html)
        self.assertIn("cta-band", html)
        self.assertIn("Tailored CVs and professional cover letters.", html)
        self.assertIn("Understand job requirements and identify relevant skills.", html)
        self.assertIn("Manage applications and practise for interviews.", html)

        for step in (
            "Upload your CV.",
            "Add a job description.",
            "Generate your tailored application.",
        ):
            self.assertIn(step, html)

        # Minimal compact footer links
        footer_match = re.search(r'<footer class="site-footer[^>]*>(.*?)</footer>', html, re.DOTALL)
        self.assertIsNotNone(footer_match)
        footer_html = footer_match.group(1)
        self.assertIn("CareerCraft AI.", footer_html)
        self.assertIn('href="/privacy"', footer_html)
        self.assertIn('href="/terms"', footer_html)
        self.assertIn('href="/about#contact"', footer_html)

    def test_about_contact_anchor_exists(self) -> None:
        about_html = _read("about.html")
        self.assertIn('id="contact"', about_html)
        self.assertIn("support@careercraft.ai", about_html)

    def test_preview_tabs_and_mobile_drawer_logic(self) -> None:
        utils_js = _read("js/utils.js")
        self.assertIn("export function initPreviewTabs", utils_js)
        self.assertIn("ArrowRight", utils_js)
        self.assertIn("ArrowLeft", utils_js)
        self.assertIn("Escape", utils_js)

        shell_js = _read("js/workspace-shell.js")
        self.assertIn("sidebar-link", shell_js)
        self.assertIn("sidebar.querySelectorAll('a')", shell_js)

    def test_workspace_toolbars_and_link_safeguards(self) -> None:
        docs_html = _read("documents.html")
        apps_html = _read("applications.html")
        self.assertNotIn('style="max-width:', docs_html)
        self.assertNotIn('style="max-width:', apps_html)

        ws_utils_js = _read("js/workspace-utils.js")
        self.assertIn("export function isSafeHttpUrl", ws_utils_js)
        self.assertIn("export function createSafeExternalLink", ws_utils_js)
        self.assertIn("export function createSafeMailtoLink", ws_utils_js)
        self.assertIn("export function createLinkEditorGroup", ws_utils_js)
        self.assertIn("export function buildDocumentPreviewSheet", ws_utils_js)
        self.assertIn("export function createZoomablePreviewPanel", ws_utils_js)
        self.assertIn("doc-preview-contact-line", ws_utils_js)
        self.assertIn("doc-preview-entry-links", ws_utils_js)
        self.assertIn("rel: 'noopener noreferrer'", ws_utils_js)

        docs_js = _read("js/documents.js")
        self.assertIn("buildDocumentPreviewSheet", docs_js)
        self.assertIn("createZoomablePreviewPanel", docs_js)
        self.assertIn("mobile-edit-preview-switch", docs_js)

        cv_js = _read("js/cv-upload.js")
        self.assertIn("/reprocess", cv_js)
        self.assertIn("link-review-card", cv_js)

    def test_cv_upload_active_parsing_state_machine(self) -> None:
        cv_js = _read("js/cv-upload.js")
        self.assertIn("let parsingCvId = null", cv_js)
        self.assertIn("formatCvParsingStatus", cv_js)
        self.assertIn("formatCvConfirmationStatus", cv_js)
        self.assertIn("renderSkeletonList", cv_js)
        self.assertIn("const isFailed = !isParsingThis && selectedCv.parsing_status === 'failed'", cv_js)
        self.assertIn("Parsing CV with AI...", cv_js)

    def test_dashboard_and_workspace_skeletons_and_slow_request_feedback(self) -> None:
        dashboard_html = _read("dashboard.html")
        self.assertIn("+ New Application", dashboard_html)
        self.assertIn("Continue where you left off", dashboard_html)
        self.assertIn("What would you like to work on today?", dashboard_html)

        dashboard_js = _read("js/dashboard.js")
        self.assertIn("renderSkeletonList", dashboard_js)
        self.assertIn("onSlowRequest", dashboard_js)
        self.assertIn("aria-busy", dashboard_js)

        for module in (
            "js/documents.js",
            "js/job-analyzer.js",
            "js/applications.js",
            "js/interview-prep.js",
            "js/profile.js",
            "js/onboarding.js",
            "js/settings.js",
        ):
            src = _read(module)
            self.assertIn("renderSkeletonList", src, f"{module} missing skeleton loader")
            self.assertIn("onSlowRequest", src, f"{module} missing onSlowRequest feedback")

        studio_js = _read("js/application-studio.js")
        self.assertIn("onSlowRequest", studio_js)
        self.assertNotIn(".slice(0, 4)", studio_js)

    def test_css_responsive_and_skeleton_safeguards(self) -> None:
        global_css = _read("css/global.css")
        self.assertIn("overflow-x: clip", global_css)
        self.assertIn(".skeleton", global_css)

        dashboard_css = _read("css/dashboard.css")
        self.assertIn(".record-item-actions", dashboard_css)
        self.assertIn(".doc-preview-link", dashboard_css)
        self.assertIn(".link-editor-row", dashboard_css)
        self.assertIn("overflow-wrap: anywhere", dashboard_css)

        responsive_css = _read("css/responsive.css")
        self.assertIn("@media (max-width: 960px)", responsive_css)
        self.assertIn("@media (max-width: 768px)", responsive_css)
        self.assertIn("@media (max-width: 480px)", responsive_css)
        self.assertIn("@media (max-height: 700px)", responsive_css)


if __name__ == "__main__":
    unittest.main()
