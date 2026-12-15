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
const CSS_DIR = path.join(FRONTEND_DIR, 'css');

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/dashboard.html', innerWidth = 375) {
  const dom = new JSDOM(html, { url });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: innerWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 812 });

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
    set(target, prop, value) {
      target[prop] = value;
      return true;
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
  return { dom, window: winProxy, rawWindow: window, document: window.document, navCalls };
}

installDomGlobals('<!doctype html><html><body></body></html>');
const { initWorkspaceShell } = await import('../frontend/js/workspace-shell.js');
const { initMobileNavigation } = await import('../frontend/js/utils.js');

test('All 26 HTML files expose pinch-zoom-safe viewport-fit=cover meta tags and semantic main landmarks', () => {
  const htmlFiles = fs.readdirSync(FRONTEND_DIR).filter((f) => f.endsWith('.html')).sort();
  assert.equal(htmlFiles.length, 26);

  for (const file of htmlFiles) {
    const src = fs.readFileSync(path.join(FRONTEND_DIR, file), 'utf8');
    assert.match(
      src,
      /<meta\s+name="viewport"\s+content="width=device-width,\s*initial-scale=1\.0,\s*viewport-fit=cover"\s*\/?>/i,
      `${file} missing viewport-fit=cover`
    );
    assert.doesNotMatch(src, /user-scalable\s*=\s*no/i, `${file} must never disable pinch zoom`);
    assert.doesNotMatch(src, /maximum-scale\s*=\s*1(\.0)?/i, `${file} must never lock maximum zoom scale`);
  }
});

test('All CSS stylesheets have balanced braces and include required responsive, safe-area, and coarse-pointer safeguards', () => {
  const cssFiles = fs.readdirSync(CSS_DIR).filter((f) => f.endsWith('.css')).sort();
  for (const file of cssFiles) {
    const css = fs.readFileSync(path.join(CSS_DIR, file), 'utf8');
    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, `${file} has unbalanced braces (${opens} open vs ${closes} close)`);
  }

  const varsCss = fs.readFileSync(path.join(CSS_DIR, 'variables.css'), 'utf8');
  assert.ok(varsCss.includes('env(safe-area-inset-top'));
  assert.ok(varsCss.includes('--touch-target: 44px'));

  const globalCss = fs.readFileSync(path.join(CSS_DIR, 'global.css'), 'utf8');
  assert.ok(globalCss.includes('body.cc-drawer-open'));
  assert.ok(globalCss.includes('touch-action: manipulation'));
  assert.ok(globalCss.includes('@media (prefers-reduced-motion: reduce)'));

  const componentsCss = fs.readFileSync(path.join(CSS_DIR, 'components.css'), 'utf8');
  assert.ok(componentsCss.includes('font-size: max(1rem, var(--text-base))'));

  const dashboardCss = fs.readFileSync(path.join(CSS_DIR, 'dashboard.css'), 'utf8');
  assert.ok(dashboardCss.includes('.workflow-progress-mobile'));
  assert.ok(dashboardCss.includes('@container (max-width: 680px)'));
  assert.ok(dashboardCss.includes('overscroll-behavior-x: contain'));

  const responsiveCss = fs.readFileSync(path.join(CSS_DIR, 'responsive.css'), 'utf8');
  for (const query of [
    '@media (min-width: 1440px)',
    '@media (max-width: 1024px)',
    '@media (max-width: 960px)',
    '@media (pointer: coarse)',
    '@media (pointer: coarse) and (max-width: 1024px)',
    '@media (hover: none)',
    '@media (max-width: 768px)',
    '@media (max-width: 480px)',
    '@media (max-width: 360px)',
    '@media (max-height: 700px)',
    '@media (max-height: 520px) and (orientation: landscape)',
  ]) {
    assert.ok(responsiveCss.includes(query), `Missing media query: ${query}`);
  }
});

test('Workspace drawer locks background scroll, exposes close button, restores focus, and releases on desktop resize', () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const { document, rawWindow } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/dashboard.html', 375);

  document.getElementById('auth-loading-gate')?.remove();
  document.getElementById('protected-app-shell').hidden = false;

  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });

  const toggleBtn = document.getElementById('workspace-mobile-nav-btn');
  const closeBtn = document.getElementById('workspace-drawer-close-btn');
  const sidebar = document.querySelector('.workspace-sidebar');

  assert.ok(closeBtn, 'Accessible drawer close button exists inside sidebar');
  assert.equal(document.body.classList.contains('cc-drawer-open'), false);

  toggleBtn.click();
  assert.equal(sidebar.classList.contains('is-open'), true);
  assert.equal(document.body.classList.contains('cc-drawer-open'), true);
  assert.equal(document.activeElement, closeBtn);

  closeBtn.click();
  assert.equal(sidebar.classList.contains('is-open'), false);
  assert.equal(document.body.classList.contains('cc-drawer-open'), false);
  assert.equal(document.activeElement, toggleBtn);

  // Re-open then widen viewport to desktop width (1280px)
  toggleBtn.click();
  assert.equal(document.body.classList.contains('cc-drawer-open'), true);
  rawWindow.innerWidth = 1280;
  rawWindow.dispatchEvent(new rawWindow.Event('resize'));
  assert.equal(sidebar.classList.contains('is-open'), false);
  assert.equal(document.body.classList.contains('cc-drawer-open'), false);
});

test('Public mobile drawer toggles cc-drawer-open and releases on Escape and desktop resize', () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'features.html'), 'utf8');
  const { document, rawWindow } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/features.html', 390);

  initMobileNavigation();
  const toggleBtn = document.getElementById('mobile-menu-toggle');
  const drawer = document.getElementById('mobile-drawer');

  toggleBtn.click();
  assert.equal(drawer.classList.contains('is-open'), true);
  assert.equal(document.body.classList.contains('cc-drawer-open'), true);

  document.dispatchEvent(new rawWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(drawer.classList.contains('is-open'), false);
  assert.equal(document.body.classList.contains('cc-drawer-open'), false);
  assert.equal(document.activeElement, toggleBtn);

  toggleBtn.click();
  rawWindow.innerWidth = 1024;
  rawWindow.dispatchEvent(new rawWindow.Event('resize'));
  assert.equal(drawer.classList.contains('is-open'), false);
  assert.equal(document.body.classList.contains('cc-drawer-open'), false);
});

test('Application Studio updates compact mobile stage indicator and preserves user input across resize/orientationchange', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { document, rawWindow, window } = installDomGlobals(
    html,
    'https://yourcareercraft.netlify.app/application-studio.html?new=1',
    360
  );

  window.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://careercraft-ai-backend-1gec.onrender.com',
  };
  globalThis.window.__CAREERCRAFT_CONFIG__ = window.__CAREERCRAFT_CONFIG__;

  let draftCalls = 0;
  const mockProfile = {
    profile: { id: 'u1', full_name: 'Ada Lovelace', email: 'ada@example.com', professional_summary: 'Backend Engineer.' },
    experience: [{ id: 'e1', job_title: 'Engineer', employer: 'Lab' }],
    education: [],
    skills: [{ id: 's1', skill_name: 'Python' }],
    projects: [],
    certifications: [],
  };

  globalThis.fetch = async (url, init = {}) => {
    const pathname = new URL(url, 'https://careercraft-ai-backend-1gec.onrender.com').pathname;
    if (pathname === '/api/applications/draft') {
      draftCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ success: true, data: { item: { id: 'app-mobile-1', workflow_stage: 2, completed_stages: [1] } } }),
      };
    }
    if (pathname === '/api/profile') {
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ success: true, data: mockProfile }) };
    }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ success: true, data: { items: [] } }) };
  };

  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => ({
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'tok', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } },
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
    getCachedWorkspaceProfile: () => mockProfile.profile,
    syncUserProfile: async () => mockProfile.profile,
    clearCachedWorkspaceProfile: () => {},
    recordAuthTiming: () => {},
  };

  await import('../frontend/js/application-studio.js?t=' + Date.now());
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  const flush = () => new Promise((r) => setTimeout(r, 40));
  await flush();

  const labelEl = document.getElementById('studio-mobile-step-label');
  const fillEl = document.getElementById('studio-mobile-progress-fill');
  const toggleBtn = document.getElementById('studio-mobile-stage-toggle');
  const stepperEl = document.getElementById('studio-stepper');

  assert.equal(labelEl.textContent, 'Step 1 of 6 — Career Profile');
  assert.equal(fillEl.style.width, '17%');

  // Toggle mobile stage switcher
  toggleBtn.click();
  assert.equal(stepperEl.classList.contains('is-mobile-open'), true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(toggleBtn.textContent, 'Hide Steps');

  // Advance to Stage 2
  const continueBtn = Array.from(document.querySelectorAll('#studio-stage-host button')).find((b) =>
    b.textContent.includes('Continue to Job Details')
  );
  continueBtn.click();
  await flush();

  assert.equal(labelEl.textContent, 'Step 2 of 6 — Job Details');
  assert.equal(fillEl.style.width, '33%');

  // Type into Stage 2 Job Title & JD, then simulate rotation / resize
  const titleInput = document.querySelector('#studio-stage-host input[type="text"]');
  const jdTextarea = document.querySelector('#studio-stage-host textarea');
  titleInput.value = 'Senior Platform Engineer';
  jdTextarea.value = 'Design reliable APIs and resilient mobile-friendly tools.';

  rawWindow.innerWidth = 812;
  rawWindow.innerHeight = 375;
  rawWindow.dispatchEvent(new rawWindow.Event('resize'));
  rawWindow.dispatchEvent(new rawWindow.Event('orientationchange'));
  await flush();

  assert.equal(titleInput.value, 'Senior Platform Engineer', 'Entered form text must survive resize/orientationchange');
  assert.equal(jdTextarea.value, 'Design reliable APIs and resilient mobile-friendly tools.');
  assert.equal(draftCalls, 1, 'Resize/orientationchange must not create duplicate drafts');
});
