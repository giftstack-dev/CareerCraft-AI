/**
 * CareerCraft AI — Document Library, Clickable Preview, Link-Aware Editor, Version Restore & PDF/DOCX Export
 */

import { enforceProtectedRoute } from './route-guard.js';
import { clearAlert, showAlert } from './utils.js';
import {
  authApiRequest,
  clearContainer,
  createLinkEditorGroup,
  createSafeExternalLink,
  createSafeMailtoLink,
  downloadAuthenticatedBlob,
  el,
  formatDateTime,
  isSafeHttpUrl,
  normalizeRecordLinks,
  renderSkeletonList,
  statusBadgeClass,
} from './workspace-utils.js';

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await enforceProtectedRoute();
  if (!ctx) return;

  const { session } = ctx;
  const alertBox = document.getElementById('docs-alert');
  const searchInput = document.getElementById('docs-search-input');
  const typeFilter = document.getElementById('docs-type-filter');
  const statusFilter = document.getElementById('docs-status-filter');
  const libraryList = document.getElementById('docs-library-list');
  const editorPanel = document.getElementById('docs-editor-panel');

  let docs = [];
  let selectedDoc = null;
  let versions = [];

  async function loadDocuments(selectId = null) {
    if (docs.length === 0) {
      renderSkeletonList(libraryList, 3);
    }
    const qs = new URLSearchParams();
    if (searchInput.value.trim()) qs.set('search', searchInput.value.trim());
    if (typeFilter.value) qs.set('document_type', typeFilter.value);
    if (statusFilter.value) qs.set('document_status', statusFilter.value);

    let slowNoticeShown = false;
    const res = await authApiRequest(session, `/api/documents?${qs.toString()}`, {
      method: 'GET',
      onSlowRequest: (msg) => {
        slowNoticeShown = true;
        showAlert(alertBox, msg || 'Loading document library...', 'info');
      },
    });
    libraryList.removeAttribute('aria-busy');
    if (!res.success || !res.data) {
      clearContainer(libraryList);
      showAlert(alertBox, res.message || 'Could not load documents.', 'error');
      return;
    }
    if (slowNoticeShown) {
      clearAlert(alertBox);
    }
    docs = res.data.items || [];
    if (selectId) {
      selectedDoc = docs.find((d) => d.id === selectId) || null;
    } else if (selectedDoc) {
      selectedDoc = docs.find((d) => d.id === selectedDoc.id) || null;
    } else if (docs.length > 0) {
      selectedDoc = docs[0];
    }

    if (selectedDoc) {
      await loadVersions(selectedDoc.id);
    } else {
      versions = [];
    }
    renderLibrary();
    renderEditor();
  }

  async function loadVersions(docId) {
    const res = await authApiRequest(session, `/api/documents/${docId}/versions`, { method: 'GET' });
    versions = res.success && res.data ? res.data.items || [] : [];
  }

  function renderLibrary() {
    libraryList.removeAttribute('aria-busy');
    clearContainer(libraryList);
    if (docs.length === 0) {
      libraryList.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { className: 'card-text', textContent: 'No documents match your filters yet.' }),
          el('div', { style: 'margin-top: 0.75rem;' }, [
            el('a', { href: '/application-studio.html', className: 'btn btn-secondary btn-sm', textContent: 'Create in Application Studio' }),
          ]),
        ])
      );
      return;
    }

    docs.forEach((doc) => {
      const active = selectedDoc && selectedDoc.id === doc.id;
      libraryList.appendChild(
        el('div', {
          className: 'record-item',
          style: active ? 'border-color: var(--color-blue); background-color: var(--color-blue-subtle);' : '',
        }, [
          el('div', {}, [
            el('strong', { textContent: doc.document_title }),
            el('p', { className: 'card-text', textContent: `v${doc.current_version || 1} · ${formatDateTime(doc.updated_at)}` }),
            el('div', { style: 'display: flex; gap: 0.4rem; margin-top: 0.35rem; flex-wrap: wrap;' }, [
              el('span', { className: statusBadgeClass(doc.document_status), textContent: doc.document_status }),
              el('span', { className: 'status-badge', textContent: doc.document_type.replace(/_/g, ' ') }),
            ]),
          ]),
          el('div', { className: 'record-item-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              textContent: 'Open',
              onClick: async () => {
                selectedDoc = doc;
                await loadVersions(doc.id);
                renderLibrary();
                renderEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-danger btn-sm',
              textContent: 'Delete',
              onClick: async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                try {
                  const res = await authApiRequest(session, `/api/documents/${doc.id}`, { method: 'DELETE' });
                  if (!res.success) return showAlert(alertBox, res.message, 'error');
                  if (selectedDoc && selectedDoc.id === doc.id) selectedDoc = null;
                  await loadDocuments();
                } finally {
                  btn.disabled = false;
                }
              },
            }),
          ]),
        ])
      );
    });
  }

  function renderPreviewLinksRow(linksArray) {
    const cleaned = normalizeRecordLinks(linksArray);
    if (!cleaned.length) return null;
    const row = el('div', { className: 'doc-preview-entry-links' });
    cleaned.forEach((lnk) => {
      row.appendChild(createSafeExternalLink(lnk.label || lnk.url, lnk.url, 'doc-preview-link'));
    });
    return row;
  }

  function buildPreviewSheet(doc, content, tpl) {
    const sheet = el('div', { className: `doc-preview-sheet tpl-${tpl}` });
    const header = content.header || {};
    sheet.appendChild(el('h2', { textContent: header.full_name || doc.document_title }));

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

    if (content.summary) {
      sheet.appendChild(
        el('div', { className: 'doc-preview-section' }, [
          el('h3', { textContent: 'Professional Summary' }),
          el('p', { style: 'white-space: pre-line;', textContent: content.summary }),
        ])
      );
    }

    (content.sections || []).forEach((sec) => {
      const secNode = el('div', { className: 'doc-preview-section' }, [
        sec.heading ? el('h3', { textContent: sec.heading }) : null,
      ]);
      if (sec.body) secNode.appendChild(el('p', { style: 'white-space: pre-line;', textContent: sec.body }));
      const secLinksRow = renderPreviewLinksRow(sec.links || []);
      if (secLinksRow) secNode.appendChild(secLinksRow);

      (sec.entries || []).forEach((entry) => {
        const titleLine = [entry.title, entry.meta].filter(Boolean).join(' — ');
        if (titleLine) secNode.appendChild(el('p', { style: 'font-weight: 600; margin-top: 0.5rem;', textContent: titleLine }));
        const entryLinksRow = renderPreviewLinksRow(entry.links || []);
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

    (content.paragraphs || []).forEach((p) => {
      if (String(p || '').trim()) {
        sheet.appendChild(el('p', { style: 'margin-top: 0.65rem; white-space: pre-line;', textContent: p }));
      }
    });

    if (content.closing) {
      sheet.appendChild(el('p', { style: 'margin-top: 1rem; white-space: pre-line;', textContent: content.closing }));
    }

    return sheet;
  }

  function renderEditor() {
    clearContainer(editorPanel);
    if (!selectedDoc) {
      editorPanel.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { className: 'card-text', textContent: 'Select a document from the library to edit, switch templates, approve, restore versions, or download PDF/DOCX.' }),
        ])
      );
      return;
    }

    const content = structuredClone(selectedDoc.structured_content || {});
    const header = content.header || {};

    const previewBox = el('div', {});
    let refreshLivePreview = () => {};

    const titleIn = el('input', { type: 'text', className: 'form-input', value: selectedDoc.document_title || '' });
    const tplSel = el('select', { className: 'form-input' }, [
      el('option', { value: 'classic_professional', textContent: 'Classic Professional' }),
      el('option', { value: 'modern_minimalist', textContent: 'Modern Minimalist' }),
      el('option', { value: 'technical_engineering', textContent: 'Technical & Engineering' }),
      el('option', { value: 'graduate_entry_level', textContent: 'Graduate / Entry-Level' }),
    ]);
    tplSel.value = selectedDoc.template || 'classic_professional';

    const hdrName = el('input', { type: 'text', className: 'form-input', value: header.full_name || '' });
    const hdrHeadline = el('input', { type: 'text', className: 'form-input', value: header.headline || '' });
    const hdrEmail = el('input', { type: 'text', className: 'form-input', value: header.email || '' });
    const hdrPhone = el('input', { type: 'text', className: 'form-input', value: header.phone || '' });
    const hdrLoc = el('input', { type: 'text', className: 'form-input', value: header.location || '' });
    const hdrPortfolio = el('input', { type: 'url', className: 'form-input', value: header.portfolio_url || '', placeholder: 'https://...' });
    const hdrLinksEditor = createLinkEditorGroup({
      links: normalizeRecordLinks(header.links || [], '', 'Link'),
      titleLabel: 'Header Contact Links (LinkedIn, GitHub, Portfolio)',
      addButtonLabel: '+ Add Header Link',
      onChange: () => refreshLivePreview(),
    });

    const summaryArea = el('textarea', { className: 'form-input' });
    summaryArea.value = content.summary || '';

    const sections = Array.isArray(content.sections) ? content.sections : [];
    const sectionControls = sections.map((sec) => {
      const hIn = el('input', { type: 'text', className: 'form-input', value: sec.heading || '' });
      const bodyIn = el('textarea', { className: 'form-input' });
      bodyIn.value = sec.body || '';
      const bulletsIn = el('textarea', { className: 'form-input', placeholder: 'One bullet per line' });
      bulletsIn.value = (sec.bullets || []).join('\n');
      const secLinksEditor = createLinkEditorGroup({
        links: normalizeRecordLinks(sec.links || []),
        titleLabel: 'Section Links (Optional)',
        addButtonLabel: '+ Add Section Link',
        onChange: () => refreshLivePreview(),
      });

      const entryControls = (sec.entries || []).map((entry) => {
        const eTitle = el('input', { type: 'text', className: 'form-input', value: entry.title || '' });
        const eMeta = el('input', { type: 'text', className: 'form-input', value: entry.meta || '' });
        const eDesc = el('textarea', { className: 'form-input' });
        eDesc.value = entry.description || '';
        const eBullets = el('textarea', { className: 'form-input', placeholder: 'One bullet per line' });
        eBullets.value = (entry.bullets || []).join('\n');
        const eLinksEditor = createLinkEditorGroup({
          links: normalizeRecordLinks(entry.links || []),
          titleLabel: 'Entry Hyperlinks',
          addButtonLabel: '+ Add Entry Link',
          onChange: () => refreshLivePreview(),
        });
        return {
          recordId: entry.record_id || '',
          eTitle,
          eMeta,
          eDesc,
          eBullets,
          eLinksEditor,
        };
      });

      return { hIn, bodyIn, bulletsIn, secLinksEditor, entryControls, hadSecLinks: Boolean(sec.links && sec.links.length) };
    });

    const parasArea = el('textarea', { className: 'form-input', placeholder: 'Letter or statement paragraphs separated by a blank line' });
    parasArea.value = (content.paragraphs || []).join('\n\n');
    const closingArea = el('textarea', { className: 'form-input' });
    closingArea.value = content.closing || '';

    function collectEditedContent() {
      return {
        header: {
          ...header,
          full_name: hdrName.value.trim(),
          headline: hdrHeadline.value.trim(),
          email: hdrEmail.value.trim(),
          phone: hdrPhone.value.trim(),
          location: hdrLoc.value.trim(),
          portfolio_url: hdrPortfolio.value.trim(),
          links: hdrLinksEditor.getLinks(),
        },
        summary: summaryArea.value.trim(),
        sections: sectionControls.map((sc) => ({
          heading: sc.hIn.value.trim(),
          body: sc.bodyIn.value.trim(),
          bullets: sc.bulletsIn.value.split('\n').map((b) => b.trim()).filter(Boolean),
          links: sc.secLinksEditor.getLinks(),
          entries: sc.entryControls.map((ec) => ({
            record_id: ec.recordId || '',
            title: ec.eTitle.value.trim(),
            meta: ec.eMeta.value.trim(),
            description: ec.eDesc.value.trim(),
            bullets: ec.eBullets.value.split('\n').map((b) => b.trim()).filter(Boolean),
            links: ec.eLinksEditor.getLinks(),
          })),
        })),
        paragraphs: parasArea.value.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean),
        closing: closingArea.value.trim(),
      };
    }

    refreshLivePreview = function updatePreview() {
      clearContainer(previewBox);
      previewBox.appendChild(buildPreviewSheet(selectedDoc, collectEditedContent(), tplSel.value));
    };

    // Header actions toolbar (Approve, Export PDF, Export DOCX)
    const actionsBar = el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; margin-bottom: 1.25rem;' }, [
      el('div', { style: 'display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;' }, [
        el('span', { className: statusBadgeClass(selectedDoc.document_status), textContent: selectedDoc.document_status }),
        el('span', { className: 'status-badge', textContent: `Version ${selectedDoc.current_version || 1}` }),
      ]),
      el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.5rem;' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Approve for Use',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              const res = await authApiRequest(session, `/api/documents/${selectedDoc.id}/approve`, { method: 'POST' });
              if (!res.success) return showAlert(alertBox, res.message, 'error');
              showAlert(alertBox, 'Document marked as Approved.', 'success');
              await loadDocuments(selectedDoc.id);
            } finally {
              btn.disabled = false;
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Download PDF',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              await downloadAuthenticatedBlob(session, `/api/documents/${selectedDoc.id}/export?format=pdf`, 'document.pdf');
            } catch (err) {
              showAlert(alertBox, err.message, 'error');
            } finally {
              btn.disabled = false;
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Download DOCX',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              await downloadAuthenticatedBlob(session, `/api/documents/${selectedDoc.id}/export?format=docx`, 'document.docx');
            } catch (err) {
              showAlert(alertBox, err.message, 'error');
            } finally {
              btn.disabled = false;
            }
          },
        }),
      ]),
    ]);

    editorPanel.appendChild(actionsBar);

    const valInfo = selectedDoc.validation_info || {};
    const report = valInfo.grounding_report || null;
    if (report || (valInfo.grounding_notes && valInfo.grounding_notes.length)) {
      const verStatus = (report && report.verification_status) || valInfo.verification_status || 'verified';
      const verifiedClaims = (report && report.verified_claims) || [];
      const flaggedClaims = (report && report.flagged_claims) || [];
      const missingInfo = (report && report.missing_information) || [];
      const clarifications = (report && report.clarification_prompts) || [];
      const notes = valInfo.grounding_notes || [];

      editorPanel.appendChild(
        el('div', { className: 'card', style: 'background-color: var(--color-bg); margin-bottom: 1.25rem;' }, [
          el('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 0.5rem;' }, [
            el('h4', { className: 'card-title', style: 'margin-bottom: 0;', textContent: 'Factual Grounding & Review' }),
            el('span', {
              className: verStatus === 'verified' ? 'status-badge status-badge-success' : 'status-badge status-badge-warning',
              textContent: verStatus === 'verified' ? 'Verified Against Profile' : 'Needs Review',
            }),
          ]),
          notes.length
            ? el('p', { className: 'card-text', style: 'margin-bottom: 0.5rem;', textContent: `Summary: ${notes.join(' ')}` })
            : null,
          flaggedClaims.length
            ? el('div', { className: 'alert alert-warning', style: 'margin-bottom: 0.5rem;' }, [
                el('strong', { textContent: 'Claims requiring your confirmation:' }),
                el(
                  'ul',
                  { className: 'doc-preview-bullets', style: 'margin-top: 0.35rem;' },
                  flaggedClaims.map((f) => el('li', { textContent: `${f.location}: "${f.claim}" — ${f.reason}` }))
                ),
              ])
            : null,
          verifiedClaims.length
            ? el('ul', { className: 'doc-preview-bullets', style: 'margin-bottom: 0.5rem;' }, verifiedClaims.map((v) => el('li', { textContent: v.detail })))
            : null,
          missingInfo.length
            ? el('p', { className: 'card-text', style: 'margin-bottom: 0.35rem;', textContent: `Missing profile fields: ${missingInfo.join(' · ')}` })
            : null,
          clarifications.length
            ? el('p', { className: 'card-text', style: 'font-style: italic;', textContent: `Clarification prompt: ${clarifications.join(' ')}` })
            : null,
          report && report.disclaimer
            ? el('p', { className: 'card-text', style: 'margin-top: 0.5rem; font-size: 0.8125rem;', textContent: report.disclaimer })
            : null,
        ])
      );
    }

    const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Save Edits as New Version' });
    let saving = false;

    const form = el('form', {
      className: 'form-stack',
      onInput: refreshLivePreview,
      onSubmit: async (e) => {
        e.preventDefault();
        if (saving) return;
        clearAlert(alertBox);

        const pUrl = hdrPortfolio.value.trim();
        if (pUrl && !isSafeHttpUrl(pUrl)) {
          hdrPortfolio.focus();
          return showAlert(alertBox, 'Header Portfolio URL must start with http:// or https://.', 'error');
        }
        const validators = [hdrLinksEditor];
        sectionControls.forEach((sc) => {
          validators.push(sc.secLinksEditor);
          sc.entryControls.forEach((ec) => validators.push(ec.eLinksEditor));
        });
        for (let i = 0; i < validators.length; i += 1) {
          const errMsg = validators[i].validate();
          if (errMsg) return showAlert(alertBox, errMsg, 'error');
        }

        saving = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving Version...';
        try {
          const res = await authApiRequest(session, `/api/documents/${selectedDoc.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              document_title: titleIn.value.trim(),
              template: tplSel.value,
              structured_content: collectEditedContent(),
            }),
          });
          if (!res.success) return showAlert(alertBox, res.message, 'error');
          showAlert(alertBox, 'Changes saved as a new version.', 'success');
          await loadDocuments(selectedDoc.id);
        } finally {
          saving = false;
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Edits as New Version';
        }
      },
    }, [
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Document Title' }), titleIn]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Layout Template' }), tplSel]),
      ]),
      el('div', { className: 'form-row-3' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Header Name' }), hdrName]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Headline' }), hdrHeadline]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Location' }), hdrLoc]),
      ]),
      el('div', { className: 'form-row-3' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Email' }), hdrEmail]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Phone' }), hdrPhone]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Primary Portfolio URL' }), hdrPortfolio]),
      ]),
      hdrLinksEditor.element,
      el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Summary' }), summaryArea]),
    ]);

    tplSel.addEventListener('change', refreshLivePreview);

    sectionControls.forEach((sc, idx) => {
      const secBox = el('div', { className: 'card', style: 'background-color: var(--color-bg); padding: 1rem;' }, [
        el('div', { className: 'form-group', style: 'margin-bottom: 0.75rem;' }, [
          el('label', { className: 'form-label', textContent: `Section ${idx + 1} Heading` }),
          sc.hIn,
        ]),
      ]);
      if (sc.bodyIn.value || sc.entryControls.length === 0) {
        secBox.appendChild(
          el('div', { className: 'form-group', style: 'margin-bottom: 0.75rem;' }, [
            el('label', { className: 'form-label', textContent: 'Section Text' }),
            sc.bodyIn,
          ])
        );
      }
      if (sc.hadSecLinks || sc.entryControls.length === 0) {
        secBox.appendChild(sc.secLinksEditor.element);
      }
      sc.entryControls.forEach((ec) => {
        secBox.appendChild(
          el('div', { style: 'border-top: 1px solid var(--color-border); padding-top: 0.75rem; margin-top: 0.75rem;' }, [
            el('div', { className: 'form-row-2' }, [
              el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Entry Title' }), ec.eTitle]),
              el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Dates / Meta' }), ec.eMeta]),
            ]),
            ec.eLinksEditor.element,
            el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Description' }), ec.eDesc]),
            el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Bullets (one per line)' }), ec.eBullets]),
          ])
        );
      });
      if (sc.bulletsIn.value || sc.entryControls.length === 0) {
        secBox.appendChild(
          el('div', { className: 'form-group', style: 'margin-top: 0.5rem;' }, [
            el('label', { className: 'form-label', textContent: 'Section Bullets (one per line)' }),
            sc.bulletsIn,
          ])
        );
      }
      form.appendChild(secBox);
    });

    if (parasArea.value || sections.length === 0) {
      form.appendChild(el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Paragraphs' }), parasArea]));
    }
    if (closingArea.value || selectedDoc.document_type === 'cover_letter') {
      form.appendChild(el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Closing' }), closingArea]));
    }

    form.appendChild(el('div', { style: 'display: flex; gap: 0.75rem;' }, [saveBtn]));

    editorPanel.appendChild(form);
    editorPanel.appendChild(el('h3', { className: 'card-title', style: 'margin-top: 2rem;', textContent: 'Live Formatted Preview' }));
    refreshLivePreview();
    editorPanel.appendChild(previewBox);

    // Version history panel
    editorPanel.appendChild(el('h3', { className: 'card-title', style: 'margin-top: 2rem;', textContent: 'Version History' }));
    const verList = el('div', { className: 'record-list' });
    versions.forEach((v) => {
      verList.appendChild(
        el('div', { className: 'record-item' }, [
          el('div', {}, [
            el('strong', { textContent: `Version ${v.version_number}` }),
            el('p', { className: 'card-text', textContent: `${v.template_snapshot.replace(/_/g, ' ')} · ${formatDateTime(v.created_at)}` }),
          ]),
          v.version_number === selectedDoc.current_version
            ? el('span', { className: 'status-badge status-badge-success', textContent: 'Current' })
            : el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                textContent: 'Restore Version',
                onClick: async (e) => {
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  btn.textContent = 'Restoring...';
                  try {
                    const res = await authApiRequest(session, `/api/documents/${selectedDoc.id}/restore`, {
                      method: 'POST',
                      body: JSON.stringify({ version_number: v.version_number }),
                    });
                    if (!res.success) return showAlert(alertBox, res.message, 'error');
                    showAlert(alertBox, res.message, 'success');
                    await loadDocuments(selectedDoc.id);
                  } finally {
                    btn.disabled = false;
                    btn.textContent = 'Restore Version';
                  }
                },
              }),
        ])
      );
    });
    editorPanel.appendChild(verList);
  }

  let debounceTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => loadDocuments(), 250);
  });
  typeFilter.addEventListener('change', () => loadDocuments());
  statusFilter.addEventListener('change', () => loadDocuments());

  await loadDocuments(new URLSearchParams(window.location.search).get('doc'));
});
