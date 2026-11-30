"""Regression tests for CareerCraft AI responsive UI/UX redesign, accessibility, and workspace loading states."""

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
    def test_homepage_structure_and_authentic_preview(self) -> None:
        html = _read("index.html")
        # Crisp hero and CTA copy
        self.assertIn("Build Better Applications. Land Better Opportunities.", html)
        self.assertIn("Get Started Free", html)

        # Unified 4-link primary navbar (no Free Access link in top bar)
        nav_match = re.search(r'<nav class="primary-nav"[^>]*>(.*?)</nav>', html, re.DOTALL)
        self.assertIsNotNone(nav_match)
        primary_nav = nav_match.group(1)
        self.assertIn("Features", primary_nav)
        self.assertIn("How It Works", primary_nav)
        self.assertIn("About", primary_nav)
        self.assertIn("Login", primary_nav)
        self.assertNotIn("Free Access", primary_nav)

        # Interactive preview tabs & sample disclaimers without fake user KPIs
        self.assertIn("data-preview-tabs", html)
        self.assertIn('role="tab"', html)
        self.assertIn('role="tabpanel"', html)
        self.assertIn("Sample Workspace Preview", html)
        self.assertIn("Illustrative Example", html)
        for fake_metric in ("92%", "4 Saved Roles", "6 Approved Docs"):
            self.assertNotIn(fake_metric, html)

        # Exact 6 core feature headings & 3 workflow steps
        for heading in (
            "AI CV Builder",
            "Cover Letters and Application Assistance",
            "Job Analysis and Compatibility",
            "Personal Career Profile",
            "Document Management and Application Tracking",
            "Interview Preparation",
        ):
            self.assertIn(heading, html)

        for step in (
            "Create your career profile.",
            "Paste a job description.",
            "Generate and customize your application.",
        ):
            self.assertIn(step, html)

        # Compact footer links
        footer_match = re.search(r'<footer class="site-footer">(.*?)</footer>', html, re.DOTALL)
        self.assertIsNotNone(footer_match)
        footer_html = footer_match.group(1)
        self.assertIn('href="/about.html"', footer_html)
        self.assertIn('href="/privacy.html"', footer_html)
        self.assertIn('href="/terms.html"', footer_html)
        self.assertIn('href="/about.html#contact"', footer_html)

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

    def test_workspace_toolbars_have_no_inline_max_width_overrides(self) -> None:
        docs_html = _read("documents.html")
        apps_html = _read("applications.html")
        self.assertNotIn('style="max-width:', docs_html)
        self.assertNotIn('style="max-width:', apps_html)

    def test_cv_upload_active_parsing_state_machine(self) -> None:
        cv_js = _read("js/cv-upload.js")
        self.assertIn("let parsingCvId = null", cv_js)
        self.assertIn("formatCvParsingStatus", cv_js)
        self.assertIn("formatCvConfirmationStatus", cv_js)
        self.assertIn("renderSkeletonList", cv_js)
        self.assertIn("const isFailed = !isParsingThis && selectedCv.parsing_status === 'failed'", cv_js)
        self.assertIn("Parsing CV with AI...", cv_js)

    def test_dashboard_and_workspace_skeletons_and_slow_request_feedback(self) -> None:
        dashboard_js = _read("js/dashboard.js")
        self.assertIn("renderMetricSkeleton", dashboard_js)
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
        self.assertIn(".split-workspace-aside > section:first-child .record-item", dashboard_css)
        self.assertIn("overflow-wrap: anywhere", dashboard_css)

        responsive_css = _read("css/responsive.css")
        self.assertIn("@media (max-width: 960px)", responsive_css)
        self.assertIn("@media (max-width: 768px)", responsive_css)
        self.assertIn("@media (max-width: 480px)", responsive_css)
        self.assertIn("@media (max-height: 700px)", responsive_css)


if __name__ == "__main__":
    unittest.main()
