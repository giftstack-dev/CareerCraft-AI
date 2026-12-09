"""Canonical Hyperlink Extraction, Normalization, Classification, Reconciliation & XML Helpers."""

from __future__ import annotations

import hashlib
import re
import xml.etree.ElementTree as ET
from typing import Any
from urllib.parse import urlparse

from utils.validators import sanitize_external_url, sanitize_mailto_url


class LinkValidationError(ValueError):
    """Fallback validation exception when Flask runtime is not installed."""


def _validation_error(message: str) -> Exception:
    try:
        from utils.errors import ValidationError

        return ValidationError(message)
    except ImportError:
        return LinkValidationError(message)

VALID_LINK_CATEGORIES: tuple[str, ...] = (
    "linkedin",
    "github_profile",
    "portfolio",
    "professional_website",
    "project_repository",
    "project_demo",
    "project_documentation",
    "credential_verification",
    "publication",
    "professional_reference",
    "other",
)

VALID_CV_SECTIONS: tuple[str, ...] = (
    "header",
    "summary",
    "experience",
    "education",
    "skills",
    "projects",
    "certifications",
    "publications",
    "other",
)

HEADER_PROFILE_CATEGORIES = {
    "linkedin",
    "github_profile",
    "portfolio",
    "professional_website",
}

_ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\ufeff\xad]")
_DISALLOWED_SCHEME_RE = re.compile(r"^\s*(javascript|data|file|vbscript|about|blob)\s*:", re.IGNORECASE)
_PLAIN_HTTP_URL_RE = re.compile(r"https?://[^\s<>'\"{}|\\^`\[\]]+", re.IGNORECASE)
_CONSERVATIVE_DOMAIN_URL_RE = re.compile(
    r"(?<![A-Za-z0-9@._/-])"
    r"((?:www\."
    r"|(?:[a-z0-9-]+\.)?linkedin\.com/(?:in|pub|company)/"
    r"|github\.com/"
    r"|gitlab\.com/"
    r"|bitbucket\.org/"
    r"|credly\.com/"
    r"|kaggle\.com/"
    r"|behance\.net/"
    r"|dribbble\.com/"
    r"|orcid\.org/"
    r"|huggingface\.co/"
    r"|dev\.to/"
    r"|medium\.com/@"
    r"|coursera\.org/verify/"
    r"|credential\.net/"
    r")"
    r"[^\s<>'\"{}|\\^`\[\]]+)",
    re.IGNORECASE,
)

_HEADING_MAP: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^(summary|professional summary|profile|about me|career objective|objective)\b", re.I), "summary"),
    (re.compile(r"^(work experience|professional experience|experience|employment|career history|employment history)\b", re.I), "experience"),
    (re.compile(r"^(education|academic background|qualifications|academic history)\b", re.I), "education"),
    (re.compile(r"^(skills|technical skills|core competencies|competencies|technologies)\b", re.I), "skills"),
    (re.compile(r"^(projects|selected projects|key projects|personal projects|portfolio)\b", re.I), "projects"),
    (re.compile(r"^(certifications|licenses & certifications|licenses and certifications|certificates|credentials)\b", re.I), "certifications"),
    (re.compile(r"^(publications|papers|research|talks|patents)\b", re.I), "publications"),
]

_GENERIC_LABELS = {"link", "url", "website", "http", "https", "view", "click here", "here", ""}

_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _strip_trailing_url_punctuation(raw: str) -> str:
    """Trim trailing prose punctuation without stripping balanced parentheses or query chars."""
    text = raw.strip()
    while text and text[-1] in ",.;:!?'\"•|·":
        text = text[:-1]
    while text.endswith(")") and text.count(")") > text.count("("):
        text = text[:-1]
    while text.endswith("]") and text.count("]") > text.count("["):
        text = text[:-1]
    return text


def normalize_url_candidate(raw: Any) -> str | None:
    """Normalize and safely validate a candidate URL from CV text, annotations, or API payloads."""
    if not isinstance(raw, str):
        return None
    cleaned = _ZERO_WIDTH_RE.sub("", raw).strip()
    if not cleaned:
        return None
    if _DISALLOWED_SCHEME_RE.match(cleaned):
        return None
    # Reject email addresses or mailto: links (contact email is stored separately as email -> mailto:)
    if cleaned.lower().startswith("mailto:"):
        return None
    if "@" in cleaned and "://" not in cleaned:
        return None

    cleaned = _strip_trailing_url_punctuation(cleaned)
    if not cleaned:
        return None

    if "://" not in cleaned:
        lower = cleaned.lower()
        conservative_prefix = (
            lower.startswith("www.")
            or lower.startswith("linkedin.com/")
            or ".linkedin.com/" in lower.split("/")[0]
            or lower.startswith("github.com/")
            or lower.startswith("gitlab.com/")
            or lower.startswith("bitbucket.org/")
            or lower.startswith("credly.com/")
            or lower.startswith("coursera.org/")
            or lower.startswith("kaggle.com/")
            or lower.startswith("behance.net/")
            or lower.startswith("dribbble.com/")
            or lower.startswith("orcid.org/")
            or lower.startswith("huggingface.co/")
            or lower.startswith("dev.to/")
            or lower.startswith("medium.com/@")
            or lower.startswith("credential.net/")
        )
        if not conservative_prefix:
            return None
        cleaned = f"https://{cleaned}"

    return sanitize_external_url(cleaned)


def canonical_url_key(url: str) -> str:
    """Return a deduplication key preserving path/query while normalizing host case & trailing slash."""
    parsed = urlparse(url.strip())
    host = (parsed.netloc or "").lower()
    if host.startswith("www."):
        host = host[4:]
    path = parsed.path or ""
    if path != "/":
        path = path.rstrip("/")
    query = f"?{parsed.query}" if parsed.query else ""
    fragment = f"#{parsed.fragment}" if parsed.fragment else ""
    return f"{host}{path}{query}{fragment}"


def infer_section_from_heading(line_text: Any) -> str | None:
    """Detect if a short line is a standard CV section header and return canonical section name."""
    if not isinstance(line_text, str):
        return None
    cleaned = re.sub(r"[:\-–—_•|]+$", "", line_text.strip()).strip()
    if not cleaned or len(cleaned) > 55 or len(cleaned.split()) > 5:
        return None
    for pattern, section in _HEADING_MAP:
        if pattern.match(cleaned):
            return section
    return None


def default_label_for_category(category: str, url: str = "") -> str:
    """Generate a clean human-readable display label when anchor text is bare URL or missing."""
    lower_url = url.lower()
    if category == "linkedin" or "linkedin.com" in lower_url:
        return "LinkedIn"
    if category == "github_profile":
        return "GitHub"
    if category == "project_repository":
        if "gitlab.com" in lower_url:
            return "GitLab Repository"
        if "bitbucket.org" in lower_url:
            return "Bitbucket Repository"
        return "GitHub Repository" if "github.com" in lower_url else "Repository"
    if category == "project_demo":
        return "Live Demo"
    if category == "project_documentation":
        return "Documentation"
    if category == "credential_verification":
        return "Verify Credential"
    if category == "portfolio":
        return "Portfolio"
    if category == "professional_website":
        return "Website"
    if category == "publication":
        return "Publication"
    if category == "professional_reference":
        return "Reference"
    host = (urlparse(url).netloc or "").lower().removeprefix("www.")
    return host or "Link"


def _clean_label_text(label: Any, url: str, category: str) -> str:
    """Normalize display label; avoid ugly raw long URLs when clean anchor text is absent."""
    text = re.sub(r"\s+", " ", str(label or "")).strip()
    if not text:
        return default_label_for_category(category, url)
    lower = text.lower()
    if lower in _GENERIC_LABELS:
        return default_label_for_category(category, url)
    if lower.startswith("http://") or lower.startswith("https://") or lower.startswith("www."):
        # Preserve short branded labels like domain-only strings? Better to show human-readable default unless custom
        if len(text) > 36 or "/" in text.replace("://", ""):
            return default_label_for_category(category, url)
    return text[:80]


def classify_link_category(
    label: str = "",
    url: str = "",
    section: str = "other",
    context: str = "",
) -> str:
    """Classify a link into one of the canonical career link categories."""
    parsed = urlparse(url)
    host = (parsed.netloc or "").lower().removeprefix("www.")
    path_parts = [p for p in (parsed.path or "").split("/") if p]
    lower_all = f"{label} {url} {context}".lower()
    sec = section if section in VALID_CV_SECTIONS else "other"

    if host == "linkedin.com" or host.endswith(".linkedin.com"):
        return "linkedin"

    if host in ("github.com", "gitlab.com", "bitbucket.org"):
        if sec == "projects" or "repo" in lower_all or "source" in lower_all or "code" in lower_all:
            return "project_repository" if len(path_parts) >= 2 or sec == "projects" else "github_profile"
        if len(path_parts) <= 1 and sec in ("header", "summary", "other"):
            return "github_profile"
        if len(path_parts) >= 2 and sec in ("experience", "projects"):
            return "project_repository"
        return "github_profile" if sec in ("header", "summary") else "project_repository"

    if (
        any(dom in host for dom in ("credly.com", "youracclaim.com", "credential.net", "badgr.com", "accredible.com"))
        or "/verify" in (parsed.path or "").lower()
        or "/certificate" in (parsed.path or "").lower()
        or sec == "certifications"
        or any(tok in lower_all for tok in ("verify credential", "credential", "certificate", "badge", "license"))
    ):
        return "credential_verification"

    if any(dom in host for dom in ("arxiv.org", "doi.org", "scholar.google.", "orcid.org", "ieeexplore.ieee.org", "dl.acm.org")) or sec == "publications":
        return "publication"

    if any(tok in lower_all for tok in ("docs", "documentation", "readme", "wiki", "swagger", "openapi")):
        return "project_documentation"

    if sec == "projects" or any(
        tok in lower_all for tok in ("live demo", "demo", "live app", "view project", "deployed", "try it")
    ) or any(dom in host for dom in ("vercel.app", "netlify.app", "herokuapp.com", "streamlit.app", "render.com")):
        if "github.com" in host or "gitlab.com" in host:
            return "project_repository"
        return "project_demo"

    if any(dom in host for dom in ("behance.net", "dribbble.com", "kaggle.com", "codepen.io")) or "portfolio" in lower_all:
        return "portfolio"

    if sec in ("header", "summary"):
        return "professional_website"

    if "reference" in lower_all or "referee" in lower_all:
        return "professional_reference"

    return "other"


def _make_stable_link_id(url: str, section: str = "other", source_ref: str = "") -> str:
    digest = hashlib.sha1(f"{canonical_url_key(url)}|{section}|{source_ref}".encode("utf-8")).hexdigest()[:12]
    return f"lnk_{digest}"


def make_link_record(
    *,
    url: str,
    label: str = "",
    category: str = "",
    section: str = "other",
    source_ref: str = "",
    context: str = "",
    target_type: str | None = None,
    target_id: str | None = None,
    target_label: str | None = None,
    confidence: float = 0.85,
    confirmed: bool = False,
) -> dict[str, Any]:
    """Create a canonical link dictionary safe for JSON storage, editing, and export."""
    sec = section if section in VALID_CV_SECTIONS else "other"
    resolved_cat = (
        category
        if category in VALID_LINK_CATEGORIES
        else classify_link_category(label=label, url=url, section=sec, context=context)
    )
    resolved_label = _clean_label_text(label, url, resolved_cat)
    resolved_target_type = target_type
    if not resolved_target_type:
        if resolved_cat in HEADER_PROFILE_CATEGORIES or sec == "header":
            resolved_target_type = "profile"
        elif sec == "projects" or resolved_cat in ("project_repository", "project_demo", "project_documentation"):
            resolved_target_type = "project"
        elif sec == "certifications" or resolved_cat == "credential_verification":
            resolved_target_type = "certification"
        elif sec == "experience":
            resolved_target_type = "experience"
        elif sec == "education":
            resolved_target_type = "education"
        else:
            resolved_target_type = "unassigned"

    return {
        "id": _make_stable_link_id(url, sec, source_ref),
        "label": resolved_label,
        "url": url,
        "category": resolved_cat,
        "section": sec,
        "source_ref": source_ref[:120],
        "context": re.sub(r"\s+", " ", context or "").strip()[:240],
        "target_type": resolved_target_type,
        "target_id": target_id,
        "target_label": target_label[:120] if isinstance(target_label, str) and target_label.strip() else None,
        "confidence": round(max(0.0, min(1.0, float(confidence))), 2),
        "confirmed": bool(confirmed),
    }


def _label_richness_score(record: dict[str, Any]) -> tuple[int, float, int]:
    """Rank richer anchor labels ahead of generic or bare-URL fallbacks."""
    label = str(record.get("label") or "").strip()
    lower = label.lower()
    is_generic = int(lower in _GENERIC_LABELS or lower.startswith("http"))
    has_annotation = int("annotation" in str(record.get("source_ref") or "") or "hyperlink" in str(record.get("source_ref") or ""))
    return (1 - is_generic, has_annotation + float(record.get("confidence") or 0.0), len(label))


def deduplicate_link_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate link records by canonical URL key while preserving richest label and context."""
    by_key: dict[str, dict[str, Any]] = {}
    order: list[str] = []

    for rec in records:
        url = normalize_url_candidate(rec.get("url"))
        if not url:
            continue
        key = canonical_url_key(url)
        existing = by_key.get(key)
        if existing is None:
            normalized = dict(rec)
            normalized["url"] = url
            by_key[key] = normalized
            order.append(key)
            continue

        # Merge richer metadata without losing annotation anchor text or section target
        if _label_richness_score(rec) > _label_richness_score(existing):
            merged = dict(existing)
            merged["label"] = rec.get("label") or existing.get("label")
            merged["source_ref"] = rec.get("source_ref") or existing.get("source_ref")
            merged["confidence"] = max(float(existing.get("confidence") or 0), float(rec.get("confidence") or 0))
            if existing.get("section") in ("other", "") and rec.get("section") not in ("other", ""):
                merged["section"] = rec["section"]
            if existing.get("target_type") == "unassigned" and rec.get("target_type") != "unassigned":
                merged["target_type"] = rec["target_type"]
            if not existing.get("context") and rec.get("context"):
                merged["context"] = rec["context"]
            merged["confirmed"] = bool(existing.get("confirmed") or rec.get("confirmed"))
            by_key[key] = merged
        else:
            existing["confirmed"] = bool(existing.get("confirmed") or rec.get("confirmed"))
            existing["confidence"] = max(float(existing.get("confidence") or 0), float(rec.get("confidence") or 0))

    return [by_key[k] for k in order]


def clean_link_list(
    raw_links: Any,
    *,
    default_section: str = "other",
    max_items: int = 15,
    strict: bool = False,
) -> list[dict[str, Any]]:
    """Validate and sanitize user/API/AI lists of link dicts into canonical {label, url, category, confirmed}."""
    if raw_links is None:
        return []
    if not isinstance(raw_links, list):
        if strict:
            raise _validation_error("Links payload must be a list.")
        return []

    cleaned: list[dict[str, Any]] = []
    for item in raw_links[: max_items * 2]:
        if isinstance(item, str):
            raw_url = item.strip()
            raw_label = ""
            raw_cat = ""
            confirmed = True
        elif isinstance(item, dict):
            raw_url = str(item.get("url") or "").strip()
            raw_label = str(item.get("label") or item.get("platform") or item.get("title") or "").strip()
            raw_cat = str(item.get("category") or "").strip().lower()
            confirmed = bool(item.get("confirmed", True))
        else:
            continue

        if not raw_url:
            continue

        safe_url = normalize_url_candidate(raw_url)
        if not safe_url:
            if strict:
                label_hint = raw_label or raw_url[:40]
                raise _validation_error(f"Link '{label_hint}' must be a valid http:// or https:// URL.")
            continue

        cat = raw_cat if raw_cat in VALID_LINK_CATEGORIES else classify_link_category(
            label=raw_label,
            url=safe_url,
            section=default_section,
        )
        label = _clean_label_text(raw_label, safe_url, cat)
        cleaned.append(
            {
                "label": label[:80],
                "url": safe_url[:1000],
                "category": cat,
                "confirmed": confirmed,
            }
        )

    # Deduplicate by canonical key while preserving order
    deduped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in cleaned:
        key = canonical_url_key(entry["url"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(entry)
        if len(deduped) >= max_items:
            break
    return deduped


def _should_join_wrapped_url(prev_tail: str, next_line: str) -> bool:
    """Decide conservatively whether next_line continues a soft-wrapped URL from prev_tail."""
    nxt = next_line.strip()
    if not nxt or " " in nxt.split("/")[0]:
        return False
    if infer_section_from_heading(nxt) is not None:
        return False
    # Never join if next line starts cleanly as another full URL or email or bullet
    if nxt.startswith(("http://", "https://", "www.", "-", "•", "*", "|")):
        return False
    if "@" in nxt.split()[0]:
        return False

    ends_like_wrap = prev_tail.endswith(("/", "-", "_", "=", "&", "?", ".", "~", "%"))
    looks_like_url_slug = bool(re.match(r"^[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+$", nxt.split()[0]))
    if not looks_like_url_slug:
        return False
    if ends_like_wrap:
        return True
    # Also join when previous line had a long URL reaching near line wrap and next fragment has slash or hyphen slug
    if len(prev_tail) >= 35 and ("/" in nxt.split()[0] or "-" in nxt.split()[0]) and len(nxt.split()[0]) <= 40:
        return True
    return False


def extract_plain_text_urls_from_lines(
    lines: list[str],
    *,
    initial_section: str = "header",
    page_number: int = 1,
    source_prefix: str = "pdf",
) -> list[dict[str, Any]]:
    """Extract plain-text URLs from lines, reconstructing soft-wrapped multi-line URLs."""
    results: list[dict[str, Any]] = []
    current_section = initial_section

    idx = 0
    total = len(lines)
    while idx < total:
        raw_line = _ZERO_WIDTH_RE.sub("", lines[idx] or "").strip()
        if not raw_line:
            idx += 1
            continue

        detected_sec = infer_section_from_heading(raw_line)
        if detected_sec:
            current_section = detected_sec
            idx += 1
            continue

        # Attempt URL line-wrap reconstruction across up to 2 continuation lines
        combined_line = raw_line
        consumed = 1
        while idx + consumed < total and consumed <= 2:
            has_url_start = bool(_PLAIN_HTTP_URL_RE.search(combined_line) or _CONSERVATIVE_DOMAIN_URL_RE.search(combined_line))
            if not has_url_start:
                break
            next_candidate = _ZERO_WIDTH_RE.sub("", lines[idx + consumed] or "").strip()
            if not _should_join_wrapped_url(combined_line.rstrip(), next_candidate):
                break
            first_token = next_candidate.split()[0]
            remainder = next_candidate[len(first_token):].strip()
            combined_line = combined_line.rstrip() + first_token + (f" {remainder}" if remainder else "")
            consumed += 1

        context = combined_line[:240]
        # Scan explicit http/https URLs first, then conservative scheme-less domain URLs
        for match in _PLAIN_HTTP_URL_RE.finditer(combined_line):
            url = normalize_url_candidate(match.group(0))
            if url:
                before_text = combined_line[: match.start()].strip(" -:|•()[]")
                label = before_text.split("|")[-1].strip() if 2 <= len(before_text) <= 45 else ""
                results.append(
                    make_link_record(
                        url=url,
                        label=label,
                        section=current_section,
                        source_ref=f"{source_prefix}_text_page_{page_number}",
                        context=context,
                        confidence=0.88,
                    )
                )

        # Strip already-matched http/https spans before scanning conservative domain matches
        scrubbed_line = _PLAIN_HTTP_URL_RE.sub(" ", combined_line)
        for match in _CONSERVATIVE_DOMAIN_URL_RE.finditer(scrubbed_line):
            url = normalize_url_candidate(match.group(1))
            if url:
                before_text = scrubbed_line[: match.start()].strip(" -:|•()[]")
                label = before_text.split("|")[-1].strip() if 2 <= len(before_text) <= 45 else ""
                results.append(
                    make_link_record(
                        url=url,
                        label=label,
                        section=current_section,
                        source_ref=f"{source_prefix}_text_page_{page_number}",
                        context=context,
                        confidence=0.82,
                    )
                )

        idx += consumed

    return deduplicate_link_records(results)


_HYPERLINK_INSTR_RE = re.compile(r'HYPERLINK\s+(?:"([^"]+)"|([^\s]+))', re.IGNORECASE)


def _iter_paragraph_text(p_elem: ET.Element) -> str:
    texts: list[str] = []
    for t_elem in p_elem.iter(f"{{{_W_NS}}}t"):
        if t_elem.text:
            texts.append(t_elem.text)
    return "".join(texts)


def _extract_docx_part_links_and_lines(
    part_name: str,
    xml_bytes: bytes,
    rels_map: dict[str, str],
    *,
    initial_section: str = "header",
) -> tuple[list[dict[str, Any]], list[str]]:
    """Parse a DOCX XML part (document, header, footer) extracting hyperlinks, field links, and plain lines."""
    root = ET.fromstring(xml_bytes)
    links: list[dict[str, Any]] = []
    lines: list[str] = []
    current_section = initial_section

    for p_elem in root.iter(f"{{{_W_NS}}}p"):
        p_text = _iter_paragraph_text(p_elem).strip()
        if p_text:
            lines.append(p_text)
            maybe_sec = infer_section_from_heading(p_text)
            if maybe_sec:
                current_section = maybe_sec

        # 1. Explicit <w:hyperlink r:id="..."> tags
        for h_elem in p_elem.iter(f"{{{_W_NS}}}hyperlink"):
            r_id = h_elem.attrib.get(f"{{{_R_NS}}}id", "")
            raw_target = rels_map.get(r_id, "")
            url = normalize_url_candidate(raw_target)
            if not url:
                continue
            anchor_text = "".join(t.text for t in h_elem.iter(f"{{{_W_NS}}}t") if t.text).strip()
            links.append(
                make_link_record(
                    url=url,
                    label=anchor_text,
                    section=current_section,
                    source_ref=f"docx_hyperlink:{part_name}",
                    context=p_text or anchor_text,
                    confidence=0.96,
                )
            )

        # 2. Complex field HYPERLINK instructions (<w:fldChar ...> + <w:instrText>)
        in_field = False
        collecting_display = False
        instr_buf: list[str] = []
        display_buf: list[str] = []
        for child in p_elem.iter():
            tag = child.tag
            if tag == f"{{{_W_NS}}}fldChar":
                ftype = (child.attrib.get(f"{{{_W_NS}}}fldCharType") or "").lower()
                if ftype == "begin":
                    in_field = True
                    collecting_display = False
                    instr_buf = []
                    display_buf = []
                elif ftype == "separate" and in_field:
                    collecting_display = True
                elif ftype == "end" and in_field:
                    instr_str = "".join(instr_buf).strip()
                    m = _HYPERLINK_INSTR_RE.search(instr_str)
                    if m:
                        raw_url = (m.group(1) or m.group(2) or "").strip()
                        url = normalize_url_candidate(raw_url)
                        if url:
                            disp = "".join(display_buf).strip()
                            links.append(
                                make_link_record(
                                    url=url,
                                    label=disp,
                                    section=current_section,
                                    source_ref=f"docx_field:{part_name}",
                                    context=p_text or disp,
                                    confidence=0.94,
                                )
                            )
                    in_field = False
                    collecting_display = False
                    instr_buf = []
                    display_buf = []
            elif tag == f"{{{_W_NS}}}instrText" and in_field and not collecting_display:
                if child.text:
                    instr_buf.append(child.text)
            elif tag == f"{{{_W_NS}}}t" and in_field and collecting_display:
                if child.text:
                    display_buf.append(child.text)

    # 3. Plain-text & wrapped URL fallback over lines inside this part
    plain_links = extract_plain_text_urls_from_lines(
        lines,
        initial_section=initial_section,
        page_number=1,
        source_prefix=f"docx_{part_name}",
    )
    links.extend(plain_links)
    return deduplicate_link_records(links), lines


def extract_docx_links_from_xml_parts(
    parts: list[tuple[str, bytes, dict[str, str]]],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Extract all DOCX hyperlinks across body, headers, and footers given [(part_name, xml_bytes, rels_map)]."""
    all_links: list[dict[str, Any]] = []
    body_lines: list[str] = []

    for part_name, xml_bytes, rels_map in parts:
        is_header_footer = "header" in part_name.lower() or "footer" in part_name.lower()
        init_sec = "header" if is_header_footer else "header"
        part_links, part_lines = _extract_docx_part_links_and_lines(
            part_name,
            xml_bytes,
            rels_map,
            initial_section=init_sec,
        )
        all_links.extend(part_links)
        if not is_header_footer:
            body_lines.extend(part_lines)
        elif part_lines:
            # Prepend header/footer text briefly only when it contains non-empty unique contact details
            body_lines.extend(part_lines)

    return deduplicate_link_records(all_links), body_lines


def _tokenize_title(text: str) -> set[str]:
    return {
        tok
        for tok in re.findall(r"[a-z0-9]{3,}", (text or "").lower())
        if tok not in {"and", "the", "for", "with", "app", "web", "system", "platform", "project", "certified", "certificate"}
    }


def _match_record_index_by_text(
    link: dict[str, Any],
    items: list[dict[str, Any]],
    title_keys: tuple[str, ...],
) -> int | None:
    """Conservatively match a link to a project/certification/experience/education item by URL slug or context overlap."""
    url = str(link.get("url") or "").lower()
    context = str(link.get("context") or "").lower()
    target_hint = str(link.get("target_label") or "").lower()
    label = str(link.get("label") or "").lower()
    haystack = f"{context} {target_hint} {label} {url}"
    hay_tokens = _tokenize_title(haystack)

    best_idx: int | None = None
    best_score = 0
    for idx, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        title = " ".join(str(item.get(k) or "") for k in title_keys).strip()
        if not title:
            continue
        lower_title = title.lower()
        score = 0
        if len(lower_title) >= 4 and lower_title in haystack:
            score += 5
        title_tokens = _tokenize_title(title)
        overlap = title_tokens & hay_tokens
        score += len(overlap) * 2
        # Check if project/cert slug appears in URL path
        slug = re.sub(r"[^a-z0-9]+", "-", lower_title).strip("-")
        if len(slug) >= 4 and slug in url:
            score += 5
        if score > best_score:
            best_score = score
            best_idx = idx

    return best_idx if best_score >= 2 else None


def reconcile_cv_parsed_links(
    parsed_dict: dict[str, Any],
    extracted_links: list[dict[str, Any]],
    raw_text: str = "",
) -> dict[str, Any]:
    """Enforce zero-fabrication grounding and clean association between parsed CV sections and extracted hyperlinks."""
    if not isinstance(parsed_dict, dict):
        return parsed_dict

    # Build authoritative whitelist of grounded extracted links + plain-text CV URLs
    grounded_records: list[dict[str, Any]] = list(extracted_links or [])
    if raw_text:
        grounded_records.extend(
            extract_plain_text_urls_from_lines(raw_text.splitlines(), initial_section="header", source_prefix="cv_raw")
        )
    grounded_records = deduplicate_link_records(grounded_records)

    allowed_by_key: dict[str, dict[str, Any]] = {
        canonical_url_key(rec["url"]): rec for rec in grounded_records if rec.get("url")
    }

    def _filter_to_grounded(raw_list: Any, default_section: str) -> list[dict[str, Any]]:
        cleaned = clean_link_list(raw_list, default_section=default_section, max_items=15, strict=False)
        kept: list[dict[str, Any]] = []
        for entry in cleaned:
            key = canonical_url_key(entry["url"])
            if key in allowed_by_key:
                # Preserve grounded label if Gemini gave generic label
                grounded = allowed_by_key[key]
                label = entry["label"]
                if label.lower() in _GENERIC_LABELS and grounded.get("label"):
                    label = grounded["label"]
                kept.append(
                    {
                        "label": label[:80],
                        "url": grounded["url"],
                        "category": entry.get("category") or grounded.get("category") or "other",
                        "confirmed": True,
                    }
                )
        return kept

    assigned_keys: set[str] = set()

    # 1. Personal Details & Header Links
    personal = parsed_dict.setdefault("personal_details", {})
    if not isinstance(personal, dict):
        personal = {}
        parsed_dict["personal_details"] = personal

    prof_links = _filter_to_grounded(personal.get("professional_links"), "header")
    raw_portfolio = normalize_url_candidate(personal.get("portfolio_url"))
    if raw_portfolio and canonical_url_key(raw_portfolio) in allowed_by_key:
        personal["portfolio_url"] = allowed_by_key[canonical_url_key(raw_portfolio)]["url"]
        assigned_keys.add(canonical_url_key(raw_portfolio))
    else:
        personal["portfolio_url"] = ""

    for item in prof_links:
        assigned_keys.add(canonical_url_key(item["url"]))

    # 2. Projects
    projects = parsed_dict.setdefault("projects", [])
    if isinstance(projects, list):
        for proj in projects:
            if not isinstance(proj, dict):
                continue
            p_links = _filter_to_grounded(proj.get("links"), "projects")
            raw_purl = normalize_url_candidate(proj.get("project_url"))
            if raw_purl and canonical_url_key(raw_purl) in allowed_by_key:
                grounded_purl = allowed_by_key[canonical_url_key(raw_purl)]["url"]
                proj["project_url"] = grounded_purl
                if not any(canonical_url_key(x["url"]) == canonical_url_key(grounded_purl) for x in p_links):
                    cat = classify_link_category("", grounded_purl, "projects")
                    p_links.insert(0, {"label": default_label_for_category(cat, grounded_purl), "url": grounded_purl, "category": cat, "confirmed": True})
            else:
                proj["project_url"] = p_links[0]["url"] if p_links else ""
            proj["links"] = p_links
            for item in p_links:
                assigned_keys.add(canonical_url_key(item["url"]))

    # 3. Certifications
    certs = parsed_dict.setdefault("certifications", [])
    if isinstance(certs, list):
        for cert in certs:
            if not isinstance(cert, dict):
                continue
            c_links = _filter_to_grounded(cert.get("links"), "certifications")
            raw_curl = normalize_url_candidate(cert.get("credential_url"))
            if raw_curl and canonical_url_key(raw_curl) in allowed_by_key:
                grounded_curl = allowed_by_key[canonical_url_key(raw_curl)]["url"]
                cert["credential_url"] = grounded_curl
                if not any(canonical_url_key(x["url"]) == canonical_url_key(grounded_curl) for x in c_links):
                    c_links.insert(0, {"label": "Verify Credential", "url": grounded_curl, "category": "credential_verification", "confirmed": True})
            else:
                cert["credential_url"] = c_links[0]["url"] if c_links else ""
            cert["links"] = c_links
            for item in c_links:
                assigned_keys.add(canonical_url_key(item["url"]))

    # 4. Experience & Education
    experience = parsed_dict.setdefault("experience", [])
    if isinstance(experience, list):
        for exp in experience:
            if isinstance(exp, dict):
                e_links = _filter_to_grounded(exp.get("links"), "experience")
                exp["links"] = e_links
                for item in e_links:
                    assigned_keys.add(canonical_url_key(item["url"]))

    education = parsed_dict.setdefault("education", [])
    if isinstance(education, list):
        for edu in education:
            if isinstance(edu, dict):
                ed_links = _filter_to_grounded(edu.get("links"), "education")
                edu["links"] = ed_links
                for item in ed_links:
                    assigned_keys.add(canonical_url_key(item["url"]))

    # 5. Deterministic backfill for any grounded extracted links not yet mapped by AI
    unassociated: list[dict[str, Any]] = []
    for key, rec in allowed_by_key.items():
        if key in assigned_keys:
            continue
        sec = rec.get("section") or "other"
        cat = rec.get("category") or "other"
        link_entry = {
            "label": rec.get("label") or default_label_for_category(cat, rec["url"]),
            "url": rec["url"],
            "category": cat,
            "confirmed": True,
        }

        matched = False
        if cat in HEADER_PROFILE_CATEGORIES and sec in ("header", "summary", "other"):
            prof_links.append(link_entry)
            if not personal.get("portfolio_url") and cat in ("portfolio", "professional_website", "github_profile"):
                personal["portfolio_url"] = rec["url"]
            matched = True
        elif (sec == "projects" or cat in ("project_repository", "project_demo", "project_documentation")) and isinstance(projects, list) and projects:
            idx = _match_record_index_by_text(rec, projects, ("project_title", "description"))
            if idx is not None:
                projects[idx].setdefault("links", []).append(link_entry)
                if not projects[idx].get("project_url"):
                    projects[idx]["project_url"] = rec["url"]
                matched = True
        elif (sec == "certifications" or cat == "credential_verification") and isinstance(certs, list) and certs:
            idx = _match_record_index_by_text(rec, certs, ("certification_name", "issuing_organisation"))
            if idx is not None:
                certs[idx].setdefault("links", []).append(link_entry)
                if not certs[idx].get("credential_url"):
                    certs[idx]["credential_url"] = rec["url"]
                matched = True
        elif sec == "experience" and isinstance(experience, list) and experience:
            idx = _match_record_index_by_text(rec, experience, ("employer", "job_title"))
            if idx is not None:
                experience[idx].setdefault("links", []).append(link_entry)
                matched = True
        elif sec == "education" and isinstance(education, list) and education:
            idx = _match_record_index_by_text(rec, education, ("institution", "qualification"))
            if idx is not None:
                education[idx].setdefault("links", []).append(link_entry)
                matched = True

        if matched:
            assigned_keys.add(key)
        else:
            unassociated.append(rec)

    # Deduplicate personal professional links & set portfolio_url if portfolio/website present
    personal["professional_links"] = clean_link_list(prof_links, default_section="header", max_items=12, strict=False)
    if not personal.get("portfolio_url"):
        for item in personal["professional_links"]:
            if item.get("category") in ("portfolio", "professional_website", "github_profile"):
                personal["portfolio_url"] = item["url"]
                break

    parsed_dict["unassociated_links"] = unassociated
    parsed_dict["extracted_links"] = grounded_records
    return parsed_dict


def validate_export_href(raw_url: Any, *, allow_mailto: bool = False) -> str | None:
    """Validate and clean a link href before emitting into PDF/DOCX/HTML export markup."""
    if not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    if not cleaned:
        return None
    if allow_mailto and cleaned.lower().startswith("mailto:"):
        return sanitize_mailto_url(cleaned[7:])
    return sanitize_external_url(cleaned)


def escape_xml_attr(value: str) -> str:
    """Escape XML special characters for safe ReportLab <a href="..."> attribute output."""
    return (
        value.replace("&", "&amp;")
        .replace('"', "&quot;")
        .replace("'", "&#39;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def build_pdf_anchor_markup(
    label: str,
    url: Any,
    *,
    color_hex: str = "#1D4ED8",
    underline: bool = True,
    allow_mailto: bool = False,
) -> str:
    """Build safe ReportLab <a href="..."><u>label</u></a> markup, or plain escaped text if URL invalid."""
    safe_label = (
        str(label or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )
    safe_href = validate_export_href(url, allow_mailto=allow_mailto)
    if not safe_href:
        return safe_label
    attr_href = escape_xml_attr(safe_href)
    attr_color = escape_xml_attr(color_hex)
    inner = f"<u>{safe_label}</u>" if underline else safe_label
    return f'<a href="{attr_href}" color="{attr_color}">{inner}</a>'


def _normalize_match_key(text: Any) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


def _record_links_for_project(proj: dict[str, Any]) -> list[dict[str, Any]]:
    links = clean_link_list(proj.get("links") or [], default_section="projects", max_items=10, strict=False)
    purl = normalize_url_candidate(proj.get("project_url"))
    if purl and not any(canonical_url_key(x["url"]) == canonical_url_key(purl) for x in links):
        cat = classify_link_category("", purl, "projects")
        links.insert(0, {"label": default_label_for_category(cat, purl), "url": purl, "category": cat, "confirmed": True})
    return links


def _record_links_for_cert(cert: dict[str, Any]) -> list[dict[str, Any]]:
    links = clean_link_list(cert.get("links") or [], default_section="certifications", max_items=10, strict=False)
    curl = normalize_url_candidate(cert.get("credential_url"))
    if curl and not any(canonical_url_key(x["url"]) == canonical_url_key(curl) for x in links):
        links.insert(0, {"label": "Verify Credential", "url": curl, "category": "credential_verification", "confirmed": True})
    return links


def build_header_contact_links(
    profile: dict[str, Any],
    existing_links: Any = None,
    *,
    allowed_keys: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Build deduplicated safe header/contact links strictly from confirmed profile header links."""
    merged: list[dict[str, Any]] = []
    seen: set[str] = set()

    def _add_candidate(item_list: list[dict[str, Any]]) -> None:
        for item in item_list:
            key = canonical_url_key(item["url"])
            if allowed_keys is not None and key not in allowed_keys:
                continue
            if key in seen:
                continue
            seen.add(key)
            merged.append(item)

    if existing_links:
        _add_candidate(clean_link_list(existing_links, default_section="header", max_items=12, strict=False))

    _add_candidate(clean_link_list(profile.get("professional_links") or [], default_section="header", max_items=12, strict=False))

    portfolio_url = normalize_url_candidate(profile.get("portfolio_url"))
    if portfolio_url:
        p_key = canonical_url_key(portfolio_url)
        if p_key not in seen and (allowed_keys is None or p_key in allowed_keys):
            seen.add(p_key)
            cat = classify_link_category("Portfolio", portfolio_url, "header")
            merged.append({"label": default_label_for_category(cat, portfolio_url), "url": portfolio_url, "category": cat, "confirmed": True})

    return merged[:12]


def attach_confirmed_links_to_structured_content(
    structured_content: dict[str, Any],
    profile_bundle: dict[str, Any],
) -> dict[str, Any]:
    """Deterministically attach confirmed profile & record links to their exact sections/entries without fabrication."""
    if not isinstance(structured_content, dict):
        return structured_content

    prof = profile_bundle.get("profile") or {}
    projects = profile_bundle.get("projects") or []
    certs = profile_bundle.get("certifications") or []
    exps = profile_bundle.get("experience") or []
    edus = profile_bundle.get("education") or []

    # Build authoritative whitelist of all confirmed URL keys across the user's career profile
    all_confirmed_keys: set[str] = set()
    header_allowed_keys: set[str] = set()

    for lnk in clean_link_list(prof.get("professional_links") or [], default_section="header", max_items=12, strict=False):
        k = canonical_url_key(lnk["url"])
        header_allowed_keys.add(k)
        all_confirmed_keys.add(k)
    if normalize_url_candidate(prof.get("portfolio_url")):
        pk = canonical_url_key(normalize_url_candidate(prof.get("portfolio_url")) or "")
        header_allowed_keys.add(pk)
        all_confirmed_keys.add(pk)

    proj_by_id: dict[str, list[dict[str, Any]]] = {}
    proj_records: list[tuple[str, str, list[dict[str, Any]]]] = []
    for p in projects:
        plinks = _record_links_for_project(p)
        for lnk in plinks:
            all_confirmed_keys.add(canonical_url_key(lnk["url"]))
        if p.get("id"):
            proj_by_id[str(p["id"])] = plinks
        proj_records.append((_normalize_match_key(p.get("project_title")), "", plinks))

    cert_by_id: dict[str, list[dict[str, Any]]] = {}
    cert_records: list[tuple[str, str, list[dict[str, Any]]]] = []
    for c in certs:
        clinks = _record_links_for_cert(c)
        for lnk in clinks:
            all_confirmed_keys.add(canonical_url_key(lnk["url"]))
        if c.get("id"):
            cert_by_id[str(c["id"])] = clinks
        cert_records.append((_normalize_match_key(c.get("certification_name")), _normalize_match_key(c.get("issuing_organisation")), clinks))

    exp_by_id: dict[str, list[dict[str, Any]]] = {}
    exp_records: list[tuple[str, str, list[dict[str, Any]]]] = []
    for e in exps:
        elinks = clean_link_list(e.get("links") or [], default_section="experience", max_items=10, strict=False)
        for lnk in elinks:
            all_confirmed_keys.add(canonical_url_key(lnk["url"]))
        if e.get("id"):
            exp_by_id[str(e["id"])] = elinks
        exp_records.append((_normalize_match_key(e.get("job_title")), _normalize_match_key(e.get("employer")), elinks))

    edu_by_id: dict[str, list[dict[str, Any]]] = {}
    edu_records: list[tuple[str, str, list[dict[str, Any]]]] = []
    for ed in edus:
        edlinks = clean_link_list(ed.get("links") or [], default_section="education", max_items=10, strict=False)
        for lnk in edlinks:
            all_confirmed_keys.add(canonical_url_key(lnk["url"]))
        if ed.get("id"):
            edu_by_id[str(ed["id"])] = edlinks
        edu_records.append((_normalize_match_key(ed.get("qualification")), _normalize_match_key(ed.get("institution")), edlinks))

    # 1. Clean and populate header links (strictly header/profile links only)
    header = dict(structured_content.get("header") or {})
    header["links"] = build_header_contact_links(
        prof,
        header.get("links"),
        allowed_keys=header_allowed_keys,
    )
    if prof.get("portfolio_url") and normalize_url_candidate(prof.get("portfolio_url")):
        header["portfolio_url"] = normalize_url_candidate(prof.get("portfolio_url"))
    elif header.get("portfolio_url") and canonical_url_key(str(header["portfolio_url"])) not in header_allowed_keys:
        header["portfolio_url"] = ""
    structured_content["header"] = header

    def _find_matching_record_links(
        entry: dict[str, Any],
        by_id: dict[str, list[dict[str, Any]]],
        records: list[tuple[str, str, list[dict[str, Any]]]],
    ) -> list[dict[str, Any]]:
        rec_id = str(entry.get("record_id") or "").strip()
        if rec_id and rec_id in by_id:
            return by_id[rec_id]
        e_title = _normalize_match_key(entry.get("title"))
        e_meta = _normalize_match_key(entry.get("meta"))
        e_combined = f"{e_title} {e_meta}".strip()
        if not e_combined:
            return []
        best_links: list[dict[str, Any]] = []
        best_score = 0
        for r_primary, r_secondary, r_links in records:
            if not r_links:
                continue
            score = 0
            if r_primary and (r_primary == e_title or r_primary in e_combined or e_title in r_primary):
                score += 4
            if r_secondary and (r_secondary in e_combined):
                score += 2
            if score == 0 and r_primary:
                p_toks = _tokenize_title(r_primary)
                e_toks = _tokenize_title(e_combined)
                if p_toks and len(p_toks & e_toks) >= min(2, len(p_toks)):
                    score += len(p_toks & e_toks)
            if score > best_score:
                best_score = score
                best_links = r_links
        return best_links if best_score >= 2 else []

    # 2. Match section entries strictly to confirmed records & filter any AI-emitted links to confirmed whitelist
    new_sections: list[dict[str, Any]] = []
    for sec in structured_content.get("sections") or []:
        if not isinstance(sec, dict):
            continue
        sec_copy = dict(sec)
        sec_heading = str(sec_copy.get("heading") or "").lower()
        sec_copy["links"] = [
            lnk
            for lnk in clean_link_list(sec_copy.get("links") or [], default_section="other", max_items=10, strict=False)
            if canonical_url_key(lnk["url"]) in all_confirmed_keys
        ]

        new_entries: list[dict[str, Any]] = []
        for entry in sec_copy.get("entries") or []:
            if not isinstance(entry, dict):
                continue
            e_copy = dict(entry)
            ai_links = [
                lnk
                for lnk in clean_link_list(e_copy.get("links") or [], default_section="other", max_items=10, strict=False)
                if canonical_url_key(lnk["url"]) in all_confirmed_keys
            ]

            matched_links: list[dict[str, Any]] = []
            if "project" in sec_heading or "portfolio" in sec_heading:
                matched_links = _find_matching_record_links(e_copy, proj_by_id, proj_records)
            elif "cert" in sec_heading or "license" in sec_heading or "credential" in sec_heading:
                matched_links = _find_matching_record_links(e_copy, cert_by_id, cert_records)
            elif "experience" in sec_heading or "employment" in sec_heading or "work" in sec_heading:
                matched_links = _find_matching_record_links(e_copy, exp_by_id, exp_records)
            elif "education" in sec_heading or "academic" in sec_heading:
                matched_links = _find_matching_record_links(e_copy, edu_by_id, edu_records)
            else:
                # Fallback across projects/certs/exp/edu when heading is non-standard (e.g. Selected Highlights)
                matched_links = (
                    _find_matching_record_links(e_copy, proj_by_id, proj_records)
                    or _find_matching_record_links(e_copy, cert_by_id, cert_records)
                    or _find_matching_record_links(e_copy, exp_by_id, exp_records)
                    or _find_matching_record_links(e_copy, edu_by_id, edu_records)
                )

            # Merge confirmed matched record links first, preserving AI links verified against whitelist
            merged_entry_links: list[dict[str, Any]] = []
            seen_entry_keys: set[str] = set()
            for candidate in list(matched_links) + ai_links:
                ck = canonical_url_key(candidate["url"])
                if ck in seen_entry_keys:
                    continue
                seen_entry_keys.add(ck)
                merged_entry_links.append(candidate)

            e_copy["links"] = merged_entry_links[:10]
            new_entries.append(e_copy)

        sec_copy["entries"] = new_entries
        new_sections.append(sec_copy)

    structured_content["sections"] = new_sections
    return structured_content


def sanitize_document_structured_content(structured_content: dict[str, Any], *, strict: bool = True) -> dict[str, Any]:
    """Validate and clean links inside user-edited generated document structured_content payloads."""
    if not isinstance(structured_content, dict):
        return structured_content
    cleaned_doc = dict(structured_content)

    header = dict(cleaned_doc.get("header") or {})
    if "portfolio_url" in header:
        raw_p = str(header.get("portfolio_url") or "").strip()
        if raw_p:
            norm_p = normalize_url_candidate(raw_p)
            if not norm_p:
                if strict:
                    raise _validation_error("Header portfolio URL must use http:// or https://.")
                header["portfolio_url"] = ""
            else:
                header["portfolio_url"] = norm_p
        else:
            header["portfolio_url"] = ""
    if "links" in header:
        header["links"] = clean_link_list(header.get("links"), default_section="header", max_items=12, strict=strict)
    cleaned_doc["header"] = header

    sections = cleaned_doc.get("sections")
    if isinstance(sections, list):
        sanitized_sections: list[dict[str, Any]] = []
        for sec in sections:
            if not isinstance(sec, dict):
                continue
            sec_copy = dict(sec)
            if "links" in sec_copy:
                sec_copy["links"] = clean_link_list(sec_copy.get("links"), default_section="other", max_items=10, strict=strict)
            entries = sec_copy.get("entries")
            if isinstance(entries, list):
                sanitized_entries: list[dict[str, Any]] = []
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    e_copy = dict(entry)
                    if "links" in e_copy:
                        e_copy["links"] = clean_link_list(e_copy.get("links"), default_section="other", max_items=10, strict=strict)
                    sanitized_entries.append(e_copy)
                sec_copy["entries"] = sanitized_entries
            sanitized_sections.append(sec_copy)
        cleaned_doc["sections"] = sanitized_sections

    return cleaned_doc

