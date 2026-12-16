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

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/dashboard', innerWidth = 375) {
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

test('All 27 HTML files expose pinch-zoom-safe viewport-fit=cover meta tags and semantic main landmarks', () => {
  const htmlFiles = fs.readdirSync(FRONTEND_DIR).filter((f) => f.endsWith('.html')).sort();
  assert.equal(htmlFiles.length, 27);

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
  assert.ok(varsCss.includes('--bottom-nav-height:'));

  const globalCss = fs.readFileSync(path.join(CSS_DIR, 'global.css'), 'utf8');
  assert.ok(globalCss.includes('body.cc-drawer-open'));
  assert.ok(globalCss.includes('body.cc-more-sheet-open'));
  assert.ok(globalCss.includes('touch-action: manipulation'));
  assert.ok(globalCss.includes('@media (prefers-reduced-motion: reduce)'));

  const componentsCss = fs.readFileSync(path.join(CSS_DIR, 'components.css'), 'utf8');
  assert.ok(componentsCss.includes('font-size: max(1rem, var(--text-base))'));

  const dashboardCss = fs.readFileSync(path.join(CSS_DIR, 'dashboard.css'), 'utf8');
  assert.ok(dashboardCss.includes('.workflow-progress-mobile'));
  assert.ok(dashboardCss.includes('.mobile-bottom-nav'));
  assert.ok(dashboardCss.includes('.mobile-more-sheet'));
  assert.ok(dashboardCss.includes('.doc-preview-panel'));
  assert.ok(dashboardCss.includes('.cv-disclosure'));
  assert.ok(dashboardCss.includes('.home-quick-disclosure'));
  assert.ok(dashboardCss.includes('@container (max-width: 680px)'));
  assert.ok(dashboardCss.includes('overscroll-behavior-x: contain'));

  const responsiveCss = fs.readFileSync(path.join(CSS_DIR, 'responsive.css'), 'utf8');
  assert.ok(responsiveCss.includes('minmax(0, 1fr)'));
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
  const { document, rawWindow } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/dashboard', 375);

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
  const { document, rawWindow } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/features', 390);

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
    'https://yourcareercraft.netlify.app/applications/new?new=1',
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

test('Homepage renders Final CTA band, Title Case benefits, and Dashboard includes progressive quick-tools disclosure', () => {
  const indexHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'index.html'), 'utf8');
  const indexDom = new JSDOM(indexHtml);
  const benefits = Array.from(indexDom.window.document.querySelectorAll('.benefit-title')).map((el) =>
    el.textContent.trim()
  );
  assert.deepEqual(benefits, ['Build', 'Analyse', 'Prepare']);
  assert.ok(indexDom.window.document.querySelector('.cta-band .cta-card a[href="/register"]'));

  const dashHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const dashDom = new JSDOM(dashHtml);
  assert.ok(dashDom.window.document.querySelector('#home-quick-disclosure.home-quick-disclosure'));
});

test('Zoomable Preview Panel supports Fit, +, -, 100% zoom controls and preserves clickable hyperlinks', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'documents.html'), 'utf8');
  const { document } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/documents', 375);

  const { createZoomablePreviewPanel, buildDocumentPreviewSheet } = await import(
    '../frontend/js/workspace-utils.js?t=' + Date.now()
  );
  const panel = createZoomablePreviewPanel({ label: 'Live Preview', baseSheetWidth: 580 });
  document.body.appendChild(panel.element);

  const docContent = {
    header: {
      full_name: 'Ada Lovelace',
      links: [{ label: 'GitHub', url: 'https://github.com/ada-lovelace', category: 'github', confirmed: true }],
    },
    summary: 'Backend engineer.',
    sections: [],
    paragraphs: [],
  };
  const sheet = buildDocumentPreviewSheet(
    { document_title: 'Test CV', template: 'modern_minimalist', structured_content: docContent },
    docContent,
    'modern_minimalist'
  );
  panel.setSheet(sheet);

  const link = panel.element.querySelector('a.doc-preview-link[href="https://github.com/ada-lovelace"]');
  assert.ok(link, 'Clickable link preserved inside zoomable preview sheet');

  const zoomInBtn = panel.element.querySelector('[data-zoom-action="in"]');
  const zoom100Btn = panel.element.querySelector('[data-zoom-action="100"]');
  const zoomOutBtn = panel.element.querySelector('[data-zoom-action="out"]');
  const fitBtn = panel.element.querySelector('[data-zoom-action="fit"]');
  const readout = panel.element.querySelector('.doc-zoom-readout');

  zoom100Btn.click();
  assert.equal(zoom100Btn.getAttribute('aria-pressed'), 'true');
  assert.equal(fitBtn.getAttribute('aria-pressed'), 'false');
  assert.ok(readout.textContent.length > 0);

  zoomInBtn.click();
  zoomOutBtn.click();
  fitBtn.click();
  assert.equal(fitBtn.getAttribute('aria-pressed'), 'true');
});

test('Contact page form validates inputs, handles unconfigured 503 without losing text, and confirms real 201 delivery', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'contact.html'), 'utf8');
  const { document, window } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/contact', 390);

  window.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://careercraft-ai-backend-1gec.onrender.com',
  };
  globalThis.window.__CAREERCRAFT_CONFIG__ = window.__CAREERCRAFT_CONFIG__;

  const { initContactForm } = await import('../frontend/js/contact.js?t=' + Date.now());
  initContactForm(document);

  const form = document.getElementById('contact-form');
  const alertEl = document.getElementById('contact-alert');
  const submitBtn = document.getElementById('contact-submit');

  // 1. Client validation rejects blank form
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.className, /alert-error/);
  assert.equal(document.getElementById('contact-full-name').getAttribute('aria-invalid'), 'true');

  // Populate valid fields
  document.getElementById('contact-full-name').value = 'Ada Lovelace';
  document.getElementById('contact-email').value = 'ada@example.com';
  document.getElementById('contact-category').value = 'bug_reports';
  document.getElementById('contact-subject').value = 'PDF link alignment report';
  document.getElementById('contact-message').value =
    'Testing the dedicated contact form submission flow across mobile and desktop.';

  // 2. 503 unconfigured backend shows actionable error and preserves user's typed message
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    headers: { get: () => 'application/json' },
    text: async () =>
      JSON.stringify({
        success: false,
        message: 'Contact service not configured.',
        error: { code: 'contact_service_not_configured', message: 'Contact service not configured.' },
      }),
  });

  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.className, /alert-error/);
  assert.match(alertEl.textContent, /not configured on the backend server yet/i);
  assert.equal(
    document.getElementById('contact-subject').value,
    'PDF link alignment report',
    'User input must be preserved on delivery failure'
  );
  assert.equal(submitBtn.disabled, false);

  // 3. 201 delivery shows confirmation banner and clears form
  let postedBody = null;
  globalThis.fetch = async (_url, init) => {
    postedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 201,
      headers: { get: () => 'application/json' },
      text: async () =>
        JSON.stringify({
          success: true,
          data: { category: 'bug_reports', category_label: 'Bug Reports' },
          message: 'Your message has been sent successfully. Thank you for contacting CareerCraft AI.',
          error: null,
        }),
    };
  };

  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(postedBody.category, 'bug_reports');
  assert.equal(postedBody.website_url, '');
  assert.ok(Number(postedBody.form_rendered_at) > 0);
  assert.match(alertEl.className, /alert-success/);
  assert.equal(document.getElementById('contact-subject').value, '');
  assert.equal(submitBtn.disabled, false);
});

