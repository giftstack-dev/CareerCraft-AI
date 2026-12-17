/**
 * CareerCraft AI — Shared Authenticated API Helpers, Binary Downloads, Skeleton Loaders & XSS-Safe DOM Builders
 */

import { apiRequest } from './api.js';
import { APP_CONFIG, loadRuntimeConfig } from './config.js';

export async function authApiRequest(session, path, options = {}) {
  const token = session && session.access_token;
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  return apiRequest(path, { ...options, headers });
}

export const DOCUMENT_TYPE_FILENAME_LABELS = {
  cv: 'CV',
  cover_letter: 'Cover_Letter',
  screening_response: 'Application_Responses',
  application_responses: 'Application_Responses',
  interview_preparation: 'Interview_Preparation',
  interview_prep: 'Interview_Preparation',
  job_analysis: 'Job_Analysis',
  application_package: 'Application_Package',
  personal_statement: 'Personal_Statement',
  statement_of_purpose: 'Statement_of_Purpose',
  professional_bio: 'Professional_Bio',
  other: 'Document',
};

const UUID_STRING_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildPersonalisedFilename(fullName, docType, extension = 'pdf') {
  const cleanExt =
    String(extension || 'pdf')
      .replace(/^\.+/, '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toLowerCase() || 'pdf';
  const typeKey = String(docType || '').trim().toLowerCase();
  const docLabel = DOCUMENT_TYPE_FILENAME_LABELS[typeKey] || 'Document';

  const rawName = String(fullName || '').trim();
  let namePart = 'CareerCraft';
  if (rawName && !rawName.includes('@') && !UUID_STRING_RE.test(rawName)) {
    const normalized = rawName.replace(/[\u2019\u2018]/g, "'").replace(/\s+/g, '_');
    const cleaned = normalized
      .replace(/[^\p{L}\p{N}_'-]+/gu, '')
      .replace(/_+/g, '_')
      .replace(/^[._-]+|[._-]+$/g, '');
    if (cleaned && /[\p{L}\p{N}]/u.test(cleaned)) {
      namePart = cleaned.slice(0, 80).replace(/^[._-]+|[._-]+$/g, '') || 'CareerCraft';
    }
  }

  return `${namePart}_${docLabel}.${cleanExt}`;
}

export function extractFilenameFromDisposition(disposition) {
  const raw = String(disposition || '');
  if (!raw) return '';

  const extMatch = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(raw);
  if (extMatch && extMatch[1]) {
    try {
      const decoded = decodeURIComponent(extMatch[1].trim()).replace(/[/\\:*?"<>|;\x00-\x1f\x7f]/g, '');
      if (decoded) return decoded;
    } catch {
      // Fall through to quoted filename parsing
    }
  }

  const basicMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(raw);
  const candidate = basicMatch ? (basicMatch[1] || basicMatch[2] || '').trim() : '';
  return candidate.replace(/[/\\:*?"<>|;\x00-\x1f\x7f]/g, '');
}

export async function downloadAuthenticatedBlob(session, path, fallbackFilename = 'document.pdf', timeoutMs = 65000) {
  await loadRuntimeConfig();
  const base = APP_CONFIG.apiBaseUrl.replace(/\/$/, '');
  const urls = base ? [`${base}${path}`, path] : [path];
  const headers = {
    Authorization: `Bearer ${session.access_token}`,
  };

  let lastErr = null;
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => null);
        const msg =
          (errBody && (errBody.message || (errBody.error && errBody.error.message))) ||
          `Export failed (${resp.status}).`;
        const httpErr = new Error(msg);
        // Never retry proxy URL for definitive 4xx client/permission/not-found errors
        if (resp.status >= 400 && resp.status < 500) {
          httpErr.fatal = true;
          throw httpErr;
        }
        throw httpErr;
      }
      const blob = await resp.blob();
      const disp = resp.headers.get('Content-Disposition') || '';
      const filename = extractFilenameFromDisposition(disp) || fallbackFilename;

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      return filename;
    } catch (err) {
      if (err && err.fatal) {
        throw err;
      }
      if (err && err.name === 'AbortError') {
        lastErr = new Error('Document export timed out. Please retry in a few seconds.');
      } else {
        lastErr = err;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('Unable to download document.');
}

/**
 * Create a DOM element safely without innerHTML string interpolation.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'className') {
        node.className = v;
      } else if (k === 'textContent') {
        node.textContent = String(v);
      } else if (k === 'hidden') {
        node.hidden = Boolean(v);
      } else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }

  const childList = Array.isArray(children) ? children : [children];
  for (const child of childList) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }
  return node;
}

export function clearContainer(node) {
  if (!node) return;
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function renderSkeletonList(container, count = 3) {
  if (!container) return;
  clearContainer(container);
  container.setAttribute('aria-busy', 'true');
  for (let i = 0; i < count; i += 1) {
    container.appendChild(
      el('div', { className: 'skeleton-card', 'aria-hidden': 'true' }, [
        el('div', { className: 'skeleton skeleton-line-mid' }),
        el('div', { className: 'skeleton skeleton-line-short' }),
      ])
    );
  }
}

export function renderMetricSkeleton(node) {
  if (!node) return;
  clearContainer(node);
  node.appendChild(el('div', { className: 'skeleton skeleton-metric', 'aria-hidden': 'true' }));
}

export function formatShortDate(raw) {
  if (!raw) return '—';
  const str = String(raw);
  const d = new Date(str.length === 10 ? `${str}T00:00:00` : str);
  if (Number.isNaN(d.getTime())) return str;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(raw) {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatCvParsingStatus(status) {
  const s = String(status || 'uploaded').toLowerCase();
  if (s === 'uploaded') return 'Uploaded';
  if (s === 'extracting') return 'Parsing';
  if (s === 'parsed') return 'Parsed';
  if (s === 'failed') return 'Failed';
  if (s === 'unreadable') return 'Unreadable';
  return status || 'Uploaded';
}

export function formatCvConfirmationStatus(confirmationStatus, parsingStatus = '') {
  const c = String(confirmationStatus || 'pending_review').toLowerCase();
  const p = String(parsingStatus || '').toLowerCase();
  if (c === 'confirmed') return 'Confirmed';
  if (c === 'partially_confirmed') return 'Partially confirmed';
  if (c === 'discarded') return 'Unreadable';
  if (c === 'pending_review') {
    return p === 'parsed' ? 'Ready for review' : 'Pending';
  }
  return confirmationStatus || 'Pending';
}

export function statusBadgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'approved' || s === 'offer received' || s === 'confirmed' || s === 'parsed' || s === 'completed') {
    return 'status-badge status-badge-success';
  }
  if (s === 'ready to apply' || s === 'interview' || s === 'assessment' || s === 'reviewed' || s === 'preparing' || s === 'applied') {
    return 'status-badge status-badge-info';
  }
  if (s === 'pending_review' || s === 'partially_confirmed' || s === 'extracting' || s === 'draft') {
    return 'status-badge status-badge-warning';
  }
  if (s === 'not selected' || s === 'failed' || s === 'unreadable' || s === 'discarded') {
    return 'status-badge status-badge-error';
  }
  return 'status-badge';
}

export function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000 || /[\x00-\x1f\x7f<>"\s]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeMailtoEmail(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f<>?&"'#\s]/.test(trimmed)) return false;
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed);
}

export function createSafeExternalLink(label, url, className = 'record-link-item') {
  const safeLabel = String(label || url || 'Link').trim();
  if (!isSafeHttpUrl(url)) {
    return el('span', { className: 'card-text', textContent: safeLabel });
  }
  return el('a', {
    href: url.trim(),
    target: '_blank',
    rel: 'noopener noreferrer',
    className,
    textContent: safeLabel,
  });
}

export function createSafeMailtoLink(email, className = 'doc-preview-link') {
  const cleanEmail = String(email || '').trim();
  if (!isSafeMailtoEmail(cleanEmail)) {
    return el('span', { textContent: cleanEmail });
  }
  return el('a', {
    href: `mailto:${cleanEmail}`,
    className,
    textContent: cleanEmail,
  });
}

export function normalizeRecordLinks(linksArray, primaryUrl = '', primaryLabel = 'Link') {
  const result = [];
  const seen = new Set();
  const pushItem = (lbl, url, category = 'other') => {
    const cleanUrl = String(url || '').trim();
    if (!isSafeHttpUrl(cleanUrl)) return;
    const key = cleanUrl.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      label: String(lbl || 'Link').trim() || 'Link',
      url: cleanUrl,
      category: category || 'other',
      confirmed: true,
    });
  };

  if (Array.isArray(linksArray)) {
    linksArray.forEach((item) => {
      if (item && typeof item === 'object') {
        pushItem(item.label || item.platform || item.title, item.url, item.category);
      }
    });
  }
  if (primaryUrl) {
    pushItem(primaryLabel, primaryUrl, 'other');
  }
  return result;
}

export function createLinkEditorGroup({
  links = [],
  titleLabel = 'Links',
  addButtonLabel = '+ Add Link',
  onChange = null,
} = {}) {
  const stack = el('div', { className: 'link-editor-stack' });
  const rows = [];

  function triggerChange() {
    if (typeof onChange === 'function') onChange();
  }

  function addRow(item = {}) {
    const labelIn = el('input', {
      type: 'text',
      className: 'form-input',
      placeholder: 'Label (e.g. GitHub, Demo)',
      value: item.label || '',
      onInput: triggerChange,
    });
    const urlIn = el('input', {
      type: 'url',
      className: 'form-input',
      placeholder: 'https://...',
      value: item.url || '',
      onInput: triggerChange,
    });
    const category = item.category || 'other';
    const removeBtn = el('button', {
      type: 'button',
      className: 'btn btn-danger btn-sm',
      textContent: 'Remove',
    });
    const rowEl = el('div', { className: 'link-editor-row' }, [labelIn, urlIn, removeBtn]);
    const rowObj = { rowEl, labelIn, urlIn, category };

    removeBtn.addEventListener('click', () => {
      const idx = rows.indexOf(rowObj);
      if (idx >= 0) rows.splice(idx, 1);
      rowEl.remove();
      triggerChange();
    });

    rows.push(rowObj);
    stack.appendChild(rowEl);
  }

  (Array.isArray(links) ? links : []).forEach((item) => {
    if (item && (item.url || item.label)) {
      addRow(item);
    }
  });

  const addBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    style: 'align-self: flex-start;',
    textContent: addButtonLabel,
    onClick: () => {
      addRow({ label: '', url: '' });
      triggerChange();
    },
  });

  const wrapper = el('div', { className: 'form-group' }, [
    titleLabel ? el('label', { className: 'form-label', textContent: titleLabel }) : null,
    stack,
    el('div', { style: 'margin-top: 0.45rem;' }, [addBtn]),
  ]);

  return {
    element: wrapper,
    addLink: (item) => {
      addRow(item);
      triggerChange();
    },
    getLinks: () => {
      const out = [];
      rows.forEach((r) => {
        const url = r.urlIn.value.trim();
        if (!url) return;
        const label = r.labelIn.value.trim() || 'Link';
        out.push({ label, url, category: r.category || 'other', confirmed: true });
      });
      return out;
    },
    validate: () => {
      for (let i = 0; i < rows.length; i += 1) {
        const url = rows[i].urlIn.value.trim();
        if (url && !isSafeHttpUrl(url)) {
          const hint = rows[i].labelIn.value.trim() || url;
          rows[i].urlIn.focus();
          return `Invalid URL for "${hint}". Please enter a valid http:// or https:// address.`;
        }
      }
      return null;
    },
  };
}

function renderDocLinksRow(linksArray) {
  const cleaned = normalizeRecordLinks(linksArray);
  if (!cleaned.length) return null;
  const row = el('div', { className: 'doc-preview-entry-links' });
  cleaned.forEach((lnk) => {
    row.appendChild(createSafeExternalLink(lnk.label || lnk.url, lnk.url, 'doc-preview-link'));
  });
  return row;
}

export function buildDocumentPreviewSheet(doc, content, tpl = 'classic_professional') {
  const sheet = el('div', { className: `doc-preview-sheet tpl-${tpl}` });
  const header = (content && content.header) || {};
  sheet.appendChild(el('h2', { textContent: header.full_name || doc.document_title || 'Application Document' }));

  const contactNodes = [];
  if (header.headline) contactNodes.push(el('span', { textContent: header.headline }));
  if (header.email) contactNodes.push(createSafeMailtoLink(header.email, 'doc-preview-link'));
  if (header.phone) contactNodes.push(el('span', { textContent: header.phone }));
  if (header.location) contactNodes.push(el('span', { textContent: header.location }));

  const headerLinks = normalizeRecordLinks(header.links || [], header.portfolio_url || '', 'Portfolio');
  headerLinks.forEach((lnk) => {
    contactNodes.push(createSafeExternalLink(lnk.label || lnk.url, lnk.url, 'doc-preview-link'));
  });

  if (contactNodes.length) {
    const contactLine = el('div', { className: 'doc-preview-contact-line' });
    contactNodes.forEach((node, idx) => {
      if (idx > 0) contactLine.appendChild(el('span', { textContent: '|', 'aria-hidden': 'true' }));
      contactLine.appendChild(node);
    });
    sheet.appendChild(contactLine);
  }

  if (content && content.summary) {
    sheet.appendChild(
      el('div', { className: 'doc-preview-section' }, [
        el('h3', { textContent: 'Professional Summary' }),
        el('p', { style: 'white-space: pre-line;', textContent: content.summary }),
      ])
    );
  }

  ((content && content.sections) || []).forEach((sec) => {
    const secNode = el('div', { className: 'doc-preview-section' }, [
      sec.heading ? el('h3', { textContent: sec.heading }) : null,
    ]);
    if (sec.body) secNode.appendChild(el('p', { style: 'white-space: pre-line;', textContent: sec.body }));
    const secLinksRow = renderDocLinksRow(sec.links || []);
    if (secLinksRow) secNode.appendChild(secLinksRow);

    (sec.entries || []).forEach((entry) => {
      const titleLine = [entry.title, entry.meta].filter(Boolean).join(' — ');
      if (titleLine) secNode.appendChild(el('p', { style: 'font-weight: 600; margin-top: 0.5rem;', textContent: titleLine }));
      const entryLinksRow = renderDocLinksRow(entry.links || []);
      if (entryLinksRow) secNode.appendChild(entryLinksRow);
      if (entry.description) secNode.appendChild(el('p', { style: 'white-space: pre-line;', textContent: entry.description }));
      if (entry.bullets && entry.bullets.length) {
        secNode.appendChild(
          el('ul', { className: 'doc-preview-bullets' }, entry.bullets.map((b) => el('li', { textContent: b })))
        );
      }
    });
    if (sec.bullets && sec.bullets.length) {
      secNode.appendChild(
        el('ul', { className: 'doc-preview-bullets' }, sec.bullets.map((b) => el('li', { textContent: b })))
      );
    }
    sheet.appendChild(secNode);
  });

  ((content && content.paragraphs) || []).forEach((p) => {
    if (String(p || '').trim()) {
      sheet.appendChild(el('p', { style: 'margin-top: 0.65rem; white-space: pre-line;', textContent: p }));
    }
  });

  if (content && content.closing) {
    sheet.appendChild(el('p', { style: 'margin-top: 1rem; white-space: pre-line;', textContent: content.closing }));
  }

  return sheet;
}

/**
 * Shared fit-to-screen + interactive zoom wrapper around .doc-preview-sheet.
 * Keeps clickable links natively interactive while preventing viewport blowout.
 */
export function createZoomablePreviewPanel({ label = 'Live Formatted Preview', baseSheetWidth = 580 } = {}) {
  let mode = 'fit'; // 'fit' | 'manual'
  let manualScale = 1;
  let currentSheet = null;

  const readoutEl = el('span', { className: 'doc-zoom-readout tabular-nums', textContent: 'Fit' });
  const fitBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm is-active',
    'aria-pressed': 'true',
    dataset: { zoomAction: 'fit' },
    textContent: 'Fit',
  });
  const zoomOutBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    'aria-label': 'Zoom out preview',
    dataset: { zoomAction: 'out' },
    textContent: '−',
  });
  const zoomInBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    'aria-label': 'Zoom in preview',
    dataset: { zoomAction: 'in' },
    textContent: '+',
  });
  const resetBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    'aria-pressed': 'false',
    dataset: { zoomAction: '100' },
    textContent: '100%',
  });

  const toolbar = el('div', { className: 'doc-preview-toolbar' }, [
    el('span', { className: 'doc-preview-toolbar-label', textContent: label }),
    el('div', { className: 'doc-preview-zoom-controls', role: 'group', 'aria-label': 'Document preview zoom controls' }, [
      fitBtn,
      zoomOutBtn,
      readoutEl,
      zoomInBtn,
      resetBtn,
    ]),
  ]);

  const zoomStage = el('div', { className: 'doc-preview-zoom-stage' });
  const viewport = el('div', { className: 'doc-preview-viewport' }, [zoomStage]);
  const panel = el('div', { className: 'doc-preview-panel' }, [toolbar, viewport]);

  function getAvailableWidth() {
    if (!viewport || !viewport.clientWidth) return 0;
    const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(viewport) : null;
    const padL = style ? parseFloat(style.paddingLeft || '0') || 0 : 0;
    const padR = style ? parseFloat(style.paddingRight || '0') || 0 : 0;
    return Math.max(0, viewport.clientWidth - padL - padR - 2);
  }

  function applyZoomLayout() {
    fitBtn.setAttribute('aria-pressed', String(mode === 'fit'));
    fitBtn.classList.toggle('is-active', mode === 'fit');
    resetBtn.setAttribute('aria-pressed', String(mode === 'manual' && Math.abs(manualScale - 1) < 0.01));

    if (!currentSheet) {
      readoutEl.textContent = mode === 'fit' ? 'Fit' : `${Math.round(manualScale * 100)}%`;
      return;
    }

    const avail = getAvailableWidth();
    if (!avail) {
      currentSheet.style.width = '';
      currentSheet.style.transform = '';
      zoomStage.style.width = '';
      zoomStage.style.height = '';
      readoutEl.textContent = mode === 'fit' ? 'Fit' : `${Math.round(manualScale * 100)}%`;
      return;
    }

    const targetBaseWidth = Math.max(baseSheetWidth, avail);
    let scale = 1;
    if (mode === 'fit') {
      scale = avail < targetBaseWidth ? Math.max(0.35, Math.min(1, avail / targetBaseWidth)) : 1;
    } else {
      scale = Math.max(0.5, Math.min(1.5, manualScale));
    }

    if (Math.abs(scale - 1) < 0.01 && avail >= baseSheetWidth) {
      currentSheet.style.width = '100%';
      currentSheet.style.transform = '';
      zoomStage.style.width = '100%';
      zoomStage.style.height = '';
    } else {
      const sheetW = mode === 'fit' ? targetBaseWidth : Math.max(baseSheetWidth, avail);
      currentSheet.style.width = `${sheetW}px`;
      currentSheet.style.transform = `scale(${scale})`;
      const naturalH = currentSheet.scrollHeight || currentSheet.offsetHeight || 420;
      zoomStage.style.width = `${Math.ceil(sheetW * scale)}px`;
      zoomStage.style.height = `${Math.ceil(naturalH * scale)}px`;
    }

    readoutEl.textContent = `${Math.round(scale * 100)}%`;
  }

  fitBtn.addEventListener('click', () => {
    mode = 'fit';
    applyZoomLayout();
  });

  resetBtn.addEventListener('click', () => {
    mode = 'manual';
    manualScale = 1;
    applyZoomLayout();
  });

  zoomOutBtn.addEventListener('click', () => {
    const avail = getAvailableWidth();
    const base = mode === 'fit' && avail && avail < baseSheetWidth ? avail / baseSheetWidth : manualScale;
    mode = 'manual';
    manualScale = Math.max(0.5, Math.round((base - 0.15) * 100) / 100);
    applyZoomLayout();
  });

  zoomInBtn.addEventListener('click', () => {
    const avail = getAvailableWidth();
    const base = mode === 'fit' && avail && avail < baseSheetWidth ? avail / baseSheetWidth : manualScale;
    mode = 'manual';
    manualScale = Math.min(1.5, Math.round((base + 0.15) * 100) / 100);
    applyZoomLayout();
  });

  const onResize = () => {
    if (!panel.isConnected) {
      window.removeEventListener('resize', onResize);
      return;
    }
    applyZoomLayout();
  };
  window.addEventListener('resize', onResize, { passive: true });

  if (typeof window.ResizeObserver === 'function') {
    const ro = new window.ResizeObserver(() => {
      if (!panel.isConnected) {
        ro.disconnect();
        return;
      }
      applyZoomLayout();
    });
    ro.observe(viewport);
  }

  return {
    element: panel,
    refreshLayout: applyZoomLayout,
    setSheet: (sheetNode) => {
      clearContainer(zoomStage);
      currentSheet = sheetNode || null;
      if (currentSheet) {
        zoomStage.appendChild(currentSheet);
      }
      applyZoomLayout();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => applyZoomLayout());
      }
    },
  };
}

