"""Real Binary PDF (ReportLab) & DOCX (python-docx) Document Export Service with Genuine Clickable Hyperlinks."""

from __future__ import annotations

import io
from typing import Any

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from reportlab.lib import colors
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import HRFlowable, KeepTogether, Paragraph, SimpleDocTemplate, Spacer

from services.link_service import (
    build_header_contact_links,
    build_pdf_anchor_markup,
    clean_link_list,
    validate_export_href,
)

TEMPLATE_STYLES = {
    "classic_professional": {
        "primary_hex": "#0F172A",
        "accent_hex": "#0F172A",
        "link_hex": "#1D4ED8",
        "pdf_font": "Times-Roman",
        "pdf_bold": "Times-Bold",
        "docx_font": "Georgia",
        "rgb": (15, 23, 42),
        "link_rgb": (29, 78, 216),
    },
    "modern_minimalist": {
        "primary_hex": "#0F172A",
        "accent_hex": "#2563EB",
        "link_hex": "#2563EB",
        "pdf_font": "Helvetica",
        "pdf_bold": "Helvetica-Bold",
        "docx_font": "Calibri",
        "rgb": (37, 99, 235),
        "link_rgb": (37, 99, 235),
    },
    "technical_engineering": {
        "primary_hex": "#0F172A",
        "accent_hex": "#1D4ED8",
        "link_hex": "#1D4ED8",
        "pdf_font": "Helvetica",
        "pdf_bold": "Helvetica-Bold",
        "docx_font": "Consolas",
        "rgb": (29, 78, 216),
        "link_rgb": (29, 78, 216),
    },
    "graduate_entry_level": {
        "primary_hex": "#1E293B",
        "accent_hex": "#334155",
        "link_hex": "#1D4ED8",
        "pdf_font": "Helvetica",
        "pdf_bold": "Helvetica-Bold",
        "docx_font": "Arial",
        "rgb": (30, 41, 59),
        "link_rgb": (29, 78, 216),
    },
}

_WINANSI_MAP = str.maketrans(
    {
        "\u2014": " - ",
        "\u2013": "-",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2026": "...",
        "\u00a0": " ",
        "\u2022": "*",
    }
)


def _normalize_pdf_text(text: Any) -> str:
    """Keep text crisp and safe for ReportLab Type1 built-in fonts without broken glyphs."""
    cleaned = str(text or "").translate(_WINANSI_MAP)
    return cleaned.encode("latin-1", "replace").decode("latin-1")


def _escape_rl(text: Any) -> str:
    return (
        _normalize_pdf_text(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def _add_docx_bottom_border(paragraph, color_hex: str) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "8")
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color_hex.lstrip("#"))
    p_bdr.append(bottom)
    p_pr.append(p_bdr)


def _append_docx_hyperlink(
    paragraph: Any,
    display_text: str,
    url: str,
    *,
    font_name: str,
    font_size_pt: float,
    link_rgb: tuple[int, int, int],
    allow_mailto: bool = False,
) -> bool:
    """Append a real clickable WordprocessingML <w:hyperlink r:id='...'> element to a python-docx paragraph."""
    safe_href = validate_export_href(url, allow_mailto=allow_mailto)
    label = str(display_text or "").strip() or (safe_href or "")
    if not safe_href or not label:
        if label:
            run = paragraph.add_run(label)
            run.font.name = font_name
            run.font.size = Pt(font_size_pt)
        return False

    r_id = paragraph.part.relate_to(safe_href, RT.HYPERLINK, is_external=True)
    hyperlink = OxmlElement("w:hyperlink")
    hyperlink.set(qn("r:id"), r_id)
    hyperlink.set(qn("w:history"), "1")

    run_el = OxmlElement("w:r")
    r_pr = OxmlElement("w:rPr")

    r_fonts = OxmlElement("w:rFonts")
    r_fonts.set(qn("w:ascii"), font_name)
    r_fonts.set(qn("w:hAnsi"), font_name)
    r_pr.append(r_fonts)

    hex_str = f"{link_rgb[0]:02X}{link_rgb[1]:02X}{link_rgb[2]:02X}"
    color_el = OxmlElement("w:color")
    color_el.set(qn("w:val"), hex_str)
    r_pr.append(color_el)

    u_el = OxmlElement("w:u")
    u_el.set(qn("w:val"), "single")
    r_pr.append(u_el)

    half_pts = str(int(round(font_size_pt * 2)))
    sz_el = OxmlElement("w:sz")
    sz_el.set(qn("w:val"), half_pts)
    sz_cs_el = OxmlElement("w:szCs")
    sz_cs_el.set(qn("w:val"), half_pts)
    r_pr.append(sz_el)
    r_pr.append(sz_cs_el)

    t_el = OxmlElement("w:t")
    t_el.text = label

    run_el.append(r_pr)
    run_el.append(t_el)
    hyperlink.append(run_el)
    paragraph._p.append(hyperlink)
    return True


def _resolved_header_links(header: dict[str, Any]) -> list[dict[str, Any]]:
    profile_like = {
        "portfolio_url": header.get("portfolio_url") or "",
        "professional_links": header.get("links") or [],
    }
    return build_header_contact_links(profile_like)


def _render_pdf_links_line(links: list[dict[str, Any]], style: Any, link_hex: str) -> Paragraph | None:
    parts: list[str] = []
    for lnk in clean_link_list(links, max_items=10, strict=False):
        label = _normalize_pdf_text(lnk["label"])
        parts.append(build_pdf_anchor_markup(label, lnk["url"], color_hex=link_hex, underline=True))
    if not parts:
        return None
    return Paragraph("  |  ".join(parts), style)


def render_document_pdf(document: dict[str, Any]) -> bytes:
    """Render structured document content as a genuine binary PDF with clickable hyperlinks using ReportLab."""
    template = document.get("template") or "classic_professional"
    style_cfg = TEMPLATE_STYLES.get(template, TEMPLATE_STYLES["classic_professional"])
    content = document.get("structured_content") or {}
    link_hex = style_cfg["link_hex"]

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=LETTER,
        leftMargin=0.72 * inch,
        rightMargin=0.72 * inch,
        topMargin=0.68 * inch,
        bottomMargin=0.68 * inch,
        title=_normalize_pdf_text(document.get("document_title") or "CareerCraft Document"),
    )

    base = getSampleStyleSheet()
    accent_color = colors.HexColor(style_cfg["accent_hex"])
    navy_color = colors.HexColor("#0F172A")
    muted_color = colors.HexColor("#475569")

    title_style = ParagraphStyle(
        "CCTitle",
        parent=base["Heading1"],
        fontName=style_cfg["pdf_bold"],
        fontSize=17,
        leading=21,
        textColor=accent_color,
        spaceAfter=4,
    )
    subtitle_style = ParagraphStyle(
        "CCSub",
        parent=base["Normal"],
        fontName=style_cfg["pdf_font"],
        fontSize=9.5,
        leading=13.5,
        textColor=muted_color,
        spaceAfter=8,
    )
    section_heading = ParagraphStyle(
        "CCSection",
        parent=base["Heading2"],
        fontName=style_cfg["pdf_bold"],
        fontSize=11,
        leading=14,
        textColor=navy_color,
        spaceBefore=10,
        spaceAfter=4,
        keepWithNext=True,
    )
    item_heading = ParagraphStyle(
        "CCItem",
        parent=base["Normal"],
        fontName=style_cfg["pdf_bold"],
        fontSize=10,
        leading=13.5,
        textColor=navy_color,
        spaceBefore=4,
        spaceAfter=2,
        keepWithNext=True,
    )
    body_style = ParagraphStyle(
        "CCBody",
        parent=base["Normal"],
        fontName=style_cfg["pdf_font"],
        fontSize=10,
        leading=14,
        textColor=colors.HexColor("#111827"),
        spaceAfter=4,
    )
    entry_link_style = ParagraphStyle(
        "CCEntryLink",
        parent=base["Normal"],
        fontName=style_cfg["pdf_font"],
        fontSize=9,
        leading=12.5,
        textColor=colors.HexColor(link_hex),
        spaceAfter=3,
    )
    bullet_style = ParagraphStyle(
        "CCBullet",
        parent=body_style,
        leftIndent=14,
        firstLineIndent=-8,
        spaceAfter=2,
    )

    story: list[Any] = []

    header = content.get("header") or {}
    heading_text = str(header.get("full_name") or document.get("document_title") or "Document").strip()
    story.append(Paragraph(_escape_rl(heading_text), title_style))

    contact_markup_parts: list[str] = []
    headline = str(header.get("headline") or header.get("professional_title") or "").strip()
    if headline:
        contact_markup_parts.append(_escape_rl(headline))
    email = str(header.get("email") or "").strip()
    if email:
        contact_markup_parts.append(
            build_pdf_anchor_markup(
                _normalize_pdf_text(email),
                f"mailto:{email}",
                color_hex=link_hex,
                underline=True,
                allow_mailto=True,
            )
        )
    phone = str(header.get("phone") or "").strip()
    if phone:
        contact_markup_parts.append(_escape_rl(phone))
    location = str(header.get("location") or "").strip()
    if location:
        contact_markup_parts.append(_escape_rl(location))

    for h_lnk in _resolved_header_links(header):
        contact_markup_parts.append(
            build_pdf_anchor_markup(
                _normalize_pdf_text(h_lnk["label"]),
                h_lnk["url"],
                color_hex=link_hex,
                underline=True,
            )
        )

    if contact_markup_parts:
        story.append(Paragraph("  |  ".join(contact_markup_parts), subtitle_style))

    story.append(HRFlowable(width="100%", thickness=1.2, color=accent_color, spaceAfter=8))

    if content.get("summary"):
        story.append(Paragraph("PROFESSIONAL SUMMARY", section_heading))
        story.append(Paragraph(_escape_rl(content["summary"]).replace("\n", "<br/>"), body_style))

    sections = content.get("sections") or []
    for sec in sections:
        sec_title = str(sec.get("heading") or "").strip()
        if sec_title:
            story.append(Paragraph(_escape_rl(sec_title.upper()), section_heading))

        if sec.get("body"):
            for para in str(sec["body"]).split("\n\n"):
                cleaned = para.strip()
                if cleaned:
                    story.append(Paragraph(_escape_rl(cleaned).replace("\n", "<br/>"), body_style))

        sec_links_p = _render_pdf_links_line(sec.get("links") or [], entry_link_style, link_hex)
        if sec_links_p is not None:
            story.append(sec_links_p)

        for entry in sec.get("entries") or []:
            entry_flow: list[Any] = []
            line_title = str(entry.get("title") or "").strip()
            line_meta = str(entry.get("meta") or "").strip()
            combined = f"{line_title} - {line_meta}" if line_title and line_meta else (line_title or line_meta)
            if combined:
                entry_flow.append(Paragraph(_escape_rl(combined), item_heading))
            entry_links_p = _render_pdf_links_line(entry.get("links") or [], entry_link_style, link_hex)
            if entry_links_p is not None:
                entry_flow.append(entry_links_p)
            if entry.get("description"):
                entry_flow.append(Paragraph(_escape_rl(entry["description"]).replace("\n", "<br/>"), body_style))
            bullets = [str(b or "").strip() for b in (entry.get("bullets") or []) if str(b or "").strip()]
            if bullets:
                entry_flow.append(Paragraph(f"* {_escape_rl(bullets[0])}", bullet_style))
            if entry_flow:
                story.append(KeepTogether(entry_flow))
            for b_txt in bullets[1:]:
                story.append(Paragraph(f"* {_escape_rl(b_txt)}", bullet_style))

        for bullet in sec.get("bullets") or []:
            b_txt = str(bullet or "").strip()
            if b_txt:
                story.append(Paragraph(f"* {_escape_rl(b_txt)}", bullet_style))

    for para in content.get("paragraphs") or []:
        p_txt = str(para or "").strip()
        if p_txt:
            story.append(Paragraph(_escape_rl(p_txt).replace("\n", "<br/>"), body_style))
            story.append(Spacer(1, 3))

    if content.get("closing"):
        story.append(Spacer(1, 6))
        story.append(Paragraph(_escape_rl(str(content["closing"])).replace("\n", "<br/>"), body_style))

    doc.build(story)
    return buf.getvalue()


def render_document_docx(document: dict[str, Any]) -> bytes:
    """Render structured document content as a genuine binary DOCX with clickable WordprocessingML hyperlinks."""
    template = document.get("template") or "classic_professional"
    style_cfg = TEMPLATE_STYLES.get(template, TEMPLATE_STYLES["classic_professional"])
    content = document.get("structured_content") or {}
    font_name = style_cfg["docx_font"]
    link_rgb = style_cfg["link_rgb"]

    word_doc = docx.Document()
    for sec in word_doc.sections:
        sec.top_margin = Inches(0.7)
        sec.bottom_margin = Inches(0.7)
        sec.left_margin = Inches(0.75)
        sec.right_margin = Inches(0.75)

    normal_style = word_doc.styles["Normal"]
    normal_style.font.name = font_name
    normal_style.font.size = Pt(10.5)

    accent_rgb = RGBColor(*style_cfg["rgb"])
    navy_rgb = RGBColor(15, 23, 42)
    muted_rgb = RGBColor(71, 85, 105)

    header = content.get("header") or {}
    heading_text = str(header.get("full_name") or document.get("document_title") or "Document").strip()
    title_p = word_doc.add_paragraph()
    title_p.alignment = WD_ALIGN_PARAGRAPH.LEFT
    title_run = title_p.add_run(heading_text)
    title_run.font.name = font_name
    title_run.bold = True
    title_run.font.size = Pt(17)
    title_run.font.color.rgb = accent_rgb

    def _add_separator(p: Any, size_pt: float) -> None:
        sep = p.add_run("  |  ")
        sep.font.name = font_name
        sep.font.size = Pt(size_pt)
        sep.font.color.rgb = muted_rgb

    def _add_muted_text(p: Any, text: str, size_pt: float) -> None:
        r = p.add_run(text)
        r.font.name = font_name
        r.font.size = Pt(size_pt)
        r.font.color.rgb = muted_rgb

    contact_tokens: list[tuple[str, str, str | None, bool]] = []
    headline = str(header.get("headline") or header.get("professional_title") or "").strip()
    if headline:
        contact_tokens.append(("text", headline, None, False))
    email = str(header.get("email") or "").strip()
    if email:
        contact_tokens.append(("link", email, f"mailto:{email}", True))
    phone = str(header.get("phone") or "").strip()
    if phone:
        contact_tokens.append(("text", phone, None, False))
    location = str(header.get("location") or "").strip()
    if location:
        contact_tokens.append(("text", location, None, False))
    for h_lnk in _resolved_header_links(header):
        contact_tokens.append(("link", h_lnk["label"], h_lnk["url"], False))

    if contact_tokens:
        sub_p = word_doc.add_paragraph()
        for idx, (kind, label, href, allow_mailto) in enumerate(contact_tokens):
            if idx > 0:
                _add_separator(sub_p, 9.5)
            if kind == "link" and href:
                _append_docx_hyperlink(
                    sub_p,
                    label,
                    href,
                    font_name=font_name,
                    font_size_pt=9.5,
                    link_rgb=link_rgb,
                    allow_mailto=allow_mailto,
                )
            else:
                _add_muted_text(sub_p, label, 9.5)
        _add_docx_bottom_border(sub_p, style_cfg["accent_hex"])
    else:
        _add_docx_bottom_border(title_p, style_cfg["accent_hex"])

    def add_section_heading(text: str) -> None:
        h = word_doc.add_paragraph()
        h.paragraph_format.keep_with_next = True
        hr = h.add_run(text.upper())
        hr.font.name = font_name
        hr.bold = True
        hr.font.size = Pt(11)
        hr.font.color.rgb = navy_rgb

    def add_body_para(text: str) -> None:
        p = word_doc.add_paragraph()
        r = p.add_run(text)
        r.font.name = font_name
        r.font.size = Pt(10.5)

    def add_links_para(links: list[dict[str, Any]]) -> None:
        cleaned = clean_link_list(links, max_items=10, strict=False)
        if not cleaned:
            return
        lp = word_doc.add_paragraph()
        lp.paragraph_format.space_before = Pt(0)
        lp.paragraph_format.space_after = Pt(3)
        for idx, lnk in enumerate(cleaned):
            if idx > 0:
                _add_separator(lp, 9.5)
            _append_docx_hyperlink(
                lp,
                lnk["label"],
                lnk["url"],
                font_name=font_name,
                font_size_pt=9.5,
                link_rgb=link_rgb,
                allow_mailto=False,
            )

    if content.get("summary"):
        add_section_heading("PROFESSIONAL SUMMARY")
        add_body_para(str(content["summary"]))

    for sec in content.get("sections") or []:
        sec_title = str(sec.get("heading") or "").strip()
        if sec_title:
            add_section_heading(sec_title)

        if sec.get("body"):
            for para in str(sec["body"]).split("\n\n"):
                if para.strip():
                    add_body_para(para.strip())

        add_links_para(sec.get("links") or [])

        for entry in sec.get("entries") or []:
            line_title = str(entry.get("title") or "").strip()
            line_meta = str(entry.get("meta") or "").strip()
            combined = f"{line_title} — {line_meta}" if line_title and line_meta else (line_title or line_meta)
            if combined:
                ep = word_doc.add_paragraph()
                ep.paragraph_format.keep_with_next = True
                er = ep.add_run(combined)
                er.font.name = font_name
                er.bold = True
                er.font.color.rgb = navy_rgb
            add_links_para(entry.get("links") or [])
            if entry.get("description"):
                add_body_para(str(entry["description"]))
            for bullet in entry.get("bullets") or []:
                b_txt = str(bullet or "").strip()
                if b_txt:
                    bp = word_doc.add_paragraph(style="List Bullet")
                    br = bp.add_run(b_txt)
                    br.font.name = font_name

        for bullet in sec.get("bullets") or []:
            b_txt = str(bullet or "").strip()
            if b_txt:
                bp = word_doc.add_paragraph(style="List Bullet")
                br = bp.add_run(b_txt)
                br.font.name = font_name

    for para in content.get("paragraphs") or []:
        if str(para or "").strip():
            add_body_para(str(para).strip())

    if content.get("closing"):
        add_body_para(str(content["closing"]))

    out = io.BytesIO()
    word_doc.save(out)
    return out.getvalue()
