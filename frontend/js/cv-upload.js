/**
 * CareerCraft AI — CV Upload, Hyperlink Extraction Review, Reprocessing & Profile Merge Controller
 */

import { enforceProtectedRoute } from './route-guard.js';
import { setCachedWorkspaceProfile } from './supabase-client.js';
import { clearAlert, showAlert } from './utils.js';
import {
  authApiRequest,
  clearContainer,
  createLinkEditorGroup,
  createSafeExternalLink,
  el,
  formatCvConfirmationStatus,
  formatCvParsingStatus,
  formatDateTime,
  isSafeHttpUrl,
  normalizeRecordLinks,
  renderSkeletonList,
  statusBadgeClass,
} from './workspace-utils.js';

export function isOnboardingEligible(profile) {
  const status = String((profile && profile.onboarding_status) || '').trim().toLowerCase();
  return status !== 'completed' && status !== 'skipped';
}

export function resolvePostCvConfirmRedirect(profile) {
  return isOnboardingEligible(profile) ? '/onboarding' : null;
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await enforceProtectedRoute();
  if (!ctx) return;

  const { session } = ctx;
  let currentProfile = ctx.profile || {};
  const alertBox = document.getElementById('cv-alert');
  const dropzone = document.getElementById('cv-dropzone');
  const fileInput = document.getElementById('cv-file-input');
  const uploadStatus = document.getElementById('cv-upload-status');
  const historyList = document.getElementById('cv-history-list');
  const reviewPanel = document.getElementById('cv-review-panel');

  let cvItems = [];
  let selectedCv = null;
  let parsingCvId = null;
  let confirmingCv = false;

  async function loadHistory(selectId = null) {
    if (cvItems.length === 0) {
      renderSkeletonList(historyList, 3);
    }
    let slowNoticeShown = false;
    const res = await authApiRequest(session, '/api/cv', {
      method: 'GET',
      onSlowRequest: (msg) => {
        slowNoticeShown = true;
        showAlert(alertBox, msg || 'Loading uploaded CVs...', 'info');
      },
    });
    historyList.removeAttribute('aria-busy');
    if (!res.success || !res.data) {
      clearContainer(historyList);
      showAlert(alertBox, res.message || 'Could not load uploaded CVs.', 'error');
      return;
    }
    if (slowNoticeShown) {
      clearAlert(alertBox);
    }
    cvItems = res.data.items || [];
    if (selectId) {
      selectedCv = cvItems.find((c) => c.id === selectId) || null;
    } else if (selectedCv) {
      selectedCv = cvItems.find((c) => c.id === selectedCv.id) || null;
    } else if (cvItems.length > 0) {
      selectedCv = cvItems[0];
    }
    renderHistory();
    renderReviewPanel();
  }

  let uploading = false;

  async function handleFileUpload(file) {
    if (!file || uploading) return;
    uploading = true;
    clearAlert(alertBox);
    uploadStatus.textContent = `Uploading "${file.name}"...`;

    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await authApiRequest(session, '/api/cv/upload', {
        method: 'POST',
        body: formData,
        onSlowRequest: () => {
          uploadStatus.textContent = `Uploading "${file.name}" (waking backend / extracting text & links)...`;
        },
      });

      uploadStatus.textContent = '';
      if (!res.success) {
        showAlert(alertBox, res.message || 'Upload failed.', 'error');
        return;
      }

      const item = res.data && res.data.item;
      const linkCount = (res.data && Array.isArray(res.data.extracted_links) && res.data.extracted_links.length) || 0;
      if (res.data && res.data.readable === false) {
        showAlert(alertBox, res.data.reason || 'Uploaded file could not be read for text.', 'error');
      } else {
        const linkMsg = linkCount ? ` (${linkCount} link${linkCount === 1 ? '' : 's'} detected)` : '';
        showAlert(alertBox, `CV uploaded securely${linkMsg}. Click "Parse with AI" to review extracted details and links.`, 'success');
      }
      await loadHistory(item ? item.id : null);
    } finally {
      uploading = false;
      uploadStatus.textContent = '';
    }
  }

  async function runParseOrReprocess(targetId, useReprocess = false) {
    if (parsingCvId) return;
    parsingCvId = targetId;
    clearAlert(alertBox);
    renderHistory();
    renderReviewPanel();
    try {
      const endpoint = useReprocess ? `/api/cv/${targetId}/reprocess` : '/api/cv/parse';
      const options = {
        method: 'POST',
        onSlowRequest: () => {
          showAlert(
            alertBox,
            'Extracting CV sections and hyperlinks... (this may take up to a minute if the backend is waking up).',
            'info'
          );
        },
      };
      if (!useReprocess) {
        options.body = JSON.stringify({ cv_id: targetId });
      }
      const res = await authApiRequest(session, endpoint, options);
      parsingCvId = null;
      if (!res.success) {
        await loadHistory(targetId);
        showAlert(alertBox, res.message || 'CV extraction failed.', 'error');
        return;
      }
      showAlert(alertBox, res.message, 'success');
      await loadHistory(targetId);
    } catch (err) {
      parsingCvId = null;
      renderHistory();
      renderReviewPanel();
      showAlert(alertBox, (err && err.message) || 'CV extraction failed.', 'error');
    } finally {
      if (parsingCvId === targetId) {
        parsingCvId = null;
      }
    }
  }

  function renderHistory() {
    historyList.removeAttribute('aria-busy');
    clearContainer(historyList);
    if (cvItems.length === 0) {
      historyList.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { className: 'card-text', textContent: 'No CVs uploaded yet.' }),
        ])
      );
      return;
    }

    cvItems.forEach((cv) => {
      const isSelected = selectedCv && selectedCv.id === cv.id;
      const isParsingThis = Boolean(parsingCvId === cv.id || cv.parsing_status === 'extracting');
      const effectiveParsingStatus = isParsingThis ? 'extracting' : cv.parsing_status;
      const card = el('div', {
        className: 'record-item',
        style: isSelected ? 'border-color: var(--color-blue); background-color: var(--color-blue-subtle);' : '',
      }, [
        el('div', {}, [
          el('strong', { textContent: cv.original_filename }),
          el('p', { className: 'card-text', textContent: formatDateTime(cv.created_at) }),
          el('div', { style: 'display: flex; gap: 0.4rem; margin-top: 0.4rem; flex-wrap: wrap;' }, [
            el('span', { className: statusBadgeClass(effectiveParsingStatus), textContent: formatCvParsingStatus(effectiveParsingStatus) }),
            el('span', { className: statusBadgeClass(cv.confirmation_status), textContent: formatCvConfirmationStatus(cv.confirmation_status, effectiveParsingStatus) }),
          ]),
        ]),
        el('div', { className: 'record-item-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            textContent: 'Inspect',
            onClick: () => {
              selectedCv = cv;
              renderHistory();
              renderReviewPanel();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            textContent: 'Delete',
            disabled: isParsingThis,
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                const res = await authApiRequest(session, `/api/cv/${cv.id}`, { method: 'DELETE' });
                if (!res.success) return showAlert(alertBox, res.message, 'error');
                if (selectedCv && selectedCv.id === cv.id) selectedCv = null;
                await loadHistory();
              } finally {
                btn.disabled = false;
              }
            },
          }),
        ]),
      ]);
      historyList.appendChild(card);
    });
  }

  function renderReviewPanel() {
    clearContainer(reviewPanel);
    if (!selectedCv) {
      reviewPanel.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { className: 'card-text', textContent: 'Upload or select a CV to parse and review its extracted details and links.' }),
        ])
      );
      return;
    }

    const extracted = selectedCv.extracted_data || {};
    const parsed = extracted.parsed || null;
    const rawExtractedLinks = Array.isArray(extracted.extracted_links) ? extracted.extracted_links : [];

    if (extracted.readable === false) {
      reviewPanel.appendChild(
        el('div', { className: 'alert alert-error' }, [
          el('strong', { textContent: 'Unreadable CV file: ' }),
          extracted.reason || 'Text could not be extracted from this file. Upload a text-based PDF/DOCX or enter your profile manually.',
        ])
      );
      return;
    }

    const isParsingThis = Boolean(parsingCvId === selectedCv.id || selectedCv.parsing_status === 'extracting');
    const effectiveParsingStatus = isParsingThis ? 'extracting' : selectedCv.parsing_status;
    const isFailed = !isParsingThis && selectedCv.parsing_status === 'failed';
    const actionLabel = isParsingThis
      ? 'Parsing CV...'
      : isFailed
        ? 'Retry AI Extraction'
        : parsed
          ? 'Re-extract Links & Reprocess'
          : 'Parse with AI';

    const topBar = el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; margin-bottom: 1.25rem; min-width: 0; max-width: 100%;' }, [
      el('div', { style: 'min-width: 0; max-width: 100%; flex: 1 1 auto;' }, [
        el('strong', { style: 'display: block; overflow-wrap: anywhere; word-break: break-word;', textContent: selectedCv.original_filename }),
        el('div', { style: 'display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap; margin-top: 0.35rem;' }, [
          el('span', { className: statusBadgeClass(effectiveParsingStatus), textContent: formatCvParsingStatus(effectiveParsingStatus) }),
          el('span', {
            className: 'card-text',
            textContent: formatCvConfirmationStatus(selectedCv.confirmation_status, effectiveParsingStatus),
          }),
          rawExtractedLinks.length
            ? el('span', { className: 'status-badge status-badge-info', textContent: `${rawExtractedLinks.length} Link${rawExtractedLinks.length === 1 ? '' : 's'} Detected` })
            : null,
        ]),
      ]),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: Boolean(parsingCvId),
        textContent: actionLabel,
        onClick: () => runParseOrReprocess(selectedCv.id, Boolean(parsed)),
      }),
    ]);
    reviewPanel.appendChild(topBar);

    if (isParsingThis) {
      reviewPanel.appendChild(
        el('div', { className: 'alert alert-info', role: 'status', style: 'margin-bottom: 1rem;' }, [
          el('strong', { textContent: 'Parsing CV with AI... ' }),
          'Extracting work history, education, skills, projects, certifications, and embedded hyperlinks for review.',
        ])
      );
    }

    if (isFailed) {
      reviewPanel.appendChild(
        el('div', { className: 'alert alert-error', style: 'margin-bottom: 1rem;' }, [
          el('strong', { textContent: 'Previous AI extraction failed: ' }),
          'Your uploaded CV is safely saved in private storage. Click "Retry AI Extraction" above to run extraction again without re-uploading.',
        ])
      );
    }

    if (!parsed) {
      if (!isFailed && !isParsingThis) {
        reviewPanel.appendChild(
          el('div', { className: 'empty-state' }, [
            el('p', {
              className: 'card-text',
              textContent: 'Click "Parse with AI" above to extract structured sections and embedded hyperlinks for your confirmation.',
            }),
          ])
        );
      }
      return;
    }

    const pInfo = structuredClone(parsed.personal_details || {});
    const overwriteChk = el('input', { type: 'checkbox' });
    const includePersonalChk = el('input', { type: 'checkbox', checked: true });
    const includeSummaryChk = el('input', { type: 'checkbox', checked: true });

    const portfolioIn = el('input', {
      type: 'url',
      className: 'form-input',
      placeholder: 'https://portfolio.example',
      value: pInfo.portfolio_url || '',
    });
    const personalLinkEditor = createLinkEditorGroup({
      links: normalizeRecordLinks(pInfo.professional_links || [], '', 'Link'),
      titleLabel: 'Detected Personal & Profile Links (LinkedIn, GitHub, Portfolio)',
      addButtonLabel: '+ Add Profile Link',
    });

    const expChecks = (parsed.experience || []).map((item) => ({
      item: structuredClone(item),
      chk: el('input', { type: 'checkbox', checked: true }),
      linkEditor: createLinkEditorGroup({
        links: normalizeRecordLinks(item.links || [], '', 'Link'),
        titleLabel: 'Experience Links',
        addButtonLabel: '+ Add Link',
      }),
    }));
    const eduChecks = (parsed.education || []).map((item) => ({
      item: structuredClone(item),
      chk: el('input', { type: 'checkbox', checked: true }),
      linkEditor: createLinkEditorGroup({
        links: normalizeRecordLinks(item.links || [], '', 'Link'),
        titleLabel: 'Education Links',
        addButtonLabel: '+ Add Link',
      }),
    }));
    const skillChecks = (parsed.skills || []).map((item) => ({
      item: structuredClone(item),
      chk: el('input', { type: 'checkbox', checked: true }),
    }));
    const projChecks = (parsed.projects || []).map((item) => ({
      item: structuredClone(item),
      chk: el('input', { type: 'checkbox', checked: true }),
      linkEditor: createLinkEditorGroup({
        links: normalizeRecordLinks(item.links || [], item.project_url || '', 'Project Link'),
        titleLabel: 'Project Links (Repository, Live Demo, Docs)',
        addButtonLabel: '+ Add Project Link',
      }),
    }));
    const certChecks = (parsed.certifications || []).map((item) => ({
      item: structuredClone(item),
      chk: el('input', { type: 'checkbox', checked: true }),
      linkEditor: createLinkEditorGroup({
        links: normalizeRecordLinks(item.links || [], item.credential_url || '', 'Verify Credential'),
        titleLabel: 'Credential Verification Links',
        addButtonLabel: '+ Add Credential Link',
      }),
    }));

    const mergeBtn = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Confirm & Merge into Career Profile' });
    const form = el('form', {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (confirmingCv || mergeBtn.disabled) return;
        clearAlert(alertBox);

        const pUrl = portfolioIn.value.trim();
        if (pUrl && !isSafeHttpUrl(pUrl)) {
          portfolioIn.focus();
          return showAlert(alertBox, 'Portfolio URL must use http:// or https://.', 'error');
        }

        const editorsToValidate = [
          personalLinkEditor,
          ...expChecks.filter((x) => x.chk.checked).map((x) => x.linkEditor),
          ...eduChecks.filter((x) => x.chk.checked).map((x) => x.linkEditor),
          ...projChecks.filter((x) => x.chk.checked).map((x) => x.linkEditor),
          ...certChecks.filter((x) => x.chk.checked).map((x) => x.linkEditor),
        ];
        for (let i = 0; i < editorsToValidate.length; i += 1) {
          const errMsg = editorsToValidate[i].validate();
          if (errMsg) return showAlert(alertBox, errMsg, 'error');
        }

        confirmingCv = true;
        mergeBtn.disabled = true;
        mergeBtn.textContent = 'Saving your profile...';
        let redirected = false;
        try {
          const personalPayload = includePersonalChk.checked
            ? {
                ...pInfo,
                portfolio_url: pUrl,
                professional_links: personalLinkEditor.getLinks(),
              }
            : {};

          const payload = {
            cv_id: selectedCv.id,
            overwrite_existing_fields: overwriteChk.checked,
            personal_details: personalPayload,
            professional_summary: includeSummaryChk.checked ? parsed.professional_summary || '' : '',
            career_objective: includeSummaryChk.checked ? parsed.career_objective || '' : '',
            languages: includePersonalChk.checked ? parsed.languages || [] : [],
            experience: expChecks
              .filter((x) => x.chk.checked)
              .map((x) => ({ ...x.item, links: x.linkEditor.getLinks() })),
            education: eduChecks
              .filter((x) => x.chk.checked)
              .map((x) => ({ ...x.item, links: x.linkEditor.getLinks() })),
            skills: skillChecks.filter((x) => x.chk.checked).map((x) => x.item),
            projects: projChecks
              .filter((x) => x.chk.checked)
              .map((x) => {
                const links = x.linkEditor.getLinks();
                return {
                  ...x.item,
                  project_url: links[0] ? links[0].url : '',
                  links,
                };
              }),
            certifications: certChecks
              .filter((x) => x.chk.checked)
              .map((x) => {
                const links = x.linkEditor.getLinks();
                return {
                  ...x.item,
                  credential_url: links[0] ? links[0].url : '',
                  links,
                };
              }),
            mark_fully_confirmed: true,
          };

          const res = await authApiRequest(session, '/api/cv/confirm', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          if (!res.success) {
            showAlert(alertBox, res.message || 'Merge failed.', 'error');
            return;
          }

          const backendProfile = res.data && res.data.profile ? res.data.profile : {};
          const mergedProfile = {
            ...currentProfile,
            ...backendProfile,
            full_name: backendProfile.full_name || currentProfile.full_name || personalPayload.full_name || '',
            onboarding_status: backendProfile.onboarding_status || currentProfile.onboarding_status || 'not_started',
          };
          currentProfile = mergedProfile;
          setCachedWorkspaceProfile(session.user.id, mergedProfile);

          const nextRoute = resolvePostCvConfirmRedirect(mergedProfile);
          if (nextRoute) {
            redirected = true;
            showAlert(alertBox, 'Profile saved. Redirecting to onboarding...', 'success');
            window.location.replace(nextRoute);
            return;
          }

          const counts = (res.data && res.data.merged_counts) || {};
          showAlert(
            alertBox,
            `Merged confirmed records into Career Profile (${counts.experience || 0} experience, ${counts.education || 0} education, ${counts.skills || 0} skills, ${counts.projects || 0} projects, ${counts.certifications || 0} certifications).`,
            'success'
          );
          await loadHistory(selectedCv.id);
        } finally {
          confirmingCv = false;
          if (!redirected) {
            mergeBtn.disabled = false;
            mergeBtn.textContent = 'Confirm & Merge into Career Profile';
          }
        }
      },
    });

    form.appendChild(
      el('div', { className: 'record-item', style: 'flex-direction: column; align-items: stretch;' }, [
        el('label', { style: 'display: flex; gap: 0.65rem; align-items: flex-start; width: 100%;' }, [
          includePersonalChk,
          el('div', {}, [
            el('strong', { textContent: 'Personal Details, Languages & Header Links' }),
            el('p', {
              className: 'card-text',
              textContent: [pInfo.full_name, pInfo.professional_title, pInfo.city, pInfo.country, pInfo.phone].filter(Boolean).join(' · ') || 'No personal fields extracted',
            }),
          ]),
        ]),
        el('div', { className: 'form-group', style: 'margin-top: 0.5rem;' }, [
          el('label', { className: 'form-label', textContent: 'Primary Portfolio / Website URL' }),
          portfolioIn,
        ]),
        personalLinkEditor.element,
      ])
    );

    if (parsed.professional_summary || parsed.career_objective) {
      form.appendChild(
        el('div', { className: 'record-item' }, [
          el('label', { style: 'display: flex; gap: 0.65rem; align-items: flex-start; width: 100%;' }, [
            includeSummaryChk,
            el('div', {}, [
              el('strong', { textContent: 'Professional Summary / Objective' }),
              el('p', { className: 'card-text', textContent: parsed.professional_summary || parsed.career_objective }),
            ]),
          ]),
        ])
      );
    }

    const isCompactViewport = typeof window !== 'undefined' && window.innerWidth <= 768;

    const createDisclosureSection = (summaryText, contentNodes, openByDefault = !isCompactViewport) => {
      const detailsEl = el('details', { className: 'cv-disclosure', ...(openByDefault ? { open: true } : {}) }, [
        el('summary', { className: 'cv-disclosure-summary', textContent: summaryText }),
        el('div', { className: 'cv-disclosure-body' }, contentNodes),
      ]);
      return detailsEl;
    };

    const addGroup = (title, entries, formatter, includeLinkEditor = true) => {
      if (!entries.length) return;
      const list = el('div', { className: 'record-list' });
      entries.forEach((entryObj) => {
        const { item, chk, linkEditor } = entryObj;
        const inner = el('div', { style: 'flex: 1 1 auto; min-width: 0;' }, [
          ...formatter(item),
          includeLinkEditor && linkEditor ? el('div', { style: 'margin-top: 0.6rem;' }, [linkEditor.element]) : null,
        ]);
        list.appendChild(
          el('div', { className: 'record-item', style: 'align-items: flex-start;' }, [
            el('div', { style: 'display: flex; gap: 0.65rem; align-items: flex-start; width: 100%; min-width: 0;' }, [
              chk,
              inner,
            ]),
          ])
        );
      });
      form.appendChild(createDisclosureSection(`${title} (${entries.length})`, [list]));
    };

    addGroup('Experience', expChecks, (ex) => [
      el('strong', { textContent: `${ex.job_title || 'Role'} — ${ex.employer || 'Employer'}` }),
      el('p', { className: 'card-text', textContent: `${ex.start_date || '?'} to ${ex.is_current ? 'Present' : ex.end_date || '?'}` }),
    ]);
    addGroup('Education', eduChecks, (ed) => [
      el('strong', { textContent: `${ed.qualification || 'Qualification'} — ${ed.institution || 'Institution'}` }),
      el('p', { className: 'card-text', textContent: ed.field_of_study || '' }),
    ]);
    addGroup('Skills', skillChecks, (sk) => [
      el('strong', { textContent: `${sk.skill_name} (${sk.skill_category || 'technical'})` }),
    ], false);
    addGroup('Projects', projChecks, (pr) => [
      el('strong', { textContent: pr.project_title || 'Project' }),
      el('p', { className: 'card-text', textContent: pr.description || '' }),
    ]);
    addGroup('Certifications', certChecks, (ct) => [
      el('strong', { textContent: `${ct.certification_name} — ${ct.issuing_organisation}` }),
    ]);

    // Unassociated detected links review & manual reassignment section
    const unassociated = Array.isArray(parsed.unassociated_links) ? parsed.unassociated_links : [];
    if (unassociated.length > 0) {
      const targetOptions = [
        { value: '', label: 'Keep unassigned (do not merge)' },
        { value: 'profile', label: 'Assign to Personal Profile Header Links' },
        ...projChecks.map((p, idx) => ({ value: `project:${idx}`, label: `Project: ${p.item.project_title || `#${idx + 1}`}` })),
        ...certChecks.map((c, idx) => ({ value: `cert:${idx}`, label: `Certification: ${c.item.certification_name || `#${idx + 1}`}` })),
        ...expChecks.map((e, idx) => ({ value: `exp:${idx}`, label: `Experience: ${e.item.job_title || e.item.employer || `#${idx + 1}`}` })),
        ...eduChecks.map((ed, idx) => ({ value: `edu:${idx}`, label: `Education: ${ed.item.qualification || `#${idx + 1}`}` })),
      ];

      const unassocList = el('div', { className: 'record-list' });
      unassociated.forEach((lnk) => {
        if (!lnk || !lnk.url) return;
        const labelInput = el('input', { type: 'text', className: 'form-input', value: lnk.label || 'Link' });
        const assignSel = el('select', { className: 'form-input' }, targetOptions.map((opt) => el('option', { value: opt.value, textContent: opt.label })));
        const assignBtn = el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Assign',
          onClick: () => {
            const target = assignSel.value;
            if (!target) return;
            const linkPayload = {
              label: labelInput.value.trim() || lnk.label || 'Link',
              url: lnk.url,
              category: lnk.category || 'other',
              confirmed: true,
            };
            if (target === 'profile') {
              personalLinkEditor.addLink(linkPayload);
            } else if (target.startsWith('project:')) {
              const idx = Number(target.split(':')[1]);
              if (projChecks[idx]) projChecks[idx].linkEditor.addLink(linkPayload);
            } else if (target.startsWith('cert:')) {
              const idx = Number(target.split(':')[1]);
              if (certChecks[idx]) certChecks[idx].linkEditor.addLink(linkPayload);
            } else if (target.startsWith('exp:')) {
              const idx = Number(target.split(':')[1]);
              if (expChecks[idx]) expChecks[idx].linkEditor.addLink(linkPayload);
            } else if (target.startsWith('edu:')) {
              const idx = Number(target.split(':')[1]);
              if (eduChecks[idx]) eduChecks[idx].linkEditor.addLink(linkPayload);
            }
            card.remove();
          },
        });
        const card = el('div', { className: 'link-review-card' }, [
          el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; align-items: center;' }, [
            createSafeExternalLink(lnk.label || lnk.url, lnk.url),
            el('span', { className: 'status-badge', textContent: (lnk.category || 'other').replace(/_/g, ' ') }),
          ]),
          lnk.context ? el('p', { className: 'card-text', textContent: lnk.context }) : null,
          el('div', { className: 'link-editor-row' }, [labelInput, assignSel, assignBtn]),
        ]);
        unassocList.appendChild(card);
      });
      form.appendChild(
        createDisclosureSection(
          `Unassigned Detected Links (${unassociated.length})`,
          [
            el('p', { className: 'card-text', style: 'margin-bottom: 0.6rem;', textContent: 'Review these links detected in your CV and assign them to your Profile, a Project, a Certification, or an Experience entry before merging.' }),
            unassocList,
          ],
          true
        )
      );
    }

    form.appendChild(
      el('label', { style: 'display: flex; gap: 0.5rem; align-items: center; margin-top: 0.5rem; font-size: 0.875rem;' }, [
        overwriteChk,
        'Overwrite existing confirmed personal/summary fields if already populated (default: fill empty fields only)',
      ])
    );

    const actionNodes = [mergeBtn];
    if (!isOnboardingEligible(currentProfile)) {
      actionNodes.push(el('a', { href: '/profile', className: 'btn btn-secondary', textContent: 'Open Career Profile' }));
    }
    form.appendChild(
      el('div', { style: 'display: flex; gap: 0.75rem; flex-wrap: wrap; margin-top: 0.5rem;' }, actionNodes)
    );

    reviewPanel.appendChild(form);
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) {
      handleFileUpload(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  await loadHistory();
});
