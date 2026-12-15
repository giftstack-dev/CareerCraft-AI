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

const EXPECTED_CLEAN_REWRITES = {
  '/features': '/features.html',
  '/how-it-works': '/how-it-works.html',
  '/about': '/about.html',
  '/free-access': '/free-access.html',
  '/privacy': '/privacy.html',
  '/terms': '/terms.html',
  '/login': '/login.html',
  '/register': '/register.html',
  '/forgot-password': '/forgot-password.html',
  '/reset-password': '/reset-password.html',
  '/verify-email': '/verify-email.html',
  '/auth-callback': '/auth-callback.html',
  '/session-expired': '/session-expired.html',
  '/access-denied': '/access-denied.html',
  '/dashboard': '/dashboard.html',
  '/applications': '/applications.html',
  '/applications/new': '/application-studio.html',
  '/job-analyzer': '/job-analyzer.html',
  '/profile': '/profile.html',
  '/my-cvs': '/cv-upload.html',
  '/documents': '/documents.html',
  '/interviews': '/interview-prep.html',
  '/onboarding': '/onboarding.html',
  '/settings': '/settings.html',
};

const EXPECTED_LEGACY_REDIRECTS = {
  '/index.html': '/',
  '/features.html': '/features',
  '/how-it-works.html': '/how-it-works',
  '/about.html': '/about',
  '/free-access.html': '/free-access',
  '/privacy.html': '/privacy',
  '/terms.html': '/terms',
  '/login.html': '/login',
  '/register.html': '/register',
  '/forgot-password.html': '/forgot-password',
  '/reset-password.html': '/reset-password',
  '/verify-email.html': '/verify-email',
  '/auth-callback.html': '/auth-callback',
  '/session-expired.html': '/session-expired',
  '/access-denied.html': '/access-denied',
  '/dashboard.html': '/dashboard',
  '/applications.html': '/applications',
  '/application-studio.html': '/applications/new',
  '/application-studio': '/applications/new',
  '/job-analyzer.html': '/job-analyzer',
  '/profile.html': '/profile',
  '/cv-upload.html': '/my-cvs',
  '/cv-upload': '/my-cvs',
  '/documents.html': '/documents',
  '/interview-prep.html': '/interviews',
  '/interview-prep': '/interviews',
  '/onboarding.html': '/onboarding',
  '/settings.html': '/settings',
};

function parseNetlifyRedirects(tomlText) {
  const blocks = tomlText.split('[[redirects]]').slice(1);
  return blocks.map((block) => {
    const cleanBlock = block.split('[[headers]]')[0];
    const fromMatch = cleanBlock.match(/from\s*=\s*"([^"]+)"/);
    const toMatch = cleanBlock.match(/to\s*=\s*"([^"]+)"/);
    const statusMatch = cleanBlock.match(/status\s*=\s*(\d+)/);
    const forceMatch = cleanBlock.match(/force\s*=\s*(true|false)/);
    return {
      from: fromMatch ? fromMatch[1] : '',
      to: toMatch ? toMatch[1] : '',
      status: statusMatch ? Number(statusMatch[1]) : 0,
      force: forceMatch ? forceMatch[1] === 'true' : false,
    };
  });
}

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/dashboard') {
  const dom = new JSDOM(html, { url });
  const { window } = dom;
  const parsed = new URL(url);
  const navCalls = [];
  const fakeLocation = {
    href: url,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    origin: parsed.origin,
    replace: (target) => navCalls.push({ type: 'replace', target }),
    reload: () => navCalls.push({ type: 'reload', target: 'RELOAD' }),
  };
  let hrefValue = url;
  Object.defineProperty(fakeLocation, 'href', {
    get: () => hrefValue,
    set: (target) => {
      hrefValue = target;
      navCalls.push({ type: 'href', target });
    },
  });
  const fakeHistory = {
    replaceState: (_state, _title, nextUrl) => {
      const updated = new URL(String(nextUrl), parsed.origin);
      hrefValue = updated.href;
      fakeLocation.pathname = updated.pathname;
      fakeLocation.search = updated.search;
      fakeLocation.hash = updated.hash;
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

test('All 26 HTML files contain zero internal .html links and use root-leading asset URLs for nested routes', () => {
  const htmlFiles = fs.readdirSync(FRONTEND_DIR).filter((f) => f.endsWith('.html')).sort();
  assert.equal(htmlFiles.length, 26);

  for (const file of htmlFiles) {
    const src = fs.readFileSync(path.join(FRONTEND_DIR, file), 'utf8');
    const hrefMatches = [...src.matchAll(/href=(["'])([^"']+)\1/g)].map((m) => m[2]);
    const srcMatches = [...src.matchAll(/src=(["'])([^"']+)\1/g)].map((m) => m[2]);

    for (const href of hrefMatches) {
      assert.doesNotMatch(href, /\.html(?:[?#]|$)/i, `${file} still has .html link: ${href}`);
      assert.ok(
        href.startsWith('/') || href.startsWith('#') || href.startsWith('https://') || href.startsWith('http://') || href.startsWith('mailto:'),
        `${file} has relative href that would break on nested routes: ${href}`
      );
    }
    for (const assetSrc of srcMatches) {
      assert.ok(
        assetSrc.startsWith('/') || assetSrc.startsWith('https://') || assetSrc.startsWith('http://'),
        `${file} has relative src that would break on nested routes: ${assetSrc}`
      );
    }
  }
});

test('netlify.toml configures API proxy, forced 301 legacy redirects, 200 clean rewrites, 404 fallback, and headers without loops', () => {
  const toml = fs.readFileSync(path.join(ROOT_DIR, 'netlify.toml'), 'utf8');
  const rules = parseNetlifyRedirects(toml);

  assert.ok(rules.length > 50);
  assert.deepEqual(rules[0], {
    from: '/api/*',
    to: 'https://careercraft-ai-backend-1gec.onrender.com/api/:splat',
    status: 200,
    force: true,
  });
  assert.deepEqual(rules[rules.length - 1], {
    from: '/*',
    to: '/404.html',
    status: 404,
    force: false,
  });

  const redirect301 = new Map();
  const rewrite200 = new Map();

  for (const rule of rules.slice(1, -1)) {
    if (rule.status === 301) {
      redirect301.set(rule.from, rule);
      assert.doesNotMatch(rule.to, /\.html$/i, `301 redirect must point to clean route: ${rule.from} -> ${rule.to}`);
    } else if (rule.status === 200) {
      rewrite200.set(rule.from, rule);
      assert.equal(rule.force, false, `Internal rewrite must not force: ${rule.from}`);
      assert.ok(
        fs.existsSync(path.join(FRONTEND_DIR, rule.to.replace(/^\//, ''))),
        `Rewrite target missing: ${rule.to}`
      );
    } else {
      assert.fail(`Unexpected redirect status ${rule.status} for ${rule.from}`);
    }
  }

  for (const [legacyFrom, expectedTo] of Object.entries(EXPECTED_LEGACY_REDIRECTS)) {
    const found = redirect301.get(legacyFrom);
    assert.ok(found, `Missing 301 redirect for ${legacyFrom}`);
    assert.equal(found.to, expectedTo);
    assert.equal(found.force, true, `Legacy redirect ${legacyFrom} must set force = true`);
  }

  for (const [cleanFrom, expectedHtml] of Object.entries(EXPECTED_CLEAN_REWRITES)) {
    const found = rewrite200.get(cleanFrom);
    assert.ok(found, `Missing 200 rewrite for ${cleanFrom}`);
    assert.equal(found.to, expectedHtml);
    assert.ok(redirect301.get(`${cleanFrom}/`), `Missing trailing-slash 301 for ${cleanFrom}/`);
  }

  // Ensure no 301 -> 301 loop exists
  for (const [fromPath, rule] of redirect301.entries()) {
    assert.notEqual(rule.to, fromPath, `Self-redirect loop on ${fromPath}`);
    assert.equal(redirect301.has(rule.to), false, `Chained/looping 301 detected: ${fromPath} -> ${rule.to}`);
  }

  assert.ok(toml.includes('for = "/runtime-config.js"'));
  assert.ok(toml.includes('Cache-Control = "no-store, max-age=0"'));
  assert.ok(toml.includes('X-Frame-Options = "DENY"'));
});

test('Sidebar highlights active item cleanly across all clean routes including nested /applications/new and trailing slashes', async () => {
  installDomGlobals('<!doctype html><html><body></body></html>');
  const { initWorkspaceShell } = await import('../frontend/js/workspace-shell.js');

  const routeExpectations = [
    { path: '/dashboard', label: 'Home' },
    { path: '/applications', label: 'Applications' },
    { path: '/applications/new', label: 'Applications' },
    { path: '/applications/new/', label: 'Applications' },
    { path: '/job-analyzer', label: 'Applications' },
    { path: '/profile', label: 'My Profile' },
    { path: '/my-cvs', label: 'My Profile' },
    { path: '/documents', label: 'Documents' },
    { path: '/interviews', label: 'Interviews' },
    { path: '/settings', label: 'Settings' },
  ];

  const dashHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'dashboard.html'), 'utf8');
  for (const { path: routePath, label } of routeExpectations) {
    const { document } = installDomGlobals(dashHtml, `https://yourcareercraft.netlify.app${routePath}`);
    initWorkspaceShell({ user: { id: 'u1', email: 'ada@example.com' }, profile: { full_name: 'Ada Lovelace' } });

    const navLinks = Array.from(document.querySelectorAll('.workspace-sidebar a.sidebar-link'));
    assert.equal(navLinks.length, 6);
    navLinks.forEach((lnk) => {
      assert.doesNotMatch(lnk.getAttribute('href'), /\.html/i);
    });

    const activeLinks = navLinks.filter((lnk) => lnk.getAttribute('aria-current') === 'page');
    assert.equal(activeLinks.length, 1, `Expected 1 active link for ${routePath}`);
    assert.equal(activeLinks[0].querySelector('span').textContent, label);
    assert.equal(document.querySelector('.sidebar-brand').getAttribute('href'), '/dashboard');
  }
});

test('route-guard redirects to clean /login?next=... and /verify-email URLs without .html', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { enforceProtectedRoute } = await import('../frontend/js/route-guard.js');

  // Unauthenticated access to nested /applications/new?new=1
  {
    const { navCalls } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/applications/new?new=1');
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => ({
        auth: {
          getSession: async () => ({ data: { session: null }, error: null }),
          onAuthStateChange: () => {},
        },
      }),
      clearCachedWorkspaceProfile: () => {},
      recordAuthTiming: () => {},
    };
    const ctx = await enforceProtectedRoute();
    assert.equal(ctx, null);
    assert.deepEqual(navCalls, [{ type: 'replace', target: '/login?next=%2Fapplications%2Fnew%3Fnew%3D1' }]);
  }

  // Unverified email user redirected cleanly to /verify-email
  {
    const { navCalls } = installDomGlobals(html, 'https://yourcareercraft.netlify.app/applications/new?new=1');
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => ({
        auth: {
          getSession: async () => ({
            data: { session: { access_token: 'tok', user: { id: 'u1', email: 'ada@example.com' } } },
            error: null,
          }),
          getUser: async () => ({
            data: { user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: null } },
            error: null,
          }),
          onAuthStateChange: () => {},
          signOut: async () => {},
        },
      }),
      isUserEmailVerified: () => false,
      getCachedWorkspaceProfile: () => null,
      clearCachedWorkspaceProfile: () => {},
      recordAuthTiming: () => {},
    };
    const ctx = await enforceProtectedRoute();
    assert.equal(ctx, null);
    assert.deepEqual(navCalls, [{ type: 'replace', target: '/verify-email' }]);
  }
});

test('auth.js uses clean URLs for OAuth redirectTo, verification emailRedirectTo, recovery, and post-login ?next= redirects', async () => {
  const oauthCalls = [];
  const signUpCalls = [];
  const resetCalls = [];

  const mockSupabase = {
    auth: {
      signInWithOAuth: async (opts) => {
        oauthCalls.push(opts);
        return { error: null };
      },
      signUp: async (opts) => {
        signUpCalls.push(opts);
        return { data: { user: { id: 'u1', identities: [{ id: 'i1' }] }, session: null }, error: null };
      },
      resetPasswordForEmail: async (email, opts) => {
        resetCalls.push({ email, opts });
        return { error: null };
      },
      signInWithPassword: async () => ({
        data: {
          session: { access_token: 'tok', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } },
          user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' },
        },
        error: null,
      }),
      getSession: async () => ({ data: { session: null }, error: null }),
      updateUser: async () => ({ error: null }),
      signOut: async () => {},
    },
  };

  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => mockSupabase,
    isUserEmailVerified: () => true,
    fastResolveVerifiedProfile: async () => ({ id: 'u1', onboarding_status: 'completed' }),
    clearCachedWorkspaceProfile: () => {},
    recordAuthTiming: () => {},
  };

  // 1. Login + Google OAuth + safe ?next=/applications/new?app=app-99&stage=3
  {
    const loginHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'login.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(
      loginHtml,
      'https://yourcareercraft.netlify.app/login?next=%2Fapplications%2Fnew%3Fapp%3Dapp-99%26stage%3D3'
    );
    await import('../frontend/js/auth.js?t=login' + Date.now());
    document.dispatchEvent(new window.Event('DOMContentLoaded'));

    document.getElementById('google-oauth-btn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(oauthCalls[0].options.redirectTo, 'https://yourcareercraft.netlify.app/auth-callback');

    document.getElementById('email').value = 'ada@example.com';
    document.getElementById('password').value = 'correcthorsebatterystaple';
    document.getElementById('login-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(navCalls, [{ type: 'replace', target: '/applications/new?app=app-99&stage=3' }]);
  }

  // 2. Register emailRedirectTo & redirect to /verify-email?sent=1
  {
    const regHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'register.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(regHtml, 'https://yourcareercraft.netlify.app/register');
    await import('../frontend/js/auth.js?t=reg' + Date.now());
    document.dispatchEvent(new window.Event('DOMContentLoaded'));

    document.getElementById('full-name').value = 'Ada Lovelace';
    document.getElementById('email').value = 'ada@example.com';
    document.getElementById('password').value = 'correcthorsebatterystaple';
    document.getElementById('confirm-password').value = 'correcthorsebatterystaple';
    document.getElementById('accept-terms').checked = true;
    document.getElementById('register-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(signUpCalls[0].options.emailRedirectTo, 'https://yourcareercraft.netlify.app/verify-email');
    assert.deepEqual(navCalls, [{ type: 'replace', target: '/verify-email?sent=1' }]);
  }

  // 3. Forgot Password redirectTo uses /reset-password
  {
    const fpHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'forgot-password.html'), 'utf8');
    const { document, window } = installDomGlobals(fpHtml, 'https://yourcareercraft.netlify.app/forgot-password');
    await import('../frontend/js/auth.js?t=fp' + Date.now());
    document.dispatchEvent(new window.Event('DOMContentLoaded'));

    document.getElementById('email').value = 'ada@example.com';
    document.getElementById('forgot-password-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(resetCalls[0].opts.redirectTo, 'https://yourcareercraft.netlify.app/reset-password');
  }
});
