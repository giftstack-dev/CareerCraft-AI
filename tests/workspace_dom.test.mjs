// @ts-nocheck
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';

register('./mock_loader.mjs', import.meta.url);

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');

const PROTECTED_PAGES = [
  { file: 'dashboard.html', route: '/dashboard' },
  { file: 'applications.html', route: '/applications' },
  { file: 'application-studio.html', route: '/applications/new' },
  { file: 'profile.html', route: '/profile' },
  { file: 'cv-upload.html', route: '/my-cvs' },
  { file: 'documents.html', route: '/documents' },
  { file: 'interview-prep.html', route: '/interviews' },
  { file: 'settings.html', route: '/settings' },
  { file: 'job-analyzer.html', route: '/job-analyzer' },
  { file: 'onboarding.html', route: '/onboarding' },
];

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/dashboard') {
  const dom = new JSDOM(html, { url });
  const { window } = dom;
  const parsed = new URL(url);
  const navCalls = [];
  const fakeLocation = {
    href: url,
    pathname: parsed.pathname,
    search: parsed.search,
    origin: parsed.origin,
    replace: (target) => navCalls.push(target),
    reload: () => navCalls.push('RELOAD'),
  };
  const fakeHistory = {
    replaceState: (_state, _title, nextUrl) => {
      const updated = new URL(String(nextUrl), parsed.origin);
      fakeLocation.href = updated.href;
      fakeLocation.pathname = updated.pathname;
      fakeLocation.search = updated.search;
    },
  };
  const winProxy = new Proxy(window, {
    get(target, prop) {
      if (prop === 'location') return fakeLocation;
      if (prop === 'history') return fakeHistory;
      if (prop === 'scrollTo') return () => {};
      const val = Reflect.get(target, prop);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });

  globalThis.window = winProxy;
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  globalThis.Element = window.Element;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.Event = window.Event;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.DOMException = window.DOMException;
  globalThis.FormData = window.FormData;
  globalThis.URL = window.URL;
  globalThis.URLSearchParams = window.URLSearchParams;
  globalThis.sessionStorage = window.sessionStorage;
  globalThis.localStorage = window.localStorage;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });
  return { dom, window: winProxy, document: window.document, navCalls, fakeLocation };
}

const { initWorkspaceShell } = await import('../frontend/js/workspace-shell.js');
const { classifyRouteGuardError, enforceProtectedRoute } = await import('../frontend/js/route-guard.js');

test('Topbar DOM initialization across all 10 protected pages (direct + nested titles)', () => {
  for (const { file, route } of PROTECTED_PAGES) {
    const html = fs.readFileSync(path.join(FRONTEND_DIR, file), 'utf8');
    const { document } = installDomGlobals(html, `https://yourcareercraft.netlify.app${route}`);

    assert.doesNotThrow(
      () => initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } }),
      `Failed on ${file}`
    );

    const topbar = document.querySelector('.workspace-topbar');
    const leftGroup = topbar.querySelector('.workspace-topbar-left');
    const toggleBtn = document.getElementById('workspace-mobile-nav-btn');
    const titleEl = topbar.querySelector('.workspace-page-title');
    const links = document.querySelectorAll('.workspace-sidebar a.sidebar-link');

    assert.ok(leftGroup, `${file}: .workspace-topbar-left created`);
    assert.equal(leftGroup.parentNode, topbar, `${file}: leftGroup is direct child of topbar`);
    assert.ok(toggleBtn, `${file}: mobile nav toggle exists`);
    assert.equal(toggleBtn.parentNode, leftGroup, `${file}: toggleBtn lives in leftGroup`);
    assert.ok(titleEl, `${file}: title exists`);
    assert.ok(leftGroup.contains(titleEl), `${file}: title remains inside leftGroup`);
    assert.equal(links.length, 6, `${file}: consolidated 6 nav links rendered`);
    assert.equal(document.getElementById('header-user-name').textContent, 'Ada Lovelace');

    if (file === 'application-studio.html') {
      const saveStatus = document.getElementById('studio-save-status');
      assert.ok(saveStatus, 'application-studio preserves #studio-save-status');
      assert.ok(leftGroup.contains(saveStatus), 'saveStatus remains sibling inside topbar-left');
    }
  }
});

test('Topbar handles deeply nested title, missing title, and existing .workspace-topbar-left wrapper', () => {
  // 1. Deeply nested title (2 levels inside topbar)
  {
    const { document } = installDomGlobals(`
      <html><body>
        <aside class="workspace-sidebar"></aside>
        <header class="workspace-topbar">
          <div class="outer"><div class="inner"><h1 class="workspace-page-title">Deep Title</h1><span id="extra-chip">Saved</span></div></div>
          <div class="workspace-user-bar"><span id="header-user-name">Account</span></div>
        </header>
      </body></html>
    `);
    initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' } });
    const leftGroup = document.querySelector('.workspace-topbar > .workspace-topbar-left');
    assert.ok(leftGroup);
    assert.ok(leftGroup.contains(document.querySelector('.workspace-page-title')));
    assert.ok(document.getElementById('extra-chip'));
    assert.equal(document.querySelectorAll('#workspace-mobile-nav-btn').length, 1);
  }

  // 2. Missing title
  {
    const { document } = installDomGlobals(`
      <html><body>
        <aside class="workspace-sidebar"></aside>
        <header class="workspace-topbar">
          <div class="workspace-user-bar"><span id="header-user-name">Account</span></div>
        </header>
      </body></html>
    `);
    initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' } });
    const topbar = document.querySelector('.workspace-topbar');
    assert.equal(topbar.firstElementChild.className, 'workspace-topbar-left');
    assert.ok(topbar.querySelector('#workspace-mobile-nav-btn'));
  }

  // 3. Existing .workspace-topbar-left wrapper
  {
    const { document } = installDomGlobals(`
      <html><body>
        <aside class="workspace-sidebar"></aside>
        <header class="workspace-topbar">
          <div class="workspace-topbar-left"><h1 class="workspace-page-title">Existing Wrapper</h1></div>
          <div class="workspace-user-bar"><span id="header-user-name">Account</span></div>
        </header>
      </body></html>
    `);
    initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' } });
    assert.equal(document.querySelectorAll('.workspace-topbar-left').length, 1);
    assert.equal(document.querySelectorAll('#workspace-mobile-nav-btn').length, 1);
  }
});

test('Repeated initWorkspaceShell is idempotent and mobile drawer toggles cleanly without duplicate listeners', () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { document, window } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/applications/new?new=1');

  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });
  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace (Updated)' } });
  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace (Updated)' } });

  assert.equal(document.querySelectorAll('.workspace-topbar-left').length, 1);
  assert.equal(document.querySelectorAll('#workspace-mobile-nav-btn').length, 1);
  assert.equal(document.querySelectorAll('#workspace-sidebar-backdrop').length, 1);
  assert.equal(document.querySelectorAll('.workspace-sidebar a.sidebar-link').length, 6);
  assert.equal(document.getElementById('header-user-name').textContent, 'Ada Lovelace (Updated)');

  const toggleBtn = document.getElementById('workspace-mobile-nav-btn');
  const sidebar = document.querySelector('.workspace-sidebar');
  const backdrop = document.getElementById('workspace-sidebar-backdrop');

  // Single click opens drawer (not double-toggled back closed)
  toggleBtn.click();
  assert.equal(sidebar.classList.contains('is-open'), true);
  assert.equal(backdrop.hidden, false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

  // Escape key closes drawer
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(sidebar.classList.contains('is-open'), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  // Re-open and close via sidebar link click
  toggleBtn.click();
  assert.equal(sidebar.classList.contains('is-open'), true);
  sidebar.querySelector('a.sidebar-link').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(sidebar.classList.contains('is-open'), false);
});

test('Mobile bottom navigation and More sheet open cleanly, close on Escape/resize, and highlight a single tab on /my-cvs', () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'cv-upload.html'), 'utf8');
  const { document, window } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/my-cvs');
  document.getElementById('auth-loading-gate')?.remove();
  document.getElementById('protected-app-shell').hidden = false;

  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });
  // Ensure idempotency on repeat call
  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });

  const bottomNav = document.getElementById('mobile-bottom-nav');
  const moreBtn = document.getElementById('mobile-more-nav-btn');
  const moreSheet = document.getElementById('workspace-more-sheet');
  const moreBackdrop = document.getElementById('workspace-more-backdrop');

  assert.ok(bottomNav);
  assert.equal(document.querySelectorAll('#mobile-bottom-nav').length, 1);
  assert.equal(document.querySelectorAll('#workspace-more-sheet').length, 1);

  // On /my-cvs, Profile tab is active and More button must NOT double-highlight
  const profileTab = bottomNav.querySelector('a[href="/profile"]');
  assert.equal(profileTab.getAttribute('aria-current'), 'page');
  assert.equal(moreBtn.classList.contains('is-active'), false);

  // Inside More sheet, My CVs link is marked current
  assert.equal(moreSheet.querySelector('a[href="/my-cvs"]').getAttribute('aria-current'), 'page');
  assert.ok(moreSheet.querySelector('[data-logout-btn]'));

  // Open More sheet -> Escape closes & restores focus
  moreBtn.click();
  assert.equal(moreSheet.hidden, false);
  assert.equal(moreBackdrop.hidden, false);
  assert.equal(document.body.classList.contains('cc-more-sheet-open'), true);

  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(moreSheet.hidden, true);
  assert.equal(moreBackdrop.hidden, true);
  assert.equal(document.body.classList.contains('cc-more-sheet-open'), false);
  assert.equal(document.activeElement, moreBtn);
});

test('Route guard error classification separates timeout, render, backend unavailable, abort, and unexpected errors', () => {
  assert.equal(classifyRouteGuardError(Object.assign(new Error('timeout'), { code: 'REQUEST_TIMEOUT', isTimeout: true })).title, 'Session Verification Timed Out');
  assert.equal(classifyRouteGuardError(Object.assign(new Error('abort'), { name: 'AbortError' })).title, 'Verification Cancelled');
  assert.equal(classifyRouteGuardError(Object.assign(new Error('insertBefore failed'), { code: 'WORKSPACE_RENDER_ERROR' })).title, 'Workspace Display Error');
  assert.equal(classifyRouteGuardError(Object.assign(new Error('Failed to fetch'), { name: 'TypeError' })).title, 'Service Temporarily Unavailable');
  assert.equal(classifyRouteGuardError(new Error('Cannot read properties of undefined')).title, 'Workspace Startup Issue');
});

test('Route guard fast cached reveal + background revalidation updates UI without DOM corruption', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { document, navCalls } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/applications/new?new=1');

  let clearCalled = 0;
  let syncCalled = 0;
  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => ({
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'tok-1', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } },
          error: null,
        }),
        onAuthStateChange: () => {},
        signOut: async () => {},
      },
    }),
    isUserEmailVerified: () => true,
    getCachedWorkspaceProfile: () => ({ id: 'u1', full_name: 'Ada Cached', onboarding_completed: true }),
    syncUserProfile: async () => {
      syncCalled += 1;
      return { id: 'u1', full_name: 'Ada Synced' };
    },
    clearCachedWorkspaceProfile: () => {
      clearCalled += 1;
    },
    recordAuthTiming: () => {},
  };

  const ctx = await enforceProtectedRoute();
  assert.ok(ctx);
  assert.equal(document.getElementById('protected-app-shell').hidden, false);
  assert.equal(document.getElementById('auth-loading-gate'), null);
  assert.equal(document.getElementById('header-user-name').textContent, 'Ada Cached');

  // Allow background revalidation promise microtasks to finish
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(syncCalled, 1);
  assert.equal(clearCalled, 0);
  assert.equal(navCalls.length, 0);
  assert.equal(document.getElementById('header-user-name').textContent, 'Ada Synced');
  assert.equal(document.querySelectorAll('#workspace-mobile-nav-btn').length, 1);
  assert.equal(document.querySelectorAll('.workspace-topbar-left').length, 1);
});

test('Route guard handles expired session by redirecting cleanly and clearing cache', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const { navCalls } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/dashboard');

  let clearCalled = 0;
  let signedOut = 0;
  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => ({
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'expired-tok', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } },
          error: null,
        }),
        getUser: async () => ({ data: { user: null }, error: { message: 'JWT expired' } }),
        onAuthStateChange: () => {},
        signOut: async () => {
          signedOut += 1;
        },
      },
    }),
    isUserEmailVerified: () => true,
    getCachedWorkspaceProfile: () => null,
    clearCachedWorkspaceProfile: () => {
      clearCalled += 1;
    },
    recordAuthTiming: () => {},
  };

  const ctx = await enforceProtectedRoute();
  assert.equal(ctx, null);
  assert.equal(clearCalled, 1);
  assert.equal(signedOut, 1);
  assert.deepEqual(navCalls, ['/session-expired']);
});

test('Route guard never labels workspace DOM render errors as timeouts and preserves valid session', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { document, navCalls } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/applications/new?new=1');

  // Force a DOM error inside revealWorkspace -> initWorkspaceShell
  const origQuerySelector = document.querySelector.bind(document);
  document.querySelector = (sel) => {
    if (sel === '.workspace-sidebar') {
      throw new DOMException('Simulated topbar insertBefore DOM failure', 'NotFoundError');
    }
    return origQuerySelector(sel);
  };

  let clearCalled = 0;
  let signedOut = 0;
  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => ({
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'valid-tok', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } },
          error: null,
        }),
        onAuthStateChange: () => {},
        signOut: async () => {
          signedOut += 1;
        },
      },
    }),
    isUserEmailVerified: () => true,
    getCachedWorkspaceProfile: () => ({ id: 'u1', full_name: 'Ada Lovelace' }),
    clearCachedWorkspaceProfile: () => {
      clearCalled += 1;
    },
    recordAuthTiming: () => {},
  };

  const origConsoleError = console.error;
  console.error = () => {};
  let ctx;
  try {
    ctx = await enforceProtectedRoute();
  } finally {
    console.error = origConsoleError;
  }

  assert.equal(ctx, null);
  assert.equal(clearCalled, 0, 'Must NOT clear cached session on DOM render error');
  assert.equal(signedOut, 0, 'Must NOT sign out authenticated user on DOM render error');
  assert.equal(navCalls.length, 0, 'Must NOT redirect to login or session-expired on DOM render error');

  const gateHeading = document.querySelector('#auth-loading-gate h1');
  assert.ok(gateHeading);
  assert.equal(gateHeading.textContent, 'Workspace Display Error');
  assert.notEqual(gateHeading.textContent, 'Session Verification Timed Out');
  assert.ok(document.querySelector('#auth-loading-gate a[href="/dashboard"]'), 'Offers Return Home recovery link');
});

test('End-to-end 6-stage Application Workspace (?new=1 and ?app=<id> resume) inside JSDOM', async () => {
  // Verify New Application CTA on dashboard.html and applications.html links to /applications/new?new=1
  const dashHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const appsHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'applications.html'), 'utf8');
  assert.ok(dashHtml.includes('href="/applications/new?new=1"'));
  assert.ok(appsHtml.includes('href="/applications/new?new=1"'));

  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { document, window } = installDomGlobals(
    html,
    'https://yourcareercraft.netlify.app/applications/new?new=1'
  );

  // Set config on window to avoid runtime-config network request
  window.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://careercraft-ai-backend-1gec.onrender.com',
  };
  globalThis.window.__CAREERCRAFT_CONFIG__ = window.__CAREERCRAFT_CONFIG__;

  const apiCalls = [];
  const docId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const jobId = 'jjjjjjjj-jjjj-4jjj-8jjj-jjjjjjjjjjjj';
  const appId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const mockProfile = {
    profile: { id: 'u1', full_name: 'Ada Lovelace', email: 'ada@example.com', target_role: 'Backend Engineer', professional_summary: 'Experienced Python and API engineer.' },
    experience: [{ id: 'e1', job_title: 'Software Engineer', employer: 'Analytical Engines' }],
    education: [{ id: 'ed1', qualification: 'BSc CS', institution: 'London' }],
    skills: [{ id: 's1', skill_name: 'Python' }],
    projects: [],
    certifications: [],
  };

  let currentApp = {
    id: appId,
    company_name: 'Draft Application',
    job_title: 'Target Role',
    status: 'Preparing',
    workflow_stage: 1,
    completed_stages: [1],
  };

  let currentDoc = {
    id: docId,
    document_type: 'cv',
    document_title: 'CV — Backend Engineer (Acme)',
    template: 'classic_professional',
    document_status: 'draft',
    current_version: 1,
    validation_info: { verification_status: 'verified', grounding_report: { verification_status: 'verified' } },
    structured_content: {
      header: { full_name: 'Ada Lovelace', email: 'ada@example.com', links: [{ label: 'GitHub', url: 'https://github.com/ada', category: 'github', confirmed: true }] },
      summary: 'Original summary.',
      sections: [{ heading: 'Experience', body: '', bullets: ['Built Flask APIs'], links: [], entries: [] }],
      paragraphs: [],
      closing: '',
    },
    updated_at: '2026-12-15T00:00:00Z',
  };

  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url, 'https://careercraft-ai-backend-1gec.onrender.com').pathname;
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    apiCalls.push({ method, pathname, body });

    const jsonResp = (payload, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    });

    if (pathname === '/api/profile') return jsonResp({ success: true, data: mockProfile });
    if (pathname === '/api/cv') return jsonResp({ success: true, data: { items: [] } });
    if (pathname === '/api/jobs') return jsonResp({ success: true, data: { items: [] } });
    if (pathname === '/api/applications/draft') {
      currentApp = { ...currentApp, ...(body || {}), id: appId };
      return jsonResp({ success: true, data: { item: currentApp } });
    }
    if (pathname === `/api/applications/${appId}`) {
      if (method === 'PUT') {
        currentApp = {
          ...currentApp,
          ...(body || {}),
          ...(body && body.mark_submitted ? { status: 'Applied', application_date: '2026-12-15' } : {}),
        };
      }
      return jsonResp({ success: true, data: { item: currentApp } });
    }
    if (pathname === '/api/jobs/analyze') {
      const job = {
        id: jobId,
        job_title: body.job_title,
        company_name: body.company_name,
        job_url: body.job_url,
        application_deadline: body.application_deadline,
        original_job_description: body.original_job_description,
      };
      const analysis = {
        id: 'an-1',
        structured_analysis: {
          mandatory_requirements: ['Python', 'Flask'],
          required_skills: ['PostgreSQL'],
          preferred_requirements: [],
          responsibilities: ['Build REST APIs'],
          requested_documents: ['CV', 'Cover Letter'],
          screening_questions: [],
        },
        compatibility_results: {
          alignment_score: 88,
          score_explanation: 'Strong overlap with Python.',
          matching_skills: ['Python'],
          missing_requirements: ['Kubernetes'],
        },
      };
      currentApp = { ...currentApp, job_opportunity_id: jobId, job_title: job.job_title, company_name: job.company_name, workflow_stage: 3, completed_stages: [1, 2] };
      return jsonResp({ success: true, data: { job, analysis, compatibility: analysis.compatibility_results, application: currentApp } });
    }
    if (pathname === '/api/documents/generate') {
      currentApp = { ...currentApp, workflow_stage: 5, completed_stages: [1, 2, 3, 4] };
      return jsonResp({ success: true, data: { items: [currentDoc], failed_items: [], partial: false, application: currentApp } }, 201);
    }
    if (pathname === `/api/documents/${docId}/regenerate-section`) {
      currentDoc = {
        ...currentDoc,
        current_version: 2,
        document_status: 'reviewed',
        structured_content: { ...currentDoc.structured_content, summary: 'Updated crisp Python summary.' },
      };
      return jsonResp({ success: true, data: { item: currentDoc } });
    }
    if (pathname === `/api/documents/${docId}/approve`) {
      currentDoc = { ...currentDoc, document_status: 'approved' };
      return jsonResp({ success: true, data: { item: currentDoc } });
    }
    if (pathname === `/api/applications/${appId}/workspace`) {
      return jsonResp({
        success: true,
        data: {
          application: currentApp,
          profile: mockProfile,
          job: { id: jobId, job_title: 'Backend Engineer', company_name: 'Acme', job_url: 'https://acme.example/jobs/1' },
          analysis: { structured_analysis: { required_skills: ['Python'] }, compatibility_results: { alignment_score: 88 } },
          documents: [currentDoc],
        },
      });
    }
    return jsonResp({ success: true, data: {} });
  };

  globalThis.__CC_TEST_GUARD__ = {
    enforceProtectedRoute: async () => {
      initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: mockProfile.profile });
      document.getElementById('auth-loading-gate')?.remove();
      document.getElementById('protected-app-shell').hidden = false;
      return {
        session: { access_token: 'valid-jwt' },
        user: { id: 'u1', email: 'ada@example.com' },
        profile: mockProfile.profile,
      };
    },
  };

  await import('../frontend/js/application-studio.js?t=' + Date.now());
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  const flush = () => new Promise((r) => setTimeout(r, 30));
  await flush();

  // Stage 1: Career Profile ready -> Continue to Job Details
  assert.ok(document.querySelector('[data-stage="1"].is-active'));
  assert.ok(document.getElementById('studio-stage-host').textContent.includes('1. Verify Your Career Profile'));
  const continueStage1 = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Continue to Job Details')
  );
  assert.ok(continueStage1);
  continueStage1.click();
  await flush();

  // Stage 2: Job Details -> fill form and submit
  assert.ok(document.querySelector('[data-stage="2"].is-active'));
  const inputs = document.querySelectorAll('#studio-stage-host input');
  const textareas = document.querySelectorAll('#studio-stage-host textarea');
  inputs[0].value = 'Backend Engineer';
  inputs[1].value = 'Acme';
  inputs[2].value = 'https://acme.example/jobs/1';
  textareas[0].value = 'Build Python Flask APIs and PostgreSQL services for Acme.';
  document.querySelector('#studio-stage-host form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();

  // Stage 3: Auto-advanced to Job Analysis -> Prepare My Application
  assert.ok(document.querySelector('[data-stage="3"].is-active'));
  assert.ok(document.getElementById('studio-stage-host').textContent.includes('88%'));
  const prepareBtn = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Prepare My Application')
  );
  prepareBtn.click();
  await flush();

  // Stage 4: Document Generation -> Generate Tailored Documents
  assert.ok(document.querySelector('[data-stage="4"].is-active'));
  document.querySelector('#studio-stage-host form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();

  // Stage 5: Auto-advanced to Review & Approval -> clickable link preserved, section regen works, Approve sets Ready to Apply
  assert.ok(document.querySelector('[data-stage="5"].is-active'));
  const previewLink = document.querySelector('#studio-stage-host a.doc-preview-link[href="https://github.com/ada"]');
  assert.ok(previewLink, 'Confirmed CV hyperlink rendered as clickable link in preview');

  const regenSummaryBtn = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Regenerate Summary')
  );
  assert.ok(regenSummaryBtn);
  regenSummaryBtn.click();
  await flush();
  assert.ok(document.getElementById('studio-stage-host').textContent.includes('Updated crisp Python summary.'));

  const approveBtn = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Approve Documents & Finish')
  );
  approveBtn.click();
  await flush();

  // Stage 6: Download & Track -> Ready to Apply (NOT Applied until user clicks Mark as Submitted)
  assert.ok(document.querySelector('[data-stage="6"].is-active'));
  assert.equal(currentApp.status, 'Ready to Apply');
  assert.ok(document.querySelector(`a[href*="/interviews"][href*="app=${appId}"]`), 'Interview prep handoff link present');

  const markAppliedBtn = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Mark as Submitted / Applied')
  );
  assert.ok(markAppliedBtn);
  markAppliedBtn.click();
  await flush();
  assert.equal(currentApp.status, 'Applied');

  // Verify Resume (?app=<id>&stage=4) loads workspace directly without creating another draft
  const draftCallsBeforeResume = apiCalls.filter((c) => c.pathname === '/api/applications/draft').length;
  const resumeDom = installDomGlobals(
    html,
    `https://yourcareercraft.netlify.app/applications/new?app=${appId}&stage=4`
  );
  globalThis.window.__CAREERCRAFT_CONFIG__ = window.__CAREERCRAFT_CONFIG__;
  await import('../frontend/js/application-studio.js?t=' + (Date.now() + 1));
  resumeDom.document.dispatchEvent(new resumeDom.window.Event('DOMContentLoaded'));
  await flush();
  assert.ok(resumeDom.document.querySelector('[data-stage="4"].is-active'));
  const draftCallsAfterResume = apiCalls.filter((c) => c.pathname === '/api/applications/draft').length;
  assert.equal(draftCallsAfterResume, draftCallsBeforeResume, 'Resuming existing app must not create duplicate drafts');
});
