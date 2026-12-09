"""Tests for CV Hyperlink Extraction, Normalization, Grounding, Placement, and Clickable Exports."""

from __future__ import annotations

import io
import os
import sys
import unittest
import zipfile

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from services.grounding_service import verify_document_grounding
from services.link_service import (
    LinkValidationError,
    attach_confirmed_links_to_structured_content,
    build_header_contact_links,
    build_pdf_anchor_markup,
    canonical_url_key,
    classify_link_category,
    clean_link_list,
    deduplicate_link_records,
    extract_docx_links_from_xml_parts,
    extract_plain_text_urls_from_lines,
    normalize_url_candidate,
    reconcile_cv_parsed_links,
    sanitize_document_structured_content,
)
from utils.validators import is_safe_http_url, sanitize_external_url, sanitize_mailto_url

try:
    from utils.errors import ValidationError
except ImportError:
    ValidationError = LinkValidationError  # type: ignore[misc,assignment]

try:
    import docx
    import fitz
    from services.cv_parser_service import extract_text_from_cv, parse_cv_text_with_gemini
    from services.document_export_service import render_document_docx, render_document_pdf

    BINARY_DEPS_AVAILABLE = True
except ImportError:
    BINARY_DEPS_AVAILABLE = False


class TestUrlSanitizationAndNormalization(unittest.TestCase):
    def test_blocks_unsafe_schemes_and_normalizes_safe_urls(self) -> None:
        self.assertIsNone(sanitize_external_url("javascript:alert(1)"))
        self.assertIsNone(sanitize_external_url("data:text/html,<script>1</script>"))
        self.assertIsNone(sanitize_external_url("file:///etc/passwd"))
        self.assertIsNone(sanitize_external_url("vbscript:msgbox(1)"))
        self.assertIsNone(sanitize_external_url("https://example.com/\ninjected"))
        self.assertFalse(is_safe_http_url("javascript:alert(1)"))
        self.assertTrue(is_safe_http_url("https://github.com/octocat/repo?tab=readme"))

        self.assertEqual(
            normalize_url_candidate("linkedin.com/in/ada-lovelace,"),
            "https://linkedin.com/in/ada-lovelace",
        )
        self.assertEqual(
            normalize_url_candidate("www.portfolio.example/work."),
            "https://www.portfolio.example/work",
        )
        # Preserve Wikipedia-style balanced parentheses while trimming unmatched prose closing paren
        self.assertEqual(
            normalize_url_candidate("(https://en.wikipedia.org/wiki/Python_(programming_language))".lstrip("(")),
            "https://en.wikipedia.org/wiki/Python_(programming_language)",
        )
        # Do not misclassify technology names as domain URLs
        self.assertIsNone(normalize_url_candidate("Next.js"))
        self.assertIsNone(normalize_url_candidate("Node.js"))
        self.assertIsNone(normalize_url_candidate("ada@example.com"))

        self.assertEqual(sanitize_mailto_url("ada@example.com"), "mailto:ada@example.com")
        self.assertIsNone(sanitize_mailto_url("ada@example.com?subject=evil"))
        self.assertIsNone(sanitize_mailto_url("not-an-email"))

    def test_wrapped_line_url_reconstruction_and_deduplication(self) -> None:
        lines = [
            "Ada Lovelace",
            "GitHub: https://github.com/ada-lovelace/",
            "analytical-engine-cli",
            "Projects",
            "Built Analytical Engine CLI (https://github.com/ada-lovelace/analytical-engine-cli)",
            "Live Demo: https://engine.example.com/demo",
        ]
        extracted = extract_plain_text_urls_from_lines(lines, initial_section="header", page_number=1)
        urls = [item["url"] for item in extracted]
        self.assertIn("https://github.com/ada-lovelace/analytical-engine-cli", urls)
        self.assertIn("https://engine.example.com/demo", urls)
        # Deduplication collapses duplicate identical URLs while keeping distinct demo vs repo URLs
        self.assertEqual(len(urls), 2)

        self.assertEqual(
            classify_link_category("GitHub", "https://github.com/ada", "header"),
            "github_profile",
        )
        self.assertEqual(
            classify_link_category("Repository", "https://github.com/ada/repo", "projects"),
            "project_repository",
        )
        self.assertEqual(
            classify_link_category("Verify Credential", "https://www.credly.com/badges/abc", "certifications"),
            "credential_verification",
        )

    def test_clean_link_list_strict_validation(self) -> None:
        with self.assertRaises(ValidationError):
            clean_link_list([{"label": "Bad", "url": "javascript:alert(1)"}], strict=True)

        cleaned = clean_link_list(
            [
                {"label": "GitHub", "url": "https://github.com/ada"},
                {"label": "GitHub", "url": "https://www.github.com/ada/"},
                {"label": "Portfolio", "url": "https://ada.dev"},
            ],
            default_section="header",
            strict=True,
        )
        self.assertEqual(len(cleaned), 2)
        self.assertEqual(canonical_url_key(cleaned[0]["url"]), "github.com/ada")


class TestDocxXmlAndPdfMarkupPureHelpers(unittest.TestCase):
    def test_extracts_docx_hyperlinks_fields_and_header_footer_links(self) -> None:
        doc_xml = b"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <w:body>
            <w:p><w:r><w:t>Projects</w:t></w:r></w:p>
            <w:p>
              <w:r><w:t>CareerCraft Engine - </w:t></w:r>
              <w:hyperlink r:id="rId10">
                <w:r><w:t>GitHub Repository</w:t></w:r>
              </w:hyperlink>
            </w:p>
            <w:p>
              <w:r><w:fldChar w:fldCharType="begin"/></w:r>
              <w:r><w:instrText> HYPERLINK "https://app.example.com/demo" </w:instrText></w:r>
              <w:r><w:fldChar w:fldCharType="separate"/></w:r>
              <w:r><w:t>Live Demo</w:t></w:r>
              <w:r><w:fldChar w:fldCharType="end"/></w:r>
            </w:p>
          </w:body>
        </w:document>"""

        header_xml = b"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
               xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <w:p>
            <w:hyperlink r:id="rId2">
              <w:r><w:t>LinkedIn</w:t></w:r>
            </w:hyperlink>
          </w:p>
        </w:hdr>"""

        links, lines = extract_docx_links_from_xml_parts(
            [
                ("document", doc_xml, {"rId10": "https://github.com/ada/careercraft-engine"}),
                ("header", header_xml, {"rId2": "https://www.linkedin.com/in/ada-lovelace"}),
            ]
        )
        by_url = {item["url"]: item for item in links}
        self.assertIn("https://github.com/ada/careercraft-engine", by_url)
        self.assertEqual(by_url["https://github.com/ada/careercraft-engine"]["label"], "GitHub Repository")
        self.assertEqual(by_url["https://github.com/ada/careercraft-engine"]["section"], "projects")

        self.assertIn("https://app.example.com/demo", by_url)
        self.assertEqual(by_url["https://app.example.com/demo"]["label"], "Live Demo")

        self.assertIn("https://www.linkedin.com/in/ada-lovelace", by_url)
        self.assertEqual(by_url["https://www.linkedin.com/in/ada-lovelace"]["section"], "header")
        self.assertTrue(any("CareerCraft Engine" in line for line in lines))

    def test_reconciliation_prevents_fabricated_urls_and_associates_records(self) -> None:
        extracted = [
            {
                "id": "lnk_1",
                "label": "LinkedIn",
                "url": "https://www.linkedin.com/in/ada-lovelace",
                "category": "linkedin",
                "section": "header",
                "context": "Ada Lovelace | LinkedIn",
                "confidence": 0.98,
            },
            {
                "id": "lnk_2",
                "label": "Verify Credential",
                "url": "https://www.credly.com/badges/aws-arch",
                "category": "credential_verification",
                "section": "certifications",
                "context": "AWS Solutions Architect - Credly",
                "confidence": 0.98,
            },
            {
                "id": "lnk_3",
                "label": "Live Demo",
                "url": "https://weather.example.com",
                "category": "project_demo",
                "section": "projects",
                "context": "Weather Forecaster Live Demo",
                "confidence": 0.95,
            },
        ]
        # Simulated Gemini output attempting to hallucinate a fake URL alongside real ones
        ai_parsed = {
            "personal_details": {
                "full_name": "Ada Lovelace",
                "portfolio_url": "https://invented-by-ai.example.com",
                "professional_links": [{"label": "LinkedIn", "url": "https://www.linkedin.com/in/ada-lovelace"}],
            },
            "projects": [
                {
                    "project_title": "Weather Forecaster",
                    "description": "Forecasts weather.",
                    "project_url": "https://fake-repo.example.com/nope",
                    "links": [],
                }
            ],
            "certifications": [
                {
                    "certification_name": "AWS Solutions Architect",
                    "issuing_organisation": "AWS",
                    "credential_url": "",
                    "links": [],
                }
            ],
            "experience": [],
            "education": [],
        }

        reconciled = reconcile_cv_parsed_links(ai_parsed, extracted, raw_text="Ada Lovelace")
        # Hallucinated URLs must be stripped
        self.assertEqual(reconciled["personal_details"]["portfolio_url"], "")
        self.assertNotIn("fake-repo.example.com", str(reconciled["projects"][0]))
        # Deterministic backfill assigns matched grounded links cleanly
        self.assertEqual(reconciled["projects"][0]["project_url"], "https://weather.example.com")
        self.assertEqual(reconciled["certifications"][0]["credential_url"], "https://www.credly.com/badges/aws-arch")
        self.assertEqual(reconciled["personal_details"]["professional_links"][0]["url"], "https://www.linkedin.com/in/ada-lovelace")

    def test_post_generation_link_placement_and_grounding(self) -> None:
        profile_bundle = {
            "profile": {
                "full_name": "Ada Lovelace",
                "email": "ada@example.com",
                "portfolio_url": "https://ada.dev",
                "professional_links": [
                    {"label": "LinkedIn", "url": "https://linkedin.com/in/ada"},
                    {"label": "GitHub", "url": "https://github.com/ada"},
                ],
            },
            "experience": [
                {
                    "id": "exp-1",
                    "employer": "Analytical Engines",
                    "job_title": "Backend Engineer",
                    "start_date": "2022-01-01",
                    "responsibilities": ["Built Python APIs."],
                    "achievements": [],
                    "links": [{"label": "Company Engineering Blog", "url": "https://engines.example.com/blog/2024"}],
                }
            ],
            "education": [],
            "skills": [{"skill_name": "Python", "skill_category": "technical"}],
            "projects": [
                {
                    "id": "proj-1",
                    "project_title": "Invoice Parser",
                    "description": "PDF extractor",
                    "project_url": "https://github.com/ada/invoice-parser",
                    "links": [
                        {"label": "GitHub Repository", "url": "https://github.com/ada/invoice-parser"},
                        {"label": "Live Demo", "url": "https://invoice.ada.dev"},
                    ],
                },
                {
                    "id": "proj-2",
                    "project_title": "Excluded Toy App",
                    "description": "Not selected for this CV",
                    "project_url": "https://github.com/ada/excluded-app",
                    "links": [{"label": "GitHub", "url": "https://github.com/ada/excluded-app"}],
                },
            ],
            "certifications": [
                {
                    "id": "cert-1",
                    "certification_name": "GCP Associate",
                    "issuing_organisation": "Google",
                    "credential_url": "https://credly.com/badges/gcp-123",
                    "links": [],
                }
            ],
        }

        ai_doc = {
            "header": {
                "full_name": "Ada Lovelace",
                "email": "ada@example.com",
                "links": [
                    # Attempt to slip project link or unconfirmed link into header -> should be stripped from header!
                    {"label": "Project Leak", "url": "https://github.com/ada/invoice-parser"},
                    {"label": "Fake", "url": "https://hallucinated.example.com"},
                ],
            },
            "summary": "Backend engineer.",
            "sections": [
                {
                    "heading": "Selected Projects",
                    "entries": [
                        {
                            "record_id": "proj-1",
                            "title": "Invoice Parser",
                            "meta": "Python",
                            "description": "PDF extractor",
                            "bullets": [],
                            "links": [],
                        }
                    ],
                },
                {
                    "heading": "Certifications",
                    "entries": [
                        {
                            "title": "GCP Associate",
                            "meta": "Google",
                            "description": "",
                            "bullets": [],
                            "links": [],
                        }
                    ],
                },
                {
                    "heading": "Work Experience",
                    "entries": [
                        {
                            "title": "Backend Engineer",
                            "meta": "Analytical Engines (2022)",
                            "description": "Built Python APIs.",
                            "bullets": [],
                            "links": [],
                        }
                    ],
                },
            ],
            "paragraphs": [],
            "closing": "",
        }

        merged = attach_confirmed_links_to_structured_content(ai_doc, profile_bundle)
        header_urls = [l["url"] for l in merged["header"]["links"]]
        self.assertEqual(header_urls, ["https://linkedin.com/in/ada", "https://github.com/ada", "https://ada.dev"])
        self.assertNotIn("https://github.com/ada/invoice-parser", header_urls)

        proj_urls = [l["url"] for l in merged["sections"][0]["entries"][0]["links"]]
        self.assertEqual(proj_urls, ["https://github.com/ada/invoice-parser", "https://invoice.ada.dev"])
        # Excluded project's link must NOT appear anywhere in generated document
        self.assertNotIn("excluded-app", str(merged))

        cert_urls = [l["url"] for l in merged["sections"][1]["entries"][0]["links"]]
        self.assertEqual(cert_urls, ["https://credly.com/badges/gcp-123"])

        exp_urls = [l["url"] for l in merged["sections"][2]["entries"][0]["links"]]
        self.assertEqual(exp_urls, ["https://engines.example.com/blog/2024"])

        # Grounding verification passes cleanly
        grounding = verify_document_grounding(
            structured_content=merged,
            doc_type="cv",
            profile_bundle=profile_bundle,
        )
        self.assertEqual(grounding["verification_status"], "verified")

    def test_pdf_anchor_markup_escaping_and_doc_sanitization(self) -> None:
        markup = build_pdf_anchor_markup("Docs & API", "https://example.com/docs?a=1&b=2")
        self.assertEqual(
            markup,
            '<a href="https://example.com/docs?a=1&amp;b=2" color="#1D4ED8"><u>Docs &amp; API</u></a>',
        )
        # Disallowed javascript scheme degrades safely to plain escaped text
        unsafe_markup = build_pdf_anchor_markup("Click", "javascript:alert(1)")
        self.assertEqual(unsafe_markup, "Click")

        mailto_markup = build_pdf_anchor_markup("ada@example.com", "mailto:ada@example.com", allow_mailto=True)
        self.assertIn('href="mailto:ada@example.com"', mailto_markup)

        with self.assertRaises(ValidationError):
            sanitize_document_structured_content(
                {"header": {"links": [{"label": "Bad", "url": "javascript:alert(1)"}]}, "sections": []},
                strict=True,
            )


@unittest.skipUnless(BINARY_DEPS_AVAILABLE, "PyMuPDF/ReportLab/python-docx not installed in current Python runtime")
class TestBinaryPdfAndDocxRoundTripHyperlinks(unittest.TestCase):
    def test_pdf_export_embeds_clickable_uri_annotations_and_extracts_back(self) -> None:
        doc_payload = {
            "document_title": "Ada Lovelace CV",
            "template": "modern_minimalist",
            "structured_content": {
                "header": {
                    "full_name": "Ada Lovelace",
                    "headline": "Software Engineer",
                    "email": "ada@example.com",
                    "portfolio_url": "https://ada.dev",
                    "links": [{"label": "LinkedIn", "url": "https://www.linkedin.com/in/ada-lovelace"}],
                },
                "summary": "Python systems developer.",
                "sections": [
                    {
                        "heading": "Projects",
                        "entries": [
                            {
                                "title": "CareerCraft Engine",
                                "meta": "2025",
                                "description": "Built structured export service.",
                                "bullets": ["Implemented clickable PDF annotations."],
                                "links": [{"label": "GitHub Repository", "url": "https://github.com/ada/careercraft"}],
                            }
                        ],
                    }
                ],
                "paragraphs": [],
                "closing": "",
            },
        }
        pdf_bytes = render_document_pdf(doc_payload)
        self.assertTrue(pdf_bytes.startswith(b"%PDF-"))
        pdf_doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        try:
            uris = []
            for page in pdf_doc:
                for lnk in page.get_links():
                    if lnk.get("uri"):
                        uris.append(lnk["uri"])
            self.assertIn("mailto:ada@example.com", uris)
            self.assertIn("https://www.linkedin.com/in/ada-lovelace", uris)
            self.assertIn("https://ada.dev", uris)
            self.assertIn("https://github.com/ada/careercraft", uris)
        finally:
            pdf_doc.close()

        extracted = extract_text_from_cv(pdf_bytes, "application/pdf")
        self.assertTrue(extracted["readable"])
        extracted_urls = [item["url"] for item in extracted["links"]]
        self.assertIn("https://www.linkedin.com/in/ada-lovelace", extracted_urls)
        self.assertIn("https://github.com/ada/careercraft", extracted_urls)

        docx_bytes = render_document_docx(doc_payload)
        self.assertTrue(docx_bytes.startswith(b"PK\x03\x04"))
        with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
            rels_xml = zf.read("word/_rels/document.xml.rels").decode("utf-8")
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn("mailto:ada@example.com", rels_xml)
            self.assertIn("https://www.linkedin.com/in/ada-lovelace", rels_xml)
            self.assertIn("https://github.com/ada/careercraft", rels_xml)
            self.assertIn("w:hyperlink", doc_xml)

        docx_extracted = extract_text_from_cv(
            docx_bytes,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        self.assertTrue(docx_extracted["readable"])
        docx_urls = [item["url"] for item in docx_extracted["links"]]
        self.assertIn("https://www.linkedin.com/in/ada-lovelace", docx_urls)
        self.assertIn("https://github.com/ada/careercraft", docx_urls)


if __name__ == "__main__":
    unittest.main()
