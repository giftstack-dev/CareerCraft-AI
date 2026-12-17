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
        self.assertIn('href="/about"', footer_html)
        self.assertIn('href="/contact"', footer_html)
        self.assertIn('href="/privacy"', footer_html)
        self.assertIn('href="/terms"', footer_html)
        self.assertNotIn("/about#contact", footer_html)

    def test_separate_about_and_contact_pages_and_navigation(self) -> None:
        about_html = _read("about.html")
        self.assertNotIn('id="contact"', about_html)
        self.assertNotIn("support@careercraft.ai", about_html)
        self.assertIn('href="/contact"', about_html)
        self.assertIn("Our Mission &amp; Purpose", about_html)
        self.assertIn("Who CareerCraft AI Serves", about_html)
        self.assertIn("Commitment to Accurate Career Assistance", about_html)

        contact_html = _read("contact.html")
        self.assertNotIn("support@careercraft.ai", contact_html)
        for field_id in (
            'id="contact-full-name"',
            'id="contact-email"',
            'id="contact-category"',
            'id="contact-subject"',
            'id="contact-message"',
            'id="contact-website-url"',
            'id="contact-submit"',
        ):
            self.assertIn(field_id, contact_html)
        for category in (
            "General Enquiries",
            "Technical Support",
            "Bug Reports",
            "Feature Suggestions",
            "Account Assistance",
            "Partnerships",
        ):
            self.assertIn(category, contact_html)

        full_nav_pages = (
            "features.html",
            "how-it-works.html",
            "about.html",
            "contact.html",
            "free-access.html",
            "privacy.html",
            "terms.html",
            "login.html",
            "register.html",
            "forgot-password.html",
            "reset-password.html",
            "verify-email.html",
            "auth-callback.html",
        )
        for page in full_nav_pages:
            src = _read(page)
            nav_match = re.search(r'<nav class="primary-nav"[^>]*>(.*?)</nav>', src, re.DOTALL)
            drawer_match = re.search(r'<nav class="mobile-nav-list"[^>]*>(.*?)</nav>', src, re.DOTALL)
            self.assertIsNotNone(nav_match, f"{page} missing primary-nav")
            self.assertIsNotNone(drawer_match, f"{page} missing mobile-nav-list")
            self.assertIn('href="/about"', nav_match.group(1), f"{page} desktop nav missing /about")
            self.assertIn('href="/contact"', nav_match.group(1), f"{page} desktop nav missing /contact")
            self.assertIn('href="/about"', drawer_match.group(1), f"{page} mobile nav missing /about")
            self.assertIn('href="/contact"', drawer_match.group(1), f"{page} mobile nav missing /contact")

        footer_pages = (
            "index.html",
            "features.html",
            "how-it-works.html",
            "about.html",
            "contact.html",
            "free-access.html",
            "privacy.html",
            "terms.html",
        )
        for page in footer_pages:
            src = _read(page)
            footer_match = re.search(r'<nav class="footer-nav"[^>]*>(.*?)</nav>', src, re.DOTALL)
            self.assertIsNotNone(footer_match, f"{page} missing footer-nav")
            self.assertIn('href="/about"', footer_match.group(1), f"{page} footer missing /about")
            self.assertIn('href="/contact"', footer_match.group(1), f"{page} footer missing /contact")
            self.assertNotIn("/about#contact", src, f"{page} still links to /about#contact")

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

    def test_success_stories_and_floating_support_integration(self) -> None:
        html = _read("index.html")
        stories_pos = html.find('id="success-stories"')
        cta_pos = html.find("cta-band")
        footer_pos = html.find('<footer class="site-footer')
        self.assertGreater(stories_pos, 0)
        self.assertGreater(cta_pos, stories_pos, "Success Stories must appear before Final CTA Band")
        self.assertGreater(footer_pos, cta_pos)

        self.assertIn("Real People. Real Career Progress.", html)
        self.assertIn(
            "Discover how CareerCraft AI helps job seekers approach their next opportunity with confidence.",
            html,
        )
        self.assertIn("Illustrative Experience", html)
        self.assertIn("Chidinma Okafor", html)
        self.assertIn("Graduate Job Seeker", html)
        self.assertIn("AI CV Tailoring", html)
        self.assertIn("Daniel Adeyemi", html)
        self.assertIn("Technology Professional", html)
        self.assertIn("AI Cover Letter Generator", html)
        self.assertIn("Aisha Mohammed", html)
        self.assertIn("Early-Career Professional", html)
        self.assertIn("AI Interview Preparation", html)

        for removed in (
            "No verified success stories published yet",
            "Share Your Success Story",
            "story-modal",
            "story-form",
            "story-consent-testimonial",
            "/js/testimonials.js",
        ):
            self.assertNotIn(removed, html)

        support_js = _read("js/support-widget.js")
        for expected in (
            "CareerCraft Support",
            "Hi there! How can we help you today?",
            "Frequently Asked Questions",
            "Contact Support",
            "Report an Issue",
            "Share Feedback",
            "/api/contact",
        ):
            self.assertIn(expected, support_js)
        self.assertNotIn("Live Agent", support_js)

        self.assertIn("initSupportWidget", _read("js/utils.js"))
        self.assertIn("initSupportWidget", _read("js/workspace-shell.js"))


if __name__ == "__main__":
    unittest.main()
