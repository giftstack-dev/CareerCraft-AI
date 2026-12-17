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

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/', innerWidth = 1280) {
  const dom = new JSDOM(html, { url });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: innerWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 840 });

  const parsed = new URL(url);
  const fakeLocation = {
    href: url,
    pathname: parsed.pathname,
    search: parsed.search,
    origin: parsed.origin,
    replace: () => {},
    reload: () => {},
  };
  const winProxy = new Proxy(window, {
    get(target, prop) {
      if (prop === 'location') return fakeLocation;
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
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.DOMException = window.DOMException;
  globalThis.FormData = window.FormData;
  globalThis.URL = window.URL;
  globalThis.URLSearchParams = window.URLSearchParams;
  globalThis.sessionStorage = window.sessionStorage;
  globalThis.localStorage = window.localStorage;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });
  return { dom, window: winProxy, rawWindow: window, document: window.document };
}

test('Homepage renders pre-populated illustrative success stories immediately with zero submission UI', () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'index.html'), 'utf8');
  const { document } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/', 1280);

  // Confirm all submission UI and empty-state copy were removed
  for (const removed of [
    'No verified success stories published yet',
    'Share Your Success Story',
    '/js/testimonials.js',
  ]) {
    assert.equal(html.includes(removed), false, `Removed content still found: ${removed}`);
  }
  assert.equal(document.getElementById('stories-empty'), null);
  assert.equal(document.getElementById('story-modal'), null);
  assert.equal(document.getElementById('story-form'), null);
  assert.equal(document.getElementById('share-story-trigger'), null);
  assert.equal(document.getElementById('share-story-empty-btn'), null);

  // Verify exact heading, subtitle, and 3 permanent illustrative persona cards
  const section = document.getElementById('success-stories');
  assert.ok(section, 'Success stories section exists');
  assert.equal(
    document.getElementById('stories-heading').textContent.trim(),
    'Real People. Real Career Progress.'
  );
  assert.equal(
    section.querySelector('.section-subtitle').textContent.trim(),
    'Discover how CareerCraft AI helps job seekers approach their next opportunity with confidence.'
  );
  assert.match(section.querySelector('.stories-disclosure-note').textContent, /Illustrative/i);

  const cards = Array.from(section.querySelectorAll('.story-card'));
  assert.equal(cards.length, 3);

  const expectedPersonas = [
    {
      name: 'Chidinma Okafor',
      initials: 'CO',
      role: 'Graduate Job Seeker',
      feature: 'AI CV Tailoring',
    },
    {
      name: 'Daniel Adeyemi',
      initials: 'DA',
      role: 'Technology Professional',
      feature: 'AI Cover Letter Generator',
    },
    {
      name: 'Aisha Mohammed',
      initials: 'AM',
      role: 'Early-Career Professional',
      feature: 'AI Interview Preparation',
    },
  ];

  cards.forEach((card, idx) => {
    const exp = expectedPersonas[idx];
    assert.ok(card.querySelector('.story-quote-icon svg'), `Card ${idx + 1} missing quote icon SVG`);
    assert.ok(card.querySelector('.story-quote').textContent.trim().length > 40);
    assert.equal(card.querySelector('.story-avatar').textContent.trim(), exp.initials);
    assert.equal(card.querySelector('.story-person-name').textContent.trim(), exp.name);
    assert.equal(card.querySelector('.story-person-role').textContent.trim(), exp.role);
    assert.equal(card.querySelector('.story-feature-label').textContent.trim(), 'Illustrative Experience');
    assert.equal(card.querySelector('.story-feature-name').textContent.trim(), exp.feature);
    assert.equal(card.querySelector('.story-rating'), null, 'Must not include fabricated star ratings');
  });

  // Responsive 3 / 2 / 1 grid rules present in stylesheets (including mobile desktop-site coarse pointer)
  const landingCss = fs.readFileSync(path.join(FRONTEND_DIR, 'css', 'landing.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(FRONTEND_DIR, 'css', 'responsive.css'), 'utf8');
  assert.match(landingCss, /\.stories-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(responsiveCss, /@media\s*\(max-width:\s*960px\)[\s\S]*?\.stories-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveCss, /@media\s*\(pointer:\s*coarse\)[\s\S]*?\.stories-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveCss, /@media\s*\(max-width:\s*640px\)[\s\S]*?\.stories-grid\s*\{[^}]*minmax\(0,\s*1fr\)/);
});

test('Floating Support Widget remains untouched on public & workspace pages with 4 options and mobile clearance', async () => {
  const dashHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  const { document: dashDoc, window: dashWin } = installDomGlobals(
    dashHtml,
    'https://yourcareercraft.netlify.app/dashboard',
    375
  );
  dashWin.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://careercraft-ai-backend-1gec.onrender.com',
  };
  globalThis.window.__CAREERCRAFT_CONFIG__ = dashWin.__CAREERCRAFT_CONFIG__;

  const { initWorkspaceShell } = await import('../frontend/js/workspace-shell.js?t=support' + Date.now());
  initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });

  const root = dashDoc.getElementById('cc-support-root');
  const trigger = dashDoc.getElementById('cc-support-trigger');
  const panel = dashDoc.getElementById('cc-support-panel');
  assert.ok(root && trigger && panel);
  assert.equal(root.classList.contains('cc-support-has-bottom-nav'), true);

  trigger.click();
  assert.equal(panel.hidden, false);
  assert.equal(dashDoc.getElementById('cc-support-heading').textContent, 'CareerCraft Support');
  assert.equal(panel.querySelector('.cc-support-welcome').textContent, 'Hi there! How can we help you today?');

  const optionLabels = Array.from(panel.querySelectorAll('.cc-support-option-btn strong')).map((el) => el.textContent);
  assert.deepEqual(optionLabels, [
    'Frequently Asked Questions',
    'Contact Support',
    'Report an Issue',
    'Share Feedback',
  ]);
});
