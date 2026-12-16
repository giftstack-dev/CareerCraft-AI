/**
 * CareerCraft AI — Minimalist Workspace Home Controller
 * Loads quickly using direct RLS applications fallback + /api/dashboard without blocking the UI.
 */

import { enforceProtectedRoute } from './route-guard.js';
import { clearAlert, showAlert } from './utils.js';
import {
  authApiRequest,
  clearContainer,
  el,
  formatShortDate,
  renderSkeletonList,
  statusBadgeClass,
} from './workspace-utils.js';

const STAGE_LABELS = {
  1: 'Career Profile',
  2: 'Job Details',
  3: 'Job Analysis',
  4: 'Document Generation',
  5: 'Review & Approval',
  6: 'Download & Track',
};

function renderEmpty(container, message, ctaLabel, ctaHref) {
  clearContainer(container);
  container.removeAttribute('aria-busy');
  container.appendChild(
    el('div', { className: 'empty-state' }, [
      el('p', { className: 'card-text', textContent: message }),
      ctaLabel && ctaHref
        ? el('div', { style: 'margin-top: 0.75rem;' }, [
            el('a', { href: ctaHref, className: 'btn btn-primary btn-sm', textContent: ctaLabel }),
          ])
        : null,
    ])
  );
}

function findIncompleteApplication(apps) {
  if (!Array.isArray(apps)) return null;
  for (let i = 0; i < apps.length; i += 1) {
    const app = apps[i];
    const st = String(app.status || '');
    const stageNum = Math.max(1, Math.min(6, Number(app.workflow_stage || 1)));
    const isTerminal = ['Applied', 'Interview', 'Assessment', 'Offer Received', 'Not Selected'].includes(st);
    if (st === 'Saved' || st === 'Preparing' || st === 'Ready to Apply' || (stageNum < 6 && !isTerminal)) {
      return {
        ...app,
        workflow_stage: stageNum,
        stage_label: app.stage_label || STAGE_LABELS[stageNum] || 'In Progress',
      };
    }
  }
  return null;
}

function renderContinueCard(sectionEl, bodyEl, incompleteApp) {
  if (!sectionEl || !bodyEl) return;
  clearContainer(bodyEl);
  bodyEl.removeAttribute('aria-busy');

  if (!incompleteApp) {
    sectionEl.hidden = true;
    return;
  }

  sectionEl.hidden = false;
  const stageNum = Math.max(1, Math.min(6, Number(incompleteApp.workflow_stage || 1)));
  const stageLabel = incompleteApp.stage_label || STAGE_LABELS[stageNum] || 'In Progress';
  const roleLabel = incompleteApp.job_title || 'Untitled Role';
  const companyLabel = incompleteApp.company_name ? ` — ${incompleteApp.company_name}` : '';
  const updatedText = incompleteApp.updated_at ? `Last updated ${formatShortDate(incompleteApp.updated_at)}` : '';

  bodyEl.appendChild(
    el('div', { className: 'record-item home-continue-item' }, [
      el('div', {}, [
        el('strong', { textContent: `${roleLabel}${companyLabel}` }),
        el('p', {
          className: 'card-text',
          textContent: `Step ${stageNum} of 6 · ${stageLabel}${updatedText ? ` · ${updatedText}` : ''}`,
        }),
      ]),
      el('div', { className: 'record-item-actions' }, [
        el('span', { className: statusBadgeClass(incompleteApp.status), textContent: incompleteApp.status || 'Preparing' }),
        el('a', {
          href: `/applications/new?app=${encodeURIComponent(incompleteApp.id)}&stage=${stageNum}`,
          className: 'btn btn-primary btn-sm',
          textContent: 'Continue Application',
        }),
      ]),
    ])
  );
}

function renderRecentApplications(recentAppsBox, apps) {
  if (!recentAppsBox) return;
  recentAppsBox.removeAttribute('aria-busy');

  if (!Array.isArray(apps) || apps.length === 0) {
    renderEmpty(
      recentAppsBox,
      'You have not started any job applications yet.',
      '+ New Application',
      '/applications/new?new=1'
    );
    return;
  }

  clearContainer(recentAppsBox);
  apps.slice(0, 6).forEach((item) => {
    const roleLabel = item.job_title || 'Untitled Role';
    const companyLabel = item.company_name || 'Target Employer';
    const stageNum = Math.max(1, Math.min(6, Number(item.workflow_stage || 1)));
    const dateLabel = item.application_date
      ? `Applied ${formatShortDate(item.application_date)}`
      : `Updated ${formatShortDate(item.updated_at)}`;

    recentAppsBox.appendChild(
      el('div', { className: 'record-item' }, [
        el('div', {}, [
          el('strong', { textContent: `${roleLabel} — ${companyLabel}` }),
          el('p', { className: 'card-text', textContent: dateLabel }),
        ]),
        el('div', { className: 'record-item-actions' }, [
          el('span', { className: statusBadgeClass(item.status), textContent: item.status || 'Saved' }),
          el('a', {
            href: `/applications/new?app=${encodeURIComponent(item.id)}&stage=${stageNum}`,
            className: 'btn btn-secondary btn-sm',
            textContent: stageNum < 6 ? 'Continue' : 'Open',
          }),
        ]),
      ])
    );
  });
}

async function fetchDirectApplicationsRls(supabase, userId) {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('applications')
      .select('id, company_name, job_title, status, application_date, workflow_stage, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(6);

    if (!error && Array.isArray(data)) {
      return data;
    }

    if (error) {
      const { data: fallbackData, error: fallbackErr } = await supabase
        .from('applications')
        .select('id, company_name, job_title, status, application_date, updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(6);
      if (!fallbackErr && Array.isArray(fallbackData)) {
        return fallbackData;
      }
    }
  } catch {
    // Non-fatal; /api/dashboard remains authoritative fallback
  }
  return null;
}

document.addEventListener('DOMContentLoaded', async () => {
  const ctx = await enforceProtectedRoute();
  if (!ctx) return;

  const { supabase, session, user, profile } = ctx;
  const alertBox = document.getElementById('dashboard-alert');
  const meta = user['user_metadata'] || {};
  const fullName = (profile && profile.full_name) || meta.full_name || meta.name || '';
  const firstName = fullName ? fullName.split(/\s+/)[0] : 'there';

  const welcomeEl = document.getElementById('welcome-heading');
  if (welcomeEl) welcomeEl.textContent = `Welcome back, ${firstName}`;

  const continueSection = document.getElementById('continue-application-section');
  const continueBody = document.getElementById('continue-application-body');
  const recentAppsBox = document.getElementById('recent-applications-list');
  const quickDisclosure = document.getElementById('home-quick-disclosure');
  if (quickDisclosure) {
    quickDisclosure.open = window.innerWidth > 640;
  }

  renderSkeletonList(recentAppsBox, 3);

  let renderedDirectRls = false;
  let slowNoticeShown = false;

  // Query own applications via direct RLS (~150ms) and backend aggregate in parallel
  const rlsPromise = fetchDirectApplicationsRls(supabase, user.id).then((apps) => {
    if (apps && !renderedDirectRls) {
      renderedDirectRls = true;
      renderContinueCard(continueSection, continueBody, findIncompleteApplication(apps));
      renderRecentApplications(recentAppsBox, apps);
    }
    return apps;
  });

  const apiPromise = authApiRequest(session, '/api/dashboard', {
    method: 'GET',
    onSlowRequest: (msg) => {
      if (!renderedDirectRls) {
        slowNoticeShown = true;
        showAlert(alertBox, msg || 'Loading your recent applications...', 'info');
      }
    },
  });

  const [rlsApps, res] = await Promise.all([rlsPromise, apiPromise]);

  if (slowNoticeShown) {
    clearAlert(alertBox);
  }

  if (res.success && res.data) {
    const apps = res.data.recent_applications || [];
    const incomplete = res.data.incomplete_application || findIncompleteApplication(apps);
    renderContinueCard(continueSection, continueBody, incomplete);
    renderRecentApplications(recentAppsBox, apps);
    return;
  }

  // Only show error alert if direct RLS pre-load also did not produce data
  if (!rlsApps) {
    renderContinueCard(continueSection, continueBody, null);
    renderEmpty(recentAppsBox, 'Unable to load applications right now.');
    showAlert(
      alertBox,
      res.message || 'Unable to load recent applications right now. Please refresh shortly.',
      'error'
    );
  }
});
