/**
 * CareerCraft AI — Connected 6-Stage Application Workspace
 */

import { enforceProtectedRoute } from './route-guard.js';
import { setCachedWorkspaceProfile } from './supabase-client.js';
import { clearAlert, showAlert } from './utils.js';
import {
  authApiRequest,
  buildDocumentPreviewSheet,
  buildPersonalisedFilename,
  clearContainer,
  createLinkEditorGroup,
  createSafeExternalLink,
  createZoomablePreviewPanel,
  downloadAuthenticatedBlob,
  el,
  formatDateTime,
  formatShortDate,
  isSafeHttpUrl,
  normalizeRecordLinks,
  statusBadgeClass,
} from './workspace-utils.js';

const STAGES = [
  { id: 1, label: '1. Career Profile' },
  { id: 2, label: '2. Job Details' },
  { id: 3, label: '3. Job Analysis' },
  { id: 4, label: '4. Documents' },
  { id: 5, label: '5. Review & Approve' },
  { id: 6, label: '6. Download & Track' },
];

const DOC_TYPE_OPTIONS = [
  { value: 'cv', label: 'Tailored CV' },
  { value: 'cover_letter', label: 'Cover Letter' },
  { value: 'screening_response', label: 'Screening Question Responses' },
  { value: 'personal_statement', label: 'Personal Statement' },
  { value: 'statement_of_purpose', label: 'Statement of Purpose' },
  { value: 'professional_bio', label: 'Professional Bio' },
  { value: 'other', label: 'Supporting Note' },
];

const TEMPLATE_OPTIONS = [
  { value: 'classic_professional', label: 'Classic Professional', desc: 'Traditional serif headings & structured sections' },
  { value: 'modern_minimalist', label: 'Modern Minimalist', desc: 'Clean sans-serif hierarchy with blue accents' },
  { value: 'technical_engineering', label: 'Technical & Engineering', desc: 'Skills, architecture & project-forward layout' },
  { value: 'graduate_entry_level', label: 'Graduate / Entry-Level', desc: 'Highlights education, projects & transferable skills' },
];

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await enforceProtectedRoute();
  if (!ctx) return;

  const { session } = ctx;
  const alertBox = document.getElementById('studio-alert');
  const stageHost = document.getElementById('studio-stage-host');
  const stepperEl = document.getElementById('studio-stepper');
  const mobileStepLabelEl = document.getElementById('studio-mobile-step-label');
  const mobileProgressFillEl = document.getElementById('studio-mobile-progress-fill');
  const mobileStageToggleBtn = document.getElementById('studio-mobile-stage-toggle');
  const saveStatusEl = document.getElementById('studio-save-status');
  const breadcrumbTitleEl = document.getElementById('studio-breadcrumb-title');

  const params = new URLSearchParams(window.location.search);

  const state = {
    applicationId: params.get('app') || '',
    application: null,
    profileBundle: null,
    cvHistory: [],
    pendingCvUpload: null,
    pendingParsedCv: null,
    savedJobs: [],
    job: null,
    analysis: null,
    compatibility: null,
    compatibilityWarning: '',
    docs: [],
    selectedDocId: '',
    failedDocTypes: [],
    stage5MobilePane: 'edit',
    stage: Number(params.get('stage') || '1') || 1,
    completedStages: new Set(),
    jobFormDraft: null,
    docGenSelection: {
      template: 'classic_professional',
      tone: 'professional',
      docTypes: ['cv', 'cover_letter'],
      additionalContext: '',
    },
  };

  function setSaveStatus(text) {
    if (saveStatusEl) saveStatusEl.textContent = text || '';
  }

  function hasProfileDetails(bundle = state.profileBundle) {
    if (!bundle) return false;
    const p = bundle.profile || {};
    return Boolean(
      (p.professional_summary && p.professional_summary.trim()) ||
        (bundle.experience || []).length ||
        (bundle.education || []).length ||
        (bundle.skills || []).length ||
        (bundle.projects || []).length ||
        (bundle.certifications || []).length
    );
  }

  function computeHighestUnlockedStage() {
    const profileReady = hasProfileDetails() || state.completedStages.has(1) || Boolean(state.job && state.job.id);
    if (!profileReady) return 1;

    const jobReady = Boolean(state.job && state.job.id && (state.analysis || state.completedStages.has(2)));
    if (!jobReady) return 2;

    const analysisReviewed = state.completedStages.has(3) || state.docs.length > 0 || Number(state.application && state.application.workflow_stage) >= 4;
    if (!analysisReviewed) return 3;

    const hasDocs = state.docs.length > 0 || state.completedStages.has(4);
    if (!hasDocs) return 4;

    const readyOrApproved =
      state.completedStages.has(5) ||
      state.docs.some((d) => d.document_status === 'approved') ||
      (state.application && (state.application.status === 'Ready to Apply' || state.application.status === 'Applied'));
    return readyOrApproved ? 6 : 5;
  }

  function syncCompletedFromApp(app) {
    if (!app) return;
    if (Array.isArray(app.completed_stages)) {
      app.completed_stages.forEach((n) => {
        const num = Number(n);
        if (num >= 1 && num <= 6) state.completedStages.add(num);
      });
    }
    if (hasProfileDetails()) state.completedStages.add(1);
    if (app.job_opportunity_id && state.analysis) state.completedStages.add(2);
    if (state.docs.length > 0) {
      state.completedStages.add(3);
      state.completedStages.add(4);
    }
    if (app.status === 'Ready to Apply' || app.status === 'Applied' || state.docs.some((d) => d.document_status === 'approved')) {
      state.completedStages.add(5);
    }
    if (app.status === 'Applied') state.completedStages.add(6);
  }

  function updateUrlAndHeader() {
    const nextUrl = new URL(window.location.href);
    const cleanPathname =
      nextUrl.pathname === '/application-studio.html' || nextUrl.pathname === '/application-studio'
        ? '/applications/new'
        : nextUrl.pathname;
    if (state.applicationId) {
      nextUrl.searchParams.set('app', state.applicationId);
    }
    nextUrl.searchParams.set('stage', String(state.stage));
    nextUrl.searchParams.delete('new');
    window.history.replaceState({}, '', `${cleanPathname}?${nextUrl.searchParams.toString()}`);

    const roleTitle = (state.job && state.job.job_title) || (state.application && state.application.job_title) || '';
    const compName = (state.job && state.job.company_name) || (state.application && state.application.company_name) || '';
    if (breadcrumbTitleEl) {
      const cleanTitle = roleTitle && roleTitle !== 'Draft Application' ? roleTitle : 'New Application';
      breadcrumbTitleEl.textContent = compName && compName !== 'Target Company' ? `${cleanTitle} — ${compName}` : cleanTitle;
    }

    const highest = computeHighestUnlockedStage();
    stepperEl.querySelectorAll('.workflow-step-btn').forEach((btn) => {
      const st = Number(btn.dataset.stage || '1');
      const isActive = st === state.stage;
      const isDone = state.completedStages.has(st) && !isActive;
      const locked = st > highest && !state.completedStages.has(st);
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-done', isDone);
      btn.classList.toggle('is-locked', locked);
      btn.disabled = locked;
      btn.setAttribute('aria-current', isActive ? 'step' : 'false');
    });

    const stageMeta = STAGES.find((s) => s.id === state.stage) || STAGES[0];
    const stageShortTitle = stageMeta.label.replace(/^\d+\.\s*/, '');
    if (mobileStepLabelEl) {
      mobileStepLabelEl.textContent = `Step ${state.stage} of ${STAGES.length} — ${stageShortTitle}`;
    }
    if (mobileProgressFillEl) {
      mobileProgressFillEl.style.width = `${Math.round((state.stage / STAGES.length) * 100)}%`;
    }
  }

  async function ensureDraftExists(targetStage = state.stage, doneList = []) {
    const mergedDone = Array.from(new Set([...Array.from(state.completedStages), ...doneList])).filter((n) => n >= 1 && n <= 6);
    const payload = {
      ...(state.applicationId ? { application_id: state.applicationId } : {}),
      ...(state.job && state.job.id ? { job_opportunity_id: state.job.id } : {}),
      ...(state.job && state.job.company_name ? { company_name: state.job.company_name } : {}),
      ...(state.job && state.job.job_title ? { job_title: state.job.job_title } : {}),
      ...(state.job && state.job.job_url ? { job_url: state.job.job_url } : {}),
      ...(state.job && state.job.application_deadline ? { application_deadline: state.job.application_deadline } : {}),
      workflow_stage: targetStage,
      completed_stages: mergedDone,
    };

    const res = await authApiRequest(session, '/api/applications/draft', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success && res.data && res.data.item) {
      state.application = res.data.item;
      state.applicationId = res.data.item.id;
      syncCompletedFromApp(res.data.item);
      setSaveStatus('Draft saved');
      updateUrlAndHeader();
      return res.data.item;
    }
    return null;
  }

  async function persistStageProgress(nextStage, markDone = []) {
    markDone.forEach((n) => state.completedStages.add(n));
    if (!state.applicationId) {
      await ensureDraftExists(nextStage, markDone);
      return;
    }
    const mergedDone = Array.from(state.completedStages).sort((a, b) => a - b);
    const res = await authApiRequest(session, `/api/applications/${state.applicationId}`, {
      method: 'PUT',
      body: JSON.stringify({
        workflow_stage: nextStage,
        completed_stages: mergedDone,
        document_ids: state.docs.map((d) => d.id).filter(Boolean),
      }),
    });
    if (res.success && res.data && res.data.item) {
      state.application = res.data.item;
      setSaveStatus('Progress saved');
    }
  }

  async function goToStage(nextStage, { persist = true, markDone = [] } = {}) {
    clearAlert(alertBox);
    markDone.forEach((n) => state.completedStages.add(n));
    const highest = computeHighestUnlockedStage();
    const clamped = Math.max(1, Math.min(nextStage, Math.max(highest, nextStage <= highest ? nextStage : highest)));
    state.stage = clamped;
    if (persist && state.applicationId) {
      await persistStageProgress(clamped, markDone);
    }
    updateUrlAndHeader();
    renderCurrentStage();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  if (mobileStageToggleBtn && stepperEl) {
    mobileStageToggleBtn.addEventListener('click', () => {
      const open = !stepperEl.classList.contains('is-mobile-open');
      stepperEl.classList.toggle('is-mobile-open', open);
      mobileStageToggleBtn.setAttribute('aria-expanded', String(open));
      mobileStageToggleBtn.textContent = open ? 'Hide Steps' : 'All Steps';
    });
  }

  stepperEl.querySelectorAll('.workflow-step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.stage || '1');
      if (btn.disabled) return;
      if (stepperEl.classList.contains('is-mobile-open')) {
        stepperEl.classList.remove('is-mobile-open');
        if (mobileStageToggleBtn) {
          mobileStageToggleBtn.setAttribute('aria-expanded', 'false');
          mobileStageToggleBtn.textContent = 'All Steps';
        }
      }
      goToStage(target, { persist: Boolean(state.applicationId) });
    });
  });

  async function bootstrapWorkspace() {
    setSaveStatus('Loading workspace...');
    const isFreshNew = params.get('new') === '1';
    const jobParam = params.get('job') || '';
    const requestedStage = Number(params.get('stage') || '0') || 0;

    if (state.applicationId && !isFreshNew) {
      const wsRes = await authApiRequest(session, `/api/applications/${state.applicationId}/workspace`, {
        method: 'GET',
        onSlowRequest: () => showAlert(alertBox, 'Loading your saved application draft...', 'info'),
      });
      if (!wsRes.success || !wsRes.data) {
        showAlert(alertBox, wsRes.message || 'Could not load that application draft.', 'error');
        state.applicationId = '';
      } else {
        clearAlert(alertBox);
        state.application = wsRes.data.application;
        state.profileBundle = wsRes.data.profile;
        state.job = wsRes.data.job;
        state.analysis = wsRes.data.analysis;
        state.compatibility = (state.analysis && state.analysis.compatibility_results) || null;
        state.docs = wsRes.data.documents || [];
        if (!state.selectedDocId && state.docs.length > 0) {
          state.selectedDocId = state.docs[0].id;
        }
        const [cvRes, jobsRes] = await Promise.all([
          authApiRequest(session, '/api/cv', { method: 'GET' }),
          authApiRequest(session, '/api/jobs', { method: 'GET' }),
        ]);
        state.cvHistory = cvRes.success && cvRes.data ? cvRes.data.items || [] : [];
        state.savedJobs = jobsRes.success && jobsRes.data ? jobsRes.data.items || [] : [];
        syncCompletedFromApp(state.application);

        const defaultStage = Number(state.application.workflow_stage || 1) || 1;
        const highest = computeHighestUnlockedStage();
        state.stage = requestedStage ? Math.min(requestedStage, highest) : Math.min(defaultStage, highest);
        setSaveStatus('Draft synced');
        updateUrlAndHeader();
        renderCurrentStage();
        return;
      }
    }

    // New application or ?job=<id> entry
    const [profRes, cvRes, jobsRes] = await Promise.all([
      authApiRequest(session, '/api/profile', {
        method: 'GET',
        onSlowRequest: () => showAlert(alertBox, 'Loading your career profile...', 'info'),
      }),
      authApiRequest(session, '/api/cv', { method: 'GET' }),
      authApiRequest(session, '/api/jobs', { method: 'GET' }),
    ]);
    clearAlert(alertBox);

    if (profRes.success && profRes.data) {
      state.profileBundle = profRes.data;
    }
    state.cvHistory = cvRes.success && cvRes.data ? cvRes.data.items || [] : [];
    state.savedJobs = jobsRes.success && jobsRes.data ? jobsRes.data.items || [] : [];

    if (jobParam && !isFreshNew) {
      const matchedJob = state.savedJobs.find((j) => j.id === jobParam);
      if (matchedJob) {
        state.job = matchedJob;
        state.analysis = matchedJob.latest_analysis || null;
        state.compatibility = (state.analysis && state.analysis.compatibility_results) || null;
        const draft = await ensureDraftExists(state.analysis ? 3 : 2, hasProfileDetails() ? [1] : []);
        if (draft) {
          // Reload full workspace once if documents already exist for this job
          const wsRes = await authApiRequest(session, `/api/applications/${draft.id}/workspace`, { method: 'GET' });
          if (wsRes.success && wsRes.data) {
            state.application = wsRes.data.application;
            state.docs = wsRes.data.documents || [];
            if (!state.selectedDocId && state.docs.length > 0) state.selectedDocId = state.docs[0].id;
            syncCompletedFromApp(state.application);
          }
        }
      }
    }

    if (hasProfileDetails()) {
      state.completedStages.add(1);
    }

    const highest = computeHighestUnlockedStage();
    if (requestedStage) {
      state.stage = Math.min(requestedStage, highest);
      if (requestedStage > highest) {
        showAlert(alertBox, 'Complete the earlier step before jumping ahead to that stage.', 'info');
      }
    } else if (state.job && state.analysis) {
      state.stage = Math.min(3, highest);
    } else {
      // Land on Stage 1 cleanly so user confirms readiness (or jumps straight to Stage 2 in one click)
      state.stage = 1;
    }

    setSaveStatus(state.applicationId ? 'Draft synced' : 'Ready');
    updateUrlAndHeader();
    renderCurrentStage();
  }

  /* ======================================================================
   * STAGE 1 — CAREER PROFILE & INLINE CV PREPARATION
   * ====================================================================== */
  function renderStage1() {
    const bundle = state.profileBundle || {};
    const profile = bundle.profile || {};
    const ready = hasProfileDetails(bundle);
    const linkCount =
      normalizeRecordLinks(profile.links || [], profile.portfolio_url || '', 'Portfolio').length +
      (bundle.projects || []).reduce((n, p) => n + normalizeRecordLinks(p.links || [], p.project_url || '', 'Project').length, 0) +
      (bundle.experience || []).reduce((n, e) => n + normalizeRecordLinks(e.links || []).length, 0);

    const card = el('section', { className: 'card' }, [
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: var(--space-4);' }, [
        el('div', {}, [
          el('h2', { className: 'card-title', textContent: '1. Verify Your Career Profile' }),
          el('p', {
            className: 'card-text',
            textContent: ready
              ? 'Your confirmed career details are ready to ground every generated document with zero invented claims.'
              : 'Upload an existing CV or enter your core background details below so CareerCraft can tailor accurate documents.',
          }),
        ]),
        el('span', {
          className: ready ? 'status-badge status-badge-success' : 'status-badge status-badge-warning',
          textContent: ready ? 'Profile Ready' : 'Profile Incomplete',
        }),
      ]),
    ]);

    if (ready) {
      card.appendChild(
        el('div', { className: 'stats-grid', style: 'margin-bottom: var(--space-5);' }, [
          el('div', { className: 'stat-card' }, [
            el('div', { className: 'stat-label', textContent: 'Experience Entries' }),
            el('div', { className: 'stat-value', textContent: String((bundle.experience || []).length) }),
          ]),
          el('div', { className: 'stat-card' }, [
            el('div', { className: 'stat-label', textContent: 'Education' }),
            el('div', { className: 'stat-value', textContent: String((bundle.education || []).length) }),
          ]),
          el('div', { className: 'stat-card' }, [
            el('div', { className: 'stat-label', textContent: 'Skills' }),
            el('div', { className: 'stat-value', textContent: String((bundle.skills || []).length) }),
          ]),
          el('div', { className: 'stat-card' }, [
            el('div', { className: 'stat-label', textContent: 'Verified Links' }),
            el('div', { className: 'stat-value', textContent: String(linkCount) }),
          ]),
        ])
      );

      if (profile.professional_summary) {
        card.appendChild(
          el('div', { className: 'record-item', style: 'margin-bottom: var(--space-4); background-color: var(--color-bg);' }, [
            el('div', {}, [
              el('strong', { textContent: profile.full_name || 'Candidate Profile' }),
              profile.target_role ? el('p', { className: 'card-text', textContent: profile.target_role }) : null,
              el('p', { className: 'card-text', style: 'margin-top: 0.35rem;', textContent: profile.professional_summary }),
            ]),
            el('div', { className: 'record-item-actions' }, [
              el('a', { href: '/profile', className: 'btn btn-secondary btn-sm', textContent: 'Edit Full Profile' }),
            ]),
          ])
        );
      }
    }

    // Inline CV Upload + Extraction section
    const fileInput = el('input', {
      type: 'file',
      accept: '.pdf,.docx,.txt',
      hidden: true,
    });
    const uploadWrap = el('div', { className: 'card', style: 'background-color: var(--color-bg); margin-bottom: var(--space-5);' }, [
      el('h3', { className: 'card-title', textContent: ready ? 'Update from a Newer CV (Optional)' : 'Upload Your CV for Instant Extraction' }),
      el('p', {
        className: 'card-text',
        style: 'margin-bottom: var(--space-3);',
        textContent: 'Supports PDF, DOCX, and TXT (up to 10 MB). Hyperlinks inside your CV are preserved automatically.',
      }),
      fileInput,
      el('div', { style: 'display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center;' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Choose & Parse CV File',
          onClick: () => fileInput.click(),
        }),
        el('a', { href: '/my-cvs', className: 'btn btn-secondary btn-sm', textContent: 'Open Full CV Importer' }),
      ]),
    ]);

    const inlineReviewArea = el('div', { style: 'margin-top: var(--space-4);' });
    uploadWrap.appendChild(inlineReviewArea);

    function renderInlineParsedReview() {
      clearContainer(inlineReviewArea);
      if (!state.pendingParsedCv || !state.pendingCvUpload) return;

      const parsed = state.pendingParsedCv;
      const summaryIn = el('textarea', { className: 'form-input', rows: '3' });
      summaryIn.value = parsed.professional_summary || '';
      const confirmBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        textContent: 'Confirm & Save Extracted Details',
      });

      let confirmingInline = false;
      confirmBtn.addEventListener('click', async () => {
        if (confirmingInline || confirmBtn.disabled) return;
        confirmingInline = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Saving your profile...';
        try {
          const confirmPayload = {
            cv_id: state.pendingCvUpload.id,
            overwrite_existing_fields: !ready,
            personal_details: parsed.personal_details || parsed.profile || {},
            professional_summary: summaryIn.value.trim(),
            career_objective: parsed.career_objective || '',
            languages: parsed.languages || [],
            experience: parsed.experience || [],
            education: parsed.education || [],
            skills: parsed.skills || [],
            projects: parsed.projects || [],
            certifications: parsed.certifications || [],
            mark_fully_confirmed: true,
          };
          const res = await authApiRequest(session, '/api/cv/confirm', {
            method: 'POST',
            body: JSON.stringify(confirmPayload),
          });
          if (!res.success) {
            showAlert(alertBox, res.message || 'Could not confirm extracted profile.', 'error');
            return;
          }
          if (res.data && res.data.profile_bundle) {
            state.profileBundle = res.data.profile_bundle;
          } else {
            await refreshProfileBundle();
          }
          if (res.data && res.data.profile) {
            setCachedWorkspaceProfile(session.user.id, res.data.profile);
          }
          state.pendingParsedCv = null;
          state.pendingCvUpload = null;
          state.completedStages.add(1);
          showAlert(alertBox, 'Career profile updated from your CV.', 'success');
          renderCurrentStage();
        } finally {
          confirmingInline = false;
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Confirm & Save Extracted Details';
        }
      });

      inlineReviewArea.appendChild(
        el('div', { className: 'record-item', style: 'flex-direction: column; align-items: stretch; background-color: var(--color-surface);' }, [
          el('strong', { textContent: `Review Extracted Facts (${state.pendingCvUpload.original_filename})` }),
          el('p', {
            className: 'card-text',
            textContent: `Found ${(parsed.experience || []).length} role(s), ${(parsed.education || []).length} education record(s), ${(parsed.skills || []).length} skill(s), and ${(parsed.projects || []).length} project(s).`,
          }),
          el('div', { className: 'form-group', style: 'margin-top: 0.5rem;' }, [
            el('label', { className: 'form-label', textContent: 'Extracted Summary (editable before saving)' }),
            summaryIn,
          ]),
          el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.5rem;' }, [
            confirmBtn,
            el('a', { href: '/my-cvs', className: 'btn btn-secondary btn-sm', textContent: 'Edit All Sections in Full Importer' }),
          ]),
        ])
      );
    }

    renderInlineParsedReview();

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      clearAlert(alertBox);
      if (file.size > 10 * 1024 * 1024) {
        showAlert(alertBox, 'File exceeds the 10 MB limit.', 'error');
        return;
      }
      const fd = new FormData();
      fd.append('file', file);

      showAlert(alertBox, 'Uploading and parsing your CV...', 'info');
      const upRes = await authApiRequest(session, '/api/cv/upload', {
        method: 'POST',
        body: fd,
        onSlowRequest: () => showAlert(alertBox, 'Uploading CV securely... Please wait.', 'info'),
      });
      if (!upRes.success || !upRes.data || !upRes.data.item) {
        showAlert(alertBox, upRes.message || 'CV upload failed.', 'error');
        return;
      }
      state.pendingCvUpload = upRes.data.item;

      const parseRes = await authApiRequest(session, '/api/cv/parse', {
        method: 'POST',
        body: JSON.stringify({ cv_id: state.pendingCvUpload.id }),
        onSlowRequest: () => showAlert(alertBox, 'Extracting experience, skills, and hyperlinks from your CV...', 'info'),
      });
      if (!parseRes.success || !parseRes.data) {
        showAlert(alertBox, parseRes.message || 'CV extraction failed. You can retry or enter details manually.', 'error');
        return;
      }
      state.pendingParsedCv = parseRes.data.parsed || {};
      clearAlert(alertBox);
      showAlert(alertBox, 'CV parsed cleanly. Review below and click Confirm to save.', 'success');
      renderInlineParsedReview();
    });

    card.appendChild(uploadWrap);

    // Quick manual starter if profile is still incomplete
    if (!ready) {
      const headlineIn = el('input', { type: 'text', className: 'form-input', placeholder: 'e.g., Full-Stack Software Developer' });
      const summaryIn = el('textarea', { className: 'form-input', placeholder: 'Summarize your experience, key strengths, and domains...' });
      const skillsIn = el('input', { type: 'text', className: 'form-input', placeholder: 'Comma-separated skills (e.g., Python, React, PostgreSQL)' });
      const saveStarterBtn = el('button', { type: 'button', className: 'btn btn-secondary', textContent: 'Save Profile Details & Continue' });

      saveStarterBtn.addEventListener('click', async () => {
        clearAlert(alertBox);
        if (!summaryIn.value.trim()) {
          showAlert(alertBox, 'Please add a short summary or upload a CV above to continue.', 'error');
          return;
        }
        saveStarterBtn.disabled = true;
        saveStarterBtn.textContent = 'Saving...';
        try {
          const profRes = await authApiRequest(session, '/api/profile', {
            method: 'PUT',
            body: JSON.stringify({
              target_role: headlineIn.value.trim() || undefined,
              professional_summary: summaryIn.value.trim(),
            }),
          });
          if (!profRes.success) {
            showAlert(alertBox, profRes.message || 'Could not save profile.', 'error');
            return;
          }
          const rawSkills = skillsIn.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
          for (const skillName of rawSkills) {
            await authApiRequest(session, '/api/profile/skills', {
              method: 'POST',
              body: JSON.stringify({ skill_name: skillName, category: 'Technical' }),
            });
          }
          const refreshed = await authApiRequest(session, '/api/profile', { method: 'GET' });
          if (refreshed.success && refreshed.data) state.profileBundle = refreshed.data;
          state.completedStages.add(1);
          await ensureDraftExists(2, [1]);
          await goToStage(2, { persist: true, markDone: [1] });
        } finally {
          saveStarterBtn.disabled = false;
          saveStarterBtn.textContent = 'Save Profile Details & Continue';
        }
      });

      card.appendChild(
        el('div', { className: 'card', style: 'margin-bottom: var(--space-5);' }, [
          el('h3', { className: 'card-title', textContent: 'Or Enter Core Details Directly' }),
          el('div', { className: 'form-stack' }, [
            el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Target Role / Headline' }), headlineIn]),
            el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Professional Summary' }), summaryIn]),
            el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Key Skills (comma-separated)' }), skillsIn]),
            el('div', {}, [saveStarterBtn]),
          ]),
        ])
      );
    }

    const continueBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      textContent: 'Continue to Job Details',
      disabled: !ready,
    });
    continueBtn.addEventListener('click', async () => {
      continueBtn.disabled = true;
      continueBtn.textContent = 'Preparing Stage 2...';
      try {
        await ensureDraftExists(2, [1]);
        await goToStage(2, { persist: true, markDone: [1] });
      } finally {
        continueBtn.disabled = false;
        continueBtn.textContent = 'Continue to Job Details';
      }
    });

    card.appendChild(
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;' }, [
        el('a', { href: '/profile', className: 'btn btn-secondary', textContent: 'Review Full Career Profile' }),
        continueBtn,
      ])
    );

    stageHost.appendChild(card);
  }

  /* ======================================================================
   * STAGE 2 — JOB DETAILS
   * ====================================================================== */
  function renderStage2() {
    const initial = state.jobFormDraft || state.job || {};
    const appData = state.application || {};

    const savedJobSel = el('select', { className: 'form-input' }, [
      el('option', { value: '', textContent: 'Enter a new job description below (or pick a saved one)...' }),
      ...state.savedJobs.map((j) =>
        el('option', {
          value: j.id,
          textContent: `${j.job_title || 'Untitled Role'}${j.company_name ? ` — ${j.company_name}` : ''}`,
        })
      ),
    ]);
    if (state.job && state.job.id) savedJobSel.value = state.job.id;

    const titleIn = el('input', { type: 'text', className: 'form-input', placeholder: 'e.g., Backend Software Engineer', value: initial.job_title || '' });
    const companyIn = el('input', { type: 'text', className: 'form-input', placeholder: 'e.g., Acme Corp', value: initial.company_name || '' });
    const urlIn = el('input', { type: 'url', className: 'form-input', placeholder: 'https://company.com/careers/job-123 (optional)', value: initial.job_url || appData.job_url || '' });
    const deadlineIn = el('input', { type: 'date', className: 'form-input', value: initial.application_deadline || appData.application_deadline || '' });
    const jdIn = el('textarea', {
      className: 'form-input',
      style: 'min-height: 200px;',
      placeholder: 'Paste the full job description here (responsibilities, requirements, preferred qualifications)...',
    });
    jdIn.value = initial.original_job_description || '';
    const extraIn = el('textarea', {
      className: 'form-input',
      placeholder: 'Optional guidance, recruiter notes, or emphasis points...',
    });
    extraIn.value = initial.additional_instructions || '';
    const questionsIn = el('textarea', {
      className: 'form-input',
      placeholder: 'Paste any screening questions (one per line)...',
    });
    questionsIn.value = Array.isArray(initial.screening_questions) ? initial.screening_questions.join('\n') : '';

    function snapshotDraftInputs() {
      state.jobFormDraft = {
        job_title: titleIn.value.trim(),
        company_name: companyIn.value.trim(),
        job_url: urlIn.value.trim(),
        application_deadline: deadlineIn.value || '',
        original_job_description: jdIn.value,
        additional_instructions: extraIn.value,
        screening_questions: questionsIn.value.split('\n').map((q) => q.trim()).filter(Boolean),
      };
    }

    savedJobSel.addEventListener('change', () => {
      const picked = state.savedJobs.find((j) => j.id === savedJobSel.value);
      if (!picked) return;
      state.job = picked;
      state.analysis = picked.latest_analysis || null;
      state.compatibility = (state.analysis && state.analysis.compatibility_results) || null;
      titleIn.value = picked.job_title || '';
      companyIn.value = picked.company_name || '';
      urlIn.value = picked.job_url || '';
      deadlineIn.value = picked.application_deadline || '';
      jdIn.value = picked.original_job_description || '';
      extraIn.value = picked.additional_instructions || '';
      questionsIn.value = Array.isArray(picked.screening_questions) ? picked.screening_questions.join('\n') : '';
      snapshotDraftInputs();
    });

    const analyzeBtn = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Analyse Job & Check Fit' });
    const form = el('form', { className: 'form-stack' }, [
      state.savedJobs.length
        ? el('div', { className: 'form-group' }, [
            el('label', { className: 'form-label', textContent: 'Reuse Saved Opportunity (optional)' }),
            savedJobSel,
          ])
        : null,
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Job Title' }), titleIn]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Company Name' }), companyIn]),
      ]),
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Job Posting URL (optional)' }), urlIn]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Application Deadline (optional)' }), deadlineIn]),
      ]),
      el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Job Description (required)' }), jdIn]),
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Additional Instructions (optional)' }), extraIn]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Application Screening Questions (one per line)' }), questionsIn]),
      ]),
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; margin-top: 0.5rem;' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          textContent: 'Back to Profile',
          onClick: () => {
            snapshotDraftInputs();
            goToStage(1, { persist: false });
          },
        }),
        analyzeBtn,
      ]),
    ]);

    let submitting = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      clearAlert(alertBox);
      snapshotDraftInputs();

      const jdText = jdIn.value.trim();
      if (jdText.length < 20) {
        showAlert(alertBox, 'Please paste the full job description (at least 20 characters).', 'error');
        jdIn.focus();
        return;
      }
      const rawUrl = urlIn.value.trim();
      if (rawUrl && !isSafeHttpUrl(rawUrl)) {
        showAlert(alertBox, 'Job URL must start with https:// or http://.', 'error');
        urlIn.focus();
        return;
      }

      submitting = true;
      analyzeBtn.disabled = true;
      analyzeBtn.textContent = 'Analysing Job & Profile Fit...';
      setSaveStatus('Analysing job...');

      try {
        const draft = await ensureDraftExists(2, [1]);
        const res = await authApiRequest(session, '/api/jobs/analyze', {
          method: 'POST',
          body: JSON.stringify({
            ...(state.job && state.job.id ? { job_id: state.job.id } : {}),
            ...(draft && draft.id ? { application_id: draft.id } : {}),
            job_title: titleIn.value.trim(),
            company_name: companyIn.value.trim(),
            job_url: rawUrl,
            application_deadline: deadlineIn.value || null,
            original_job_description: jdText,
            additional_instructions: extraIn.value.trim(),
            screening_questions: questionsIn.value.split('\n').map((q) => q.trim()).filter(Boolean),
            include_compatibility: true,
          }),
          onSlowRequest: () => showAlert(alertBox, 'Analysing job requirements and checking your profile compatibility...', 'info'),
        });

        if (!res.success || !res.data) {
          showAlert(alertBox, res.message || 'Could not analyse this job description. Your entered text is preserved.', 'error');
          setSaveStatus('Save failed — retry');
          return;
        }

        state.job = res.data.job;
        state.analysis = res.data.analysis;
        state.compatibility = res.data.compatibility || (res.data.analysis && res.data.analysis.compatibility_results) || null;
        state.compatibilityWarning = res.data.compatibility_warning || '';
        state.jobFormDraft = null;
        if (res.data.application) state.application = res.data.application;
        state.completedStages.add(1);
        state.completedStages.add(2);
        setSaveStatus('Analysis saved');
        await goToStage(3, { persist: true, markDone: [1, 2] });
      } finally {
        submitting = false;
        analyzeBtn.disabled = false;
        analyzeBtn.textContent = 'Analyse Job & Check Fit';
      }
    });

    stageHost.appendChild(
      el('section', { className: 'card' }, [
        el('h2', { className: 'card-title', textContent: '2. Target Job Details' }),
        el('p', {
          className: 'card-text',
          style: 'margin-bottom: var(--space-4);',
          textContent: 'Paste the role description, link, or deadline. Analysing automatically prepares your compatibility report.',
        }),
        form,
      ])
    );
  }

  /* ======================================================================
   * STAGE 3 — JOB ANALYSIS & COMPATIBILITY
   * ====================================================================== */
  function renderTagSection(title, items) {
    const clean = Array.isArray(items) ? items.filter(Boolean) : [];
    const box = el('div', { style: 'margin-top: var(--space-3);' }, [
      el('strong', { className: 'form-label', style: 'display: block; margin-bottom: 0.4rem;', textContent: title }),
    ]);
    if (!clean.length) {
      box.appendChild(el('p', { className: 'card-text', textContent: 'None listed.' }));
      return box;
    }
    box.appendChild(el('div', { className: 'chip-list' }, clean.map((t) => el('span', { className: 'chip', textContent: t }))));
    return box;
  }

  function renderStage3() {
    const job = state.job || {};
    const sa = (state.analysis && state.analysis.structured_analysis) || {};
    const compat = state.compatibility || (state.analysis && state.analysis.compatibility_results) || null;

    const topMeta = [job.job_title || sa.job_title || 'Target Role', job.company_name || sa.company_name || ''].filter(Boolean).join(' — ');
    const card = el('section', { className: 'card' }, [
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: var(--space-4);' }, [
        el('div', {}, [
          el('h2', { className: 'card-title', textContent: '3. Job Analysis & Compatibility' }),
          el('p', { className: 'card-text', textContent: topMeta }),
        ]),
        job.job_url && isSafeHttpUrl(job.job_url)
          ? createSafeExternalLink('View Job Posting', job.job_url, 'btn btn-secondary btn-sm')
          : null,
      ]),
    ]);

    if (state.compatibilityWarning) {
      card.appendChild(el('div', { className: 'alert alert-warning', style: 'margin-bottom: var(--space-4);', textContent: state.compatibilityWarning }));
    }

    // Compatibility Card
    const recheckBtn = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: compat ? 'Re-check Alignment' : 'Run Compatibility Check' });
    recheckBtn.addEventListener('click', async () => {
      if (!job.id) return;
      recheckBtn.disabled = true;
      recheckBtn.textContent = 'Checking Fit...';
      clearAlert(alertBox);
      try {
        const res = await authApiRequest(session, `/api/jobs/${job.id}/compatibility`, {
          method: 'POST',
          onSlowRequest: () => showAlert(alertBox, 'Comparing your updated career profile against the job requirements...', 'info'),
        });
        if (!res.success || !res.data) {
          showAlert(alertBox, res.message || 'Compatibility check failed.', 'error');
          return;
        }
        state.analysis = res.data.analysis;
        state.compatibility = res.data.compatibility;
        state.compatibilityWarning = '';
        clearAlert(alertBox);
        renderCurrentStage();
      } finally {
        recheckBtn.disabled = false;
        recheckBtn.textContent = compat ? 'Re-check Alignment' : 'Run Compatibility Check';
      }
    });

    if (compat) {
      const score = Number(compat.alignment_score || 0);
      card.appendChild(
        el('div', { className: 'card', style: 'background-color: var(--color-bg); margin-bottom: var(--space-5);' }, [
          el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; margin-bottom: 0.6rem;' }, [
            el('div', {}, [
              el('span', { className: 'stat-label', textContent: 'Confirmed Profile Alignment' }),
              el('div', { className: 'stat-value', textContent: `${score}%` }),
            ]),
            el('div', { style: 'display: flex; gap: 0.5rem; flex-wrap: wrap;' }, [
              recheckBtn,
              el('a', { href: '/profile', className: 'btn btn-secondary btn-sm', textContent: 'Add Missing Evidence in Profile' }),
            ]),
          ]),
          el('div', { className: 'progress-track', style: 'margin-bottom: 0.65rem;' }, [
            el('div', { className: 'progress-fill', style: `width: ${Math.max(4, Math.min(100, score))}%;` }),
          ]),
          compat.score_explanation ? el('p', { className: 'card-text', textContent: compat.score_explanation }) : null,
          el('p', {
            className: 'card-text',
            style: 'margin-top: 0.45rem; font-size: 0.8125rem;',
            textContent:
              compat.disclaimer ||
              'Alignment reflects overlap between your confirmed profile records and the pasted job description only. It does not predict hiring outcomes.',
          }),
          el('div', { className: 'dashboard-grid-2', style: 'margin-top: var(--space-4); margin-bottom: 0;' }, [
            renderTagSection('Matching Skills', compat.matching_skills),
            renderTagSection('Missing or Unconfirmed Requirements', compat.missing_requirements || compat.unverified_requirements),
          ]),
          renderTagSection('Relevant Experience & Transferable Strengths', [
            ...(compat.relevant_experience || []),
            ...(compat.transferable_skills || []),
          ]),
          renderTagSection('Recommended Emphasis for Documents', compat.recommended_emphasis),
        ])
      );
    } else {
      card.appendChild(
        el('div', { className: 'record-item', style: 'margin-bottom: var(--space-5);' }, [
          el('div', {}, [
            el('strong', { textContent: 'Compatibility comparison is ready to run' }),
            el('p', { className: 'card-text', textContent: 'Compare your confirmed profile against this job description or proceed directly to generate documents.' }),
          ]),
          el('div', { className: 'record-item-actions' }, [recheckBtn]),
        ])
      );
    }

    // Extracted Requirements Breakdown
    card.appendChild(
      el('div', { className: 'dashboard-grid-2' }, [
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', textContent: 'Mandatory & Preferred Requirements' }),
          renderTagSection('Mandatory Requirements', sa.mandatory_requirements),
          renderTagSection('Required Skills', sa.required_skills),
          renderTagSection('Preferred Qualifications', sa.preferred_requirements),
        ]),
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', textContent: 'Responsibilities & Application Notes' }),
          renderTagSection('Key Responsibilities', sa.responsibilities),
          renderTagSection('Screening Questions Detected', job.screening_questions && job.screening_questions.length ? job.screening_questions : sa.screening_questions),
          renderTagSection('Requested Documents', sa.requested_documents),
        ]),
      ])
    );

    const prepareBtn = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Prepare My Application' });
    prepareBtn.addEventListener('click', async () => {
      prepareBtn.disabled = true;
      prepareBtn.textContent = 'Loading Document Setup...';
      try {
        await goToStage(4, { persist: true, markDone: [1, 2, 3] });
      } finally {
        prepareBtn.disabled = false;
        prepareBtn.textContent = 'Prepare My Application';
      }
    });

    card.appendChild(
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; margin-top: var(--space-4);' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          textContent: 'Edit Job Details',
          onClick: () => goToStage(2, { persist: false }),
        }),
        prepareBtn,
      ])
    );

    stageHost.appendChild(card);
  }

  /* ======================================================================
   * STAGE 4 — DOCUMENT GENERATION
   * ====================================================================== */
  function renderStage4() {
    const job = state.job || {};
    const hasScreening = Boolean(
      (job.screening_questions && job.screening_questions.length) ||
        (((state.analysis || {}).structured_analysis || {}).screening_questions || []).length
    );
    if (hasScreening && !state.docGenSelection.docTypes.includes('screening_response') && state.docs.length === 0) {
      state.docGenSelection.docTypes = ['cv', 'cover_letter', 'screening_response'];
    }

    const card = el('section', { className: 'card' }, [
      el('h2', { className: 'card-title', textContent: '4. Choose & Generate Tailored Documents' }),
      el('p', {
        className: 'card-text',
        style: 'margin-bottom: var(--space-4);',
        textContent: `Every draft for ${job.job_title || 'this role'} uses strictly your confirmed Career Profile and preserves your verified hyperlinks.`,
      }),
    ]);

    const toneSel = el('select', { className: 'form-input' }, [
      el('option', { value: 'professional', textContent: 'Professional & Clear' }),
      el('option', { value: 'confident', textContent: 'Confident & Impact-Focused' }),
      el('option', { value: 'concise', textContent: 'Concise & Direct' }),
      el('option', { value: 'academic', textContent: 'Academic / Research-Oriented' }),
      el('option', { value: 'warm', textContent: 'Warm & Collaborative' }),
    ]);
    toneSel.value = state.docGenSelection.tone;

    const templateRadiosWrap = el('div', { className: 'form-row-2' });
    TEMPLATE_OPTIONS.forEach((tpl) => {
      const radio = el('input', { type: 'radio', name: 'studio_template', value: tpl.value });
      radio.checked = state.docGenSelection.template === tpl.value;
      radio.addEventListener('change', () => {
        if (radio.checked) state.docGenSelection.template = tpl.value;
      });
      templateRadiosWrap.appendChild(
        el('label', { className: 'record-item', style: 'cursor: pointer;' }, [
          el('span', {}, [el('strong', { textContent: tpl.label }), el('br'), el('span', { className: 'card-text', textContent: tpl.desc })]),
          radio,
        ])
      );
    });

    const docTypeChecksWrap = el('div', { className: 'chip-list' });
    const chosenSet = new Set(state.docGenSelection.docTypes);
    DOC_TYPE_OPTIONS.forEach((opt) => {
      const chk = el('input', { type: 'checkbox', name: 'studio_doc_types', value: opt.value });
      chk.checked = chosenSet.has(opt.value);
      chk.addEventListener('change', () => {
        const current = Array.from(docTypeChecksWrap.querySelectorAll('input:checked')).map((c) => c.value);
        state.docGenSelection.docTypes = current;
      });
      docTypeChecksWrap.appendChild(el('label', { className: 'chip' }, [chk, opt.label]));
    });

    const extraIn = el('textarea', {
      className: 'form-input',
      placeholder: 'Optional emphasis instructions for this generation batch...',
    });
    extraIn.value = state.docGenSelection.additionalContext || '';

    const generateBtn = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Generate Tailored Documents' });

    async function runGeneration(docTypesToRun) {
      clearAlert(alertBox);
      if (!docTypesToRun.length) {
        showAlert(alertBox, 'Select at least one document type to generate.', 'error');
        return;
      }
      state.docGenSelection.tone = toneSel.value;
      state.docGenSelection.additionalContext = extraIn.value.trim();

      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating Tailored Documents...';
      setSaveStatus('Generating drafts...');

      try {
        const draft = await ensureDraftExists(4, [1, 2, 3]);
        const res = await authApiRequest(session, '/api/documents/generate', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'guided',
            template: state.docGenSelection.template,
            tone: toneSel.value,
            job_opportunity_id: job.id || null,
            application_id: (draft && draft.id) || state.applicationId || null,
            document_types: docTypesToRun,
            additional_context: extraIn.value.trim(),
          }),
          onSlowRequest: () => showAlert(alertBox, 'Drafting your grounded application documents... Please wait.', 'info'),
        });

        if (!res.success && !(res.data && Array.isArray(res.data.items) && res.data.items.length)) {
          showAlert(alertBox, res.message || 'Document generation failed. Your selections remain intact.', 'error');
          setSaveStatus('Generation failed — retry');
          return;
        }

        const data = res.data || {};
        const newDocs = data.items || [];
        const existingIds = new Set(state.docs.map((d) => d.id));
        newDocs.forEach((doc) => {
          if (doc && doc.id && !existingIds.has(doc.id)) {
            state.docs.unshift(doc);
          }
        });
        if (!state.selectedDocId && state.docs.length > 0) {
          state.selectedDocId = state.docs[0].id;
        }
        state.failedDocTypes = (data.failed_items || []).map((f) => f.document_type).filter(Boolean);
        if (data.application) state.application = data.application;

        if (state.docs.length > 0) {
          state.completedStages.add(4);
          await persistStageProgress(5, [1, 2, 3, 4]);
        }

        if (data.partial) {
          showAlert(alertBox, res.message || 'Some documents were drafted while others failed. Retry failed items or review drafts.', 'warning');
          renderCurrentStage();
          return;
        }

        await goToStage(5, { persist: true, markDone: [1, 2, 3, 4] });
      } finally {
        generateBtn.disabled = false;
        generateBtn.textContent = 'Generate Tailored Documents';
      }
    }

    const form = el('form', { className: 'form-stack' }, [
      el('div', { className: 'form-group' }, [el('span', { className: 'form-label', textContent: 'Document Template' }), templateRadiosWrap]),
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Writing Tone' }), toneSel]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Extra Emphasis (optional)' }), extraIn]),
      ]),
      el('div', { className: 'form-group' }, [el('span', { className: 'form-label', textContent: 'Documents to Generate' }), docTypeChecksWrap]),
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; margin-top: 0.5rem;' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          textContent: 'Back to Analysis',
          onClick: () => goToStage(3, { persist: false }),
        }),
        el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.5rem;' }, [
          state.docs.length > 0
            ? el('button', {
                type: 'button',
                className: 'btn btn-secondary',
                textContent: `Review ${state.docs.length} Existing Draft(s)`,
                onClick: () => goToStage(5, { persist: true, markDone: [1, 2, 3, 4] }),
              })
            : null,
          generateBtn,
        ]),
      ]),
    ]);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const chosen = Array.from(docTypeChecksWrap.querySelectorAll('input:checked')).map((c) => c.value);
      await runGeneration(chosen);
    });

    card.appendChild(form);

    if (state.failedDocTypes.length > 0) {
      const retryFailedBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: `Retry Failed (${state.failedDocTypes.map((t) => t.replace(/_/g, ' ')).join(', ')})`,
        onClick: () => runGeneration(Array.from(state.failedDocTypes)),
      });
      card.appendChild(
        el('div', { className: 'alert alert-warning', style: 'margin-top: var(--space-4); display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap;' }, [
          el('span', { textContent: `Some items did not finish: ${state.failedDocTypes.join(', ')}` }),
          retryFailedBtn,
        ])
      );
    }

    stageHost.appendChild(card);
  }

  /* ======================================================================
   * STAGE 5 — REVIEW, SECTION-LEVEL AI EDITING & APPROVAL
   * ====================================================================== */
  function renderStage5() {
    if (!state.docs.length) {
      stageHost.appendChild(
        el('section', { className: 'card' }, [
          el('h2', { className: 'card-title', textContent: '5. Review & Approve Documents' }),
          el('p', { className: 'card-text', textContent: 'Generate at least one tailored document first.' }),
          el('div', { style: 'margin-top: var(--space-4);' }, [
            el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Go to Document Generation', onClick: () => goToStage(4) }),
          ]),
        ])
      );
      return;
    }

    const activeDoc = state.docs.find((d) => d.id === state.selectedDocId) || state.docs[0];
    state.selectedDocId = activeDoc.id;

    // Document Tabs
    const tabsBar = el('div', { className: 'tabs-bar', role: 'tablist' });
    state.docs.forEach((doc) => {
      const isSelected = doc.id === activeDoc.id;
      tabsBar.appendChild(
        el('button', {
          type: 'button',
          className: `tab-btn${isSelected ? ' is-active' : ''}`,
          textContent: `${doc.document_type.replace(/_/g, ' ').toUpperCase()} (${doc.document_status})`,
          onClick: () => {
            state.selectedDocId = doc.id;
            renderCurrentStage();
          },
        })
      );
    });

    const content = JSON.parse(JSON.stringify(activeDoc.structured_content || {}));
    const header = content.header || {};
    const valInfo = activeDoc.validation_info || {};
    const report = valInfo.grounding_report || {};
    const verStatus = report.verification_status || valInfo.verification_status || '';

    const previewPanel = createZoomablePreviewPanel({ label: 'Live Formatted Preview' });
    let refreshLivePreview = () => {};

    const titleIn = el('input', { type: 'text', className: 'form-input', value: activeDoc.document_title || '' });
    const tplSel = el('select', { className: 'form-input' }, TEMPLATE_OPTIONS.map((t) => el('option', { value: t.value, textContent: t.label })));
    tplSel.value = activeDoc.template || 'classic_professional';
    tplSel.addEventListener('change', () => refreshLivePreview());

    const hdrLinksEditor = createLinkEditorGroup({
      links: normalizeRecordLinks(header.links || [], header.portfolio_url || '', 'Portfolio'),
      titleLabel: 'Header Links (LinkedIn, GitHub, Portfolio)',
      addButtonLabel: '+ Add Header Link',
      onChange: () => refreshLivePreview(),
    });

    const summaryIn = el('textarea', { className: 'form-input', rows: '4' });
    summaryIn.value = content.summary || '';
    summaryIn.addEventListener('input', () => refreshLivePreview());

    const sectionsList = Array.isArray(content.sections) ? content.sections : [];
    const sectionControls = sectionsList.map((sec, idx) => {
      const hIn = el('input', { type: 'text', className: 'form-input', value: sec.heading || '' });
      const bodyIn = el('textarea', { className: 'form-input', rows: '3' });
      bodyIn.value = sec.body || '';
      const bulletsIn = el('textarea', { className: 'form-input', rows: '3', placeholder: 'One bullet per line' });
      bulletsIn.value = (sec.bullets || []).join('\n');
      const secLinksEditor = createLinkEditorGroup({
        links: normalizeRecordLinks(sec.links || []),
        titleLabel: 'Section Hyperlinks',
        addButtonLabel: '+ Add Link',
        onChange: () => refreshLivePreview(),
      });

      [hIn, bodyIn, bulletsIn].forEach((node) => node.addEventListener('input', () => refreshLivePreview()));
      const entryControls = (sec.entries || []).map((entry) => {
        const eTitle = el('input', { type: 'text', className: 'form-input', value: entry.title || '' });
        const eMeta = el('input', { type: 'text', className: 'form-input', value: entry.meta || '' });
        const eBullets = el('textarea', { className: 'form-input', rows: '2', placeholder: 'One bullet per line' });
        eBullets.value = (entry.bullets || []).join('\n');
        const eLinksEditor = createLinkEditorGroup({
          links: normalizeRecordLinks(entry.links || []),
          titleLabel: 'Entry Links',
          addButtonLabel: '+ Add Entry Link',
          onChange: () => refreshLivePreview(),
        });
        [eTitle, eMeta, eBullets].forEach((n) => n.addEventListener('input', () => refreshLivePreview()));
        return { recordId: entry.record_id || '', eTitle, eMeta, eBullets, eLinksEditor, description: entry.description || '' };
      });

      return { idx, hIn, bodyIn, bulletsIn, secLinksEditor, entryControls };
    });

    const parasIn = el('textarea', { className: 'form-input', rows: '5', placeholder: 'Paragraphs separated by a blank line' });
    parasIn.value = (content.paragraphs || []).join('\n\n');
    const closingIn = el('textarea', { className: 'form-input', rows: '2' });
    closingIn.value = content.closing || '';
    [parasIn, closingIn, titleIn].forEach((n) => n.addEventListener('input', () => refreshLivePreview()));

    function collectEditedContent() {
      return {
        header: {
          ...header,
          links: hdrLinksEditor.getLinks(),
        },
        summary: summaryIn.value.trim(),
        sections: sectionControls.map((sc) => ({
          heading: sc.hIn.value.trim(),
          body: sc.bodyIn.value.trim(),
          bullets: sc.bulletsIn.value.split('\n').map((b) => b.trim()).filter(Boolean),
          links: sc.secLinksEditor.getLinks(),
          entries: sc.entryControls.map((ec) => ({
            record_id: ec.recordId || '',
            title: ec.eTitle.value.trim(),
            meta: ec.eMeta.value.trim(),
            description: ec.description || '',
            bullets: ec.eBullets.value.split('\n').map((b) => b.trim()).filter(Boolean),
            links: ec.eLinksEditor.getLinks(),
          })),
        })),
        paragraphs: parasIn.value.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean),
        closing: closingIn.value.trim(),
      };
    }

    refreshLivePreview = () => {
      previewPanel.setSheet(
        buildDocumentPreviewSheet(
          { ...activeDoc, document_title: titleIn.value.trim() || activeDoc.document_title },
          collectEditedContent(),
          tplSel.value
        )
      );
    };

    function createRegenerateControl(targetSection, labelText) {
      const promptIn = el('input', {
        type: 'text',
        className: 'form-input',
        placeholder: `Optional AI instruction (e.g. Make ${labelText.toLowerCase()} more concise)`,
      });
      const regenBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: `Regenerate ${labelText}`,
      });
      regenBtn.addEventListener('click', async () => {
        clearAlert(alertBox);
        regenBtn.disabled = true;
        regenBtn.textContent = 'Updating...';
        try {
          const res = await authApiRequest(session, `/api/documents/${activeDoc.id}/regenerate-section`, {
            method: 'POST',
            body: JSON.stringify({
              target_section: targetSection,
              tone: state.docGenSelection.tone || 'professional',
              instruction: promptIn.value.trim(),
            }),
            onSlowRequest: () => showAlert(alertBox, 'Updating the selected section...', 'info'),
          });
          if (!res.success || !res.data || !res.data.item) {
            showAlert(alertBox, res.message || 'Could not regenerate section.', 'error');
            return;
          }
          const updated = res.data.item;
          state.docs = state.docs.map((d) => (d.id === updated.id ? updated : d));
          clearAlert(alertBox);
          showAlert(alertBox, `${labelText} updated while preserving your links.`, 'success');
          renderCurrentStage();
        } finally {
          regenBtn.disabled = false;
          regenBtn.textContent = `Regenerate ${labelText}`;
        }
      });
      return el('div', { className: 'section-regen-bar' }, [promptIn, regenBtn]);
    }

    const editorStack = el('div', { className: 'form-stack' }, [
      el('div', { className: 'form-row-2' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Document Title' }), titleIn]),
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Template Style' }), tplSel]),
      ]),
      hdrLinksEditor.element,
      el('div', { className: 'form-group' }, [
        el('label', { className: 'form-label', textContent: 'Professional Summary' }),
        summaryIn,
        createRegenerateControl('summary', 'Summary'),
      ]),
    ]);

    sectionControls.forEach((sc) => {
      const secCard = el('div', { className: 'card', style: 'background-color: var(--color-bg); padding: var(--space-4);' }, [
        el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: `Section ${sc.idx + 1} Heading` }), sc.hIn]),
        sc.bodyIn.value ? el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Section Intro' }), sc.bodyIn]) : null,
        sc.bulletsIn.value ? el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Bullets' }), sc.bulletsIn]) : null,
        sc.secLinksEditor.element,
        ...sc.entryControls.map((ec) =>
          el('div', { className: 'link-review-card', style: 'margin-top: 0.5rem;' }, [
            el('div', { className: 'form-row-2' }, [
              el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Entry Title' }), ec.eTitle]),
              el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Dates / Org' }), ec.eMeta]),
            ]),
            ec.eBullets.value ? el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Entry Bullets' }), ec.eBullets]) : null,
            ec.eLinksEditor.element,
          ])
        ),
        createRegenerateControl(`section:${sc.idx}`, sc.hIn.value || `Section ${sc.idx + 1}`),
      ]);
      editorStack.appendChild(secCard);
    });

    if (parasIn.value || activeDoc.document_type !== 'cv') {
      editorStack.appendChild(
        el('div', { className: 'form-group' }, [
          el('label', { className: 'form-label', textContent: 'Body Paragraphs' }),
          parasIn,
          createRegenerateControl('paragraphs', 'Body'),
        ])
      );
      editorStack.appendChild(el('div', { className: 'form-group' }, [el('label', { className: 'form-label', textContent: 'Closing' }), closingIn]));
    }

    const saveEditsBtn = el('button', { type: 'button', className: 'btn btn-secondary', textContent: 'Save Edits' });
    saveEditsBtn.addEventListener('click', async () => {
      clearAlert(alertBox);
      const linkErr =
        hdrLinksEditor.validate() ||
        sectionControls.map((sc) => sc.secLinksEditor.validate() || sc.entryControls.map((ec) => ec.eLinksEditor.validate()).find(Boolean)).find(Boolean);
      if (linkErr) {
        showAlert(alertBox, linkErr, 'error');
        return;
      }
      saveEditsBtn.disabled = true;
      saveEditsBtn.textContent = 'Saving...';
      try {
        const res = await authApiRequest(session, `/api/documents/${activeDoc.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            document_title: titleIn.value.trim() || activeDoc.document_title,
            template: tplSel.value,
            structured_content: collectEditedContent(),
          }),
        });
        if (!res.success || !res.data || !res.data.item) {
          showAlert(alertBox, res.message || 'Could not save document edits.', 'error');
          return;
        }
        state.docs = state.docs.map((d) => (d.id === res.data.item.id ? res.data.item : d));
        setSaveStatus('Document saved');
        showAlert(alertBox, 'Document changes saved.', 'success');
        renderCurrentStage();
      } finally {
        saveEditsBtn.disabled = false;
        saveEditsBtn.textContent = 'Save Edits';
      }
    });

    const approveAllBtn = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Approve Documents & Finish' });
    approveAllBtn.addEventListener('click', async () => {
      clearAlert(alertBox);
      approveAllBtn.disabled = true;
      approveAllBtn.textContent = 'Approving...';
      try {
        for (let i = 0; i < state.docs.length; i += 1) {
          const doc = state.docs[i];
          if (doc.document_status !== 'approved') {
            const appRes = await authApiRequest(session, `/api/documents/${doc.id}/approve`, { method: 'POST' });
            if (!appRes.success) {
              showAlert(alertBox, appRes.message || `Could not approve ${doc.document_title}.`, 'error');
              return;
            }
            if (appRes.data && appRes.data.item) {
              state.docs[i] = appRes.data.item;
            }
          }
        }

        // Update application status strictly to Ready to Apply (never Applied without explicit user confirmation)
        if (state.applicationId) {
          const nextStatus =
            state.application && state.application.status === 'Applied' ? 'Applied' : 'Ready to Apply';
          const upApp = await authApiRequest(session, `/api/applications/${state.applicationId}`, {
            method: 'PUT',
            body: JSON.stringify({
              status: nextStatus,
              workflow_stage: 6,
              completed_stages: Array.from(new Set([...Array.from(state.completedStages), 1, 2, 3, 4, 5])).sort((a, b) => a - b),
              document_ids: state.docs.map((d) => d.id),
            }),
          });
          if (upApp.success && upApp.data && upApp.data.item) {
            state.application = upApp.data.item;
          }
        }
        state.completedStages.add(5);
        await goToStage(6, { persist: true, markDone: [1, 2, 3, 4, 5] });
      } finally {
        approveAllBtn.disabled = false;
        approveAllBtn.textContent = 'Approve Documents & Finish';
      }
    });

    refreshLivePreview();

    const editorPaneCard = el(
      'div',
      { className: `card${state.stage5MobilePane === 'edit' ? '' : ' is-mobile-pane-hidden'}`, style: 'min-width: 0;' },
      [editorStack]
    );
    const previewPaneCol = el(
      'div',
      { className: `studio-preview-col${state.stage5MobilePane === 'preview' ? '' : ' is-mobile-pane-hidden'}` },
      [previewPanel.element]
    );

    const mobileEditBtn = el('button', {
      type: 'button',
      className: `mobile-switch-btn${state.stage5MobilePane === 'edit' ? ' is-active' : ''}`,
      'aria-pressed': String(state.stage5MobilePane === 'edit'),
      textContent: 'Edit Sections',
    });
    const mobilePreviewBtn = el('button', {
      type: 'button',
      className: `mobile-switch-btn${state.stage5MobilePane === 'preview' ? ' is-active' : ''}`,
      'aria-pressed': String(state.stage5MobilePane === 'preview'),
      textContent: 'Live Preview',
    });

    function switchStage5MobilePane(pane) {
      state.stage5MobilePane = pane;
      mobileEditBtn.classList.toggle('is-active', pane === 'edit');
      mobileEditBtn.setAttribute('aria-pressed', String(pane === 'edit'));
      mobilePreviewBtn.classList.toggle('is-active', pane === 'preview');
      mobilePreviewBtn.setAttribute('aria-pressed', String(pane === 'preview'));
      editorPaneCard.classList.toggle('is-mobile-pane-hidden', pane !== 'edit');
      previewPaneCol.classList.toggle('is-mobile-pane-hidden', pane !== 'preview');
      if (pane === 'preview') {
        previewPanel.refreshLayout();
      }
    }

    mobileEditBtn.addEventListener('click', () => switchStage5MobilePane('edit'));
    mobilePreviewBtn.addEventListener('click', () => switchStage5MobilePane('preview'));

    const card = el('section', { className: 'card' }, [
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: var(--space-3);' }, [
        el('div', {}, [
          el('h2', { className: 'card-title', textContent: '5. Review, Refine & Approve' }),
          el('p', { className: 'card-text', textContent: 'Edit sections directly, regenerate any single section with AI, or verify clickable links before approving.' }),
        ]),
        el('div', { style: 'display: flex; gap: 0.4rem; flex-wrap: wrap;' }, [
          el('span', { className: statusBadgeClass(activeDoc.document_status), textContent: activeDoc.document_status }),
          verStatus
            ? el('span', {
                className: verStatus === 'verified' ? 'status-badge status-badge-success' : 'status-badge status-badge-warning',
                textContent: verStatus === 'verified' ? 'Grounding Verified' : 'Review Recommended',
              })
            : null,
        ]),
      ]),
      tabsBar,
      el('div', { className: 'mobile-edit-preview-switch', role: 'group', 'aria-label': 'Switch between editor and document preview' }, [
        mobileEditBtn,
        mobilePreviewBtn,
      ]),
      el('div', { className: 'split-workspace' }, [editorPaneCard, previewPaneCol]),
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; margin-top: var(--space-5);' }, [
        el('button', { type: 'button', className: 'btn btn-secondary', textContent: 'Back to Document Setup', onClick: () => goToStage(4, { persist: false }) }),
        el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.5rem;' }, [saveEditsBtn, approveAllBtn]),
      ]),
    ]);

    stageHost.appendChild(card);
  }

  /* ======================================================================
   * STAGE 6 — DOWNLOAD, READY TO APPLY TRACKING & INTERVIEW PREP HANDOFF
   * ====================================================================== */
  function renderStage6() {
    const app = state.application || {};
    const job = state.job || {};
    const currentStatus = app.status || 'Ready to Apply';
    const isApplied = currentStatus === 'Applied';
    const jobUrl = app.job_url || job.job_url || '';
    const deadline = app.application_deadline || job.application_deadline || '';

    const card = el('section', { className: 'card' }, [
      el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 0.75rem; margin-bottom: var(--space-4);' }, [
        el('div', {}, [
          el('h2', { className: 'card-title', textContent: isApplied ? 'Application Submitted & Tracked' : 'Your Application Is Ready' }),
          el('p', {
            className: 'card-text',
            textContent: isApplied
              ? 'This application has been recorded as submitted. Continue preparing for interviews anytime.'
              : 'Download your approved PDF or DOCX documents below. Mark as Applied only once you submit to the employer.',
          }),
        ]),
        el('span', { className: statusBadgeClass(currentStatus), textContent: currentStatus }),
      ]),
    ]);

    // Downloadable Docs List
    const confirmedFullName =
      (state.profileBundle && state.profileBundle.profile && state.profileBundle.profile.full_name) ||
      (ctx.profile && ctx.profile.full_name) ||
      '';
    const docsWrap = el('div', { className: 'record-list', style: 'margin-bottom: var(--space-5);' });
    state.docs.forEach((doc) => {
      const pdfBtn = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: 'Download PDF' });
      const docxBtn = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: 'Download DOCX' });
      pdfBtn.addEventListener('click', async () => {
        pdfBtn.disabled = true;
        try {
          const fallbackName = buildPersonalisedFilename(confirmedFullName, doc.document_type, 'pdf');
          await downloadAuthenticatedBlob(session, `/api/documents/${doc.id}/export?format=pdf`, fallbackName);
        } catch (err) {
          showAlert(alertBox, err.message, 'error');
        } finally {
          pdfBtn.disabled = false;
        }
      });
      docxBtn.addEventListener('click', async () => {
        docxBtn.disabled = true;
        try {
          const fallbackName = buildPersonalisedFilename(confirmedFullName, doc.document_type, 'docx');
          await downloadAuthenticatedBlob(session, `/api/documents/${doc.id}/export?format=docx`, fallbackName);
        } catch (err) {
          showAlert(alertBox, err.message, 'error');
        } finally {
          docxBtn.disabled = false;
        }
      });

      docsWrap.appendChild(
        el('div', { className: 'record-item' }, [
          el('div', {}, [
            el('strong', { textContent: doc.document_title }),
            el('p', {
              className: 'card-text',
              textContent: `${doc.document_type.replace(/_/g, ' ')} · v${doc.current_version || 1} · ${formatDateTime(doc.updated_at)}`,
            }),
          ]),
          el('div', { className: 'record-item-actions' }, [
            pdfBtn,
            docxBtn,
            el('a', { href: `/documents?doc=${encodeURIComponent(doc.id)}`, className: 'btn btn-secondary btn-sm', textContent: 'Library' }),
          ]),
        ])
      );
    });
    card.appendChild(docsWrap);

    // Tracking Card + Explicit Applied Confirmation + Interview Prep Handoff
    const markAppliedBtn = el('button', {
      type: 'button',
      className: isApplied ? 'btn btn-secondary' : 'btn btn-primary',
      textContent: isApplied ? 'Applied (Recorded)' : 'Mark as Submitted / Applied',
      disabled: isApplied,
    });

    markAppliedBtn.addEventListener('click', async () => {
      if (!state.applicationId || isApplied) return;
      clearAlert(alertBox);
      markAppliedBtn.disabled = true;
      markAppliedBtn.textContent = 'Recording Submission...';
      try {
        const res = await authApiRequest(session, `/api/applications/${state.applicationId}`, {
          method: 'PUT',
          body: JSON.stringify({
            mark_submitted: true,
            status: 'Applied',
            workflow_stage: 6,
            completed_stages: [1, 2, 3, 4, 5, 6],
          }),
        });
        if (!res.success || !res.data || !res.data.item) {
          showAlert(alertBox, res.message || 'Could not mark application as submitted.', 'error');
          markAppliedBtn.disabled = false;
          markAppliedBtn.textContent = 'Mark as Submitted / Applied';
          return;
        }
        state.application = res.data.item;
        state.completedStages.add(6);
        showAlert(alertBox, 'Application marked as Applied with today’s date.', 'success');
        renderCurrentStage();
      } catch (err) {
        markAppliedBtn.disabled = false;
        markAppliedBtn.textContent = 'Mark as Submitted / Applied';
        showAlert(alertBox, (err && err.message) || 'Could not update application status.', 'error');
      }
    });

    const interviewHref = `/interviews?${new URLSearchParams({
      ...(job.id ? { job: job.id } : {}),
      ...(state.applicationId ? { app: state.applicationId } : {}),
    }).toString()}`;

    card.appendChild(
      el('div', { className: 'card', style: 'background-color: var(--color-bg);' }, [
        el('h3', { className: 'card-title', textContent: 'Submission & Next Steps' }),
        el('div', { className: 'detail-list', style: 'margin-bottom: var(--space-4);' }, [
          el('div', {}, [
            el('div', { className: 'detail-item-label', textContent: 'Role & Company' }),
            el('div', { className: 'detail-item-value', textContent: `${app.job_title || job.job_title || 'Target Role'} — ${app.company_name || job.company_name || 'Target Company'}` }),
          ]),
          el('div', {}, [
            el('div', { className: 'detail-item-label', textContent: 'Tracking Status' }),
            el('div', { className: 'detail-item-value', textContent: isApplied && app.application_date ? `Applied on ${formatShortDate(app.application_date)}` : currentStatus }),
          ]),
          deadline
            ? el('div', {}, [
                el('div', { className: 'detail-item-label', textContent: 'Application Deadline' }),
                el('div', { className: 'detail-item-value', textContent: formatShortDate(deadline) }),
              ])
            : null,
          jobUrl && isSafeHttpUrl(jobUrl)
            ? el('div', {}, [
                el('div', { className: 'detail-item-label', textContent: 'External Job Posting' }),
                el('div', { className: 'detail-item-value' }, [createSafeExternalLink('Open Job Posting', jobUrl, 'doc-preview-link')]),
              ])
            : null,
        ]),
        el('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem;' }, [
          el('button', { type: 'button', className: 'btn btn-secondary', textContent: 'Back to Edit & Review', onClick: () => goToStage(5, { persist: false }) }),
          el('div', { style: 'display: flex; flex-wrap: wrap; gap: 0.5rem;' }, [
            markAppliedBtn,
            el('a', { href: interviewHref, className: 'btn btn-secondary', textContent: 'Prepare for Interview' }),
            el('a', { href: '/applications', className: 'btn btn-secondary', textContent: 'Open Application Tracker' }),
          ]),
        ]),
      ])
    );

    stageHost.appendChild(card);
  }

  function renderCurrentStage() {
    clearContainer(stageHost);
    updateUrlAndHeader();
    if (state.stage === 1) renderStage1();
    else if (state.stage === 2) renderStage2();
    else if (state.stage === 3) renderStage3();
    else if (state.stage === 4) renderStage4();
    else if (state.stage === 5) renderStage5();
    else renderStage6();
  }

  await bootstrapWorkspace();
});
