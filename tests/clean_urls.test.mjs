// @ts-nocheck
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { preview } from 'vite';

register('./mock_loader.mjs', import.meta.url);

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const CLEAN_ROUTES = [
  '/features',
  '/how-it-works',
  '/about',
  '/contact',
  '/free-access',
  '/privacy',
  '/terms',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/auth-callback',
  '/session-expired',
  '/access-denied',
  '/dashboard',
  '/applications',
  '/applications/new',
  '/job-analyzer',
  '/profile',
  '/my-cvs',
  '/documents',
  '/interviews',
  '/onboarding',
  '/settings',
];

const EXPECTED_LEGACY_302_REDIRECTS = {
  '/features.html': '/features/',
  '/how-it-works.html': '/how-it-works/',
  '/about.html': '/about/',
  '/contact.html': '/contact/',
  '/free-access.html': '/free-access/',
  '/privacy.html': '/privacy/',
  '/terms.html': '/terms/',
  '/login.html': '/login/',
  '/register.html': '/register/',
  '/forgot-password.html': '/forgot-password/',
  '/reset-password.html': '/reset-password/',
  '/verify-email.html': '/verify-email/',
  '/auth-callback.html': '/auth-callback/',
  '/session-expired.html': '/session-expired/',
  '/access-denied.html': '/access-denied/',
  '/dashboard.html': '/dashboard/',
  '/applications.html': '/applications/',
  '/application-studio.html': '/applications/new/',
  '/application-studio': '/applications/new/',
  '/job-analyzer.html': '/job-analyzer/',
  '/profile.html': '/profile/',
  '/cv-upload.html': '/my-cvs/',
  '/cv-upload': '/my-cvs/',
  '/documents.html': '/documents/',
  '/interview-prep.html': '/interviews/',
  '/interview-prep': '/interviews/',
  '/onboarding.html': '/onboarding/',
  '/settings.html': '/settings/',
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

test('All 27 source HTML files contain zero internal .html links and use root-leading asset URLs', () => {
  const htmlFiles = fs.readdirSync(FRONTEND_DIR).filter((f) => f.endsWith('.html')).sort();
  assert.equal(htmlFiles.length, 27);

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

test('dist/ emits directory-based index.html routes without flat *.html collisions and keeps root-relative assets', () => {
  assert.ok(fs.existsSync(DIST_DIR), 'dist/ must exist (run npm run build)');
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html missing');
  assert.ok(fs.existsSync(path.join(DIST_DIR, '404.html')), 'dist/404.html missing');
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'runtime-config.js')), 'dist/runtime-config.js missing');

  // Ensure no flat *.html files (other than index.html and 404.html) exist at dist root
  const rootHtmlFiles = fs.readdirSync(DIST_DIR).filter((f) => f.endsWith('.html')).sort();
  assert.deepEqual(rootHtmlFiles, ['404.html', 'index.html']);

  for (const route of CLEAN_ROUTES) {
    const builtIndex = path.join(DIST_DIR, route.replace(/^\//, ''), 'index.html');
    assert.ok(fs.existsSync(builtIndex), `Missing directory-based page: ${builtIndex}`);

    const html = fs.readFileSync(builtIndex, 'utf8');
    const hrefMatches = [...html.matchAll(/href=(["'])([^"']+)\1/g)].map((m) => m[2]);
    const srcMatches = [...html.matchAll(/src=(["'])([^"']+)\1/g)].map((m) => m[2]);
    for (const href of hrefMatches) {
      assert.ok(
        href.startsWith('/') || href.startsWith('#') || href.startsWith('https://') || href.startsWith('http://') || href.startsWith('mailto:'),
        `${route}/index.html has non-root href: ${href}`
      );
    }
    for (const assetSrc of srcMatches) {
      assert.ok(
        assetSrc.startsWith('/') || assetSrc.startsWith('https://') || assetSrc.startsWith('http://'),
        `${route}/index.html has non-root src: ${assetSrc}`
      );
    }
  }
});

test('netlify.toml uses Pretty URLs + directory-based pages, temporary 302 legacy redirects, and zero loop-prone rules', () => {
  const toml = fs.readFileSync(path.join(ROOT_DIR, 'netlify.toml'), 'utf8');
  assert.match(toml, /\[build\.processing\.html\]\s+pretty_urls\s*=\s*true/);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'public', '_redirects')), false);
  assert.equal(fs.existsSync(path.join(FRONTEND_DIR, '_redirects')), false);

  const rules = parseNetlifyRedirects(toml);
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

  const redirect302 = new Map();
  for (const rule of rules.slice(1, -1)) {
    // Never force HTML redirects, never redirect /index.html, never add trailing-slash redirect loops, never use 301
    assert.notEqual(rule.from, '/index.html', '/index.html redirect causes root / redirect loop on Netlify');
    assert.equal(rule.force, false, `HTML redirect must not use force = true: ${rule.from}`);
    assert.equal(rule.status, 302, `Legacy redirect should be temporary 302 during verification: ${rule.from}`);
    assert.equal(
      rule.from.endsWith('/') && rule.from !== '/',
      false,
      `Trailing-slash redirect rule forbidden with Pretty URLs: ${rule.from}`
    );
    assert.doesNotMatch(rule.to, /\.html$/i, `Redirect target must be clean URL: ${rule.from} -> ${rule.to}`);
    redirect302.set(rule.from, rule);
  }

  for (const [legacyFrom, expectedTo] of Object.entries(EXPECTED_LEGACY_302_REDIRECTS)) {
    const found = redirect302.get(legacyFrom);
    assert.ok(found, `Missing 302 redirect for ${legacyFrom}`);
    assert.equal(found.to, expectedTo);
    assert.equal(redirect302.has(found.to), false, `Chained 302 detected: ${legacyFrom} -> ${found.to}`);
    assert.equal(
      redirect302.has(found.to.replace(/\/$/, '')),
      false,
      `Target collides with redirect source: ${legacyFrom} -> ${found.to}`
    );
  }

  assert.ok(toml.includes('for = "/runtime-config.js"'));
  assert.ok(toml.includes('Cache-Control = "no-store, max-age=0"'));
  assert.ok(toml.includes('X-Frame-Options = "DENY"'));
});

test('Vite preview HTTP server resolves all clean routes, legacy 302 redirects, query params, and 404 without loops', async () => {
  const server = await preview({
    configFile: path.join(ROOT_DIR, 'vite.config.ts'),
    preview: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  const addr = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function followChain(startPath, maxHops = 5) {
    const chain = [];
    let current = startPath;
    for (let i = 0; i <= maxHops; i += 1) {
      const res = await fetch(`${baseUrl}${current}`, { redirect: 'manual' });
      const location = res.headers.get('location') || '';
      chain.push({ url: current, status: res.status, location });
      if (res.status >= 300 && res.status < 400 && location) {
        current = location;
        continue;
      }
      return chain;
    }
    assert.fail(`Redirect chain exceeded ${maxHops} hops starting at ${startPath}: ${JSON.stringify(chain)}`);
  }

  try {
    // 1. Root / serves 200 directly in 0 redirect hops
    const rootChain = await followChain('/');
    assert.equal(rootChain.length, 1);
    assert.equal(rootChain[0].status, 200);

    // 2. Canonical trailing-slash directory routes serve 200 directly
    for (const route of CLEAN_ROUTES) {
      const directChain = await followChain(`${route}/?sample=1`);
      assert.equal(directChain.length, 1, `Expected 0 redirects on ${route}/`);
      assert.equal(directChain[0].status, 200);

      // Extensionless route normalizes in 1 hop preserving query params
      const extlessChain = await followChain(`${route}?app=abc&stage=3`);
      assert.equal(extlessChain.length, 2, `Expected single normalization hop on ${route}`);
      assert.equal(extlessChain[0].status, 301);
      assert.equal(extlessChain[0].location, `${route}/?app=abc&stage=3`);
      assert.equal(extlessChain[1].status, 200);
    }

    // 3. Every legacy .html and old-slug route resolves via a single 302 -> 200 preserving query params
    const legacyCases = [
      ['/index.html', '/'],
      ['/login.html?next=%2Fapplications%2Fnew', '/login/?next=%2Fapplications%2Fnew'],
      ['/application-studio?new=1', '/applications/new/?new=1'],
      ['/application-studio.html?app=app-42&stage=4', '/applications/new/?app=app-42&stage=4'],
      ['/cv-upload', '/my-cvs/'],
      ['/cv-upload.html', '/my-cvs/'],
      ['/interview-prep', '/interviews/'],
      ['/interview-prep.html', '/interviews/'],
      ['/dashboard.html', '/dashboard/'],
    ];
    for (const [legacyPath, expectedLocation] of legacyCases) {
      const chain = await followChain(legacyPath);
      assert.equal(chain.length, 2, `Expected 1 hop on ${legacyPath}, got ${JSON.stringify(chain)}`);
      assert.equal(chain[0].status, 302);
      assert.equal(chain[0].location, expectedLocation);
      assert.equal(chain[1].status, 200);
    }

    // 4. Unknown route serves 404 cleanly without redirect
    const notFoundChain = await followChain('/non-existent-route');
    assert.equal(notFoundChain.length, 1);
    assert.equal(notFoundChain[0].status, 404);
  } finally {
    await new Promise((resolve) => server.httpServer.close(resolve));
  }
});

test('Sidebar highlights active item cleanly across all clean routes including nested /applications/new and trailing slashes', async () => {
  installDomGlobals('<!doctype html><html><body></body></html>');
  const { initWorkspaceShell } = await import('../frontend/js/workspace-shell.js');

  const routeExpectations = [
    { path: '/dashboard', label: 'Home' },
    { path: '/dashboard/', label: 'Home' },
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

test('route-guard redirects to clean /login?next=... (preserving query + hash) and /verify-email without .html', async () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, 'application-studio.html'), 'utf8');
  const { enforceProtectedRoute } = await import('../frontend/js/route-guard.js');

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

test('auth.js prevents ?next= loops on auth pages, blocks stale restore on ?expired=1, and uses clean URLs', async () => {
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
      getUser: async () => ({ data: { user: null }, error: null }),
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

  // 1. Safe ?next=/applications/new?app=app-99&stage=3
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

  // 2. Self-loop ?next=/login is ignored cleanly in favor of /dashboard
  {
    const loginHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'login.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(
      loginHtml,
      'https://yourcareercraft.netlify.app/login?next=%2Flogin'
    );
    await import('../frontend/js/auth.js?t=loginloop' + Date.now());
    document.dispatchEvent(new window.Event('DOMContentLoaded'));

    document.getElementById('email').value = 'ada@example.com';
    document.getElementById('password').value = 'correcthorsebatterystaple';
    document.getElementById('login-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(navCalls, [{ type: 'replace', target: '/dashboard' }]);
  }

  // 3. ?expired=1 never auto-redirects on stale local session
  {
    let cleared = 0;
    const staleSupabase = {
      auth: {
        ...mockSupabase.auth,
        getSession: async () => ({
          data: { session: { access_token: 'stale', user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } } },
          error: null,
        }),
      },
    };
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => staleSupabase,
      isUserEmailVerified: () => true,
      fastResolveVerifiedProfile: async () => ({ id: 'u1', onboarding_status: 'completed' }),
      clearCachedWorkspaceProfile: () => {
        cleared += 1;
      },
      recordAuthTiming: () => {},
    };
    const loginHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'login.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(
      loginHtml,
      'https://yourcareercraft.netlify.app/login?expired=1'
    );
    await import('../frontend/js/auth.js?t=expired' + Date.now());
    document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 35));
    assert.ok(cleared >= 1);
    assert.deepEqual(navCalls, []);
  }

  // 4. Register emailRedirectTo & redirect to /verify-email?sent=1
  {
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => mockSupabase,
      isUserEmailVerified: () => true,
      fastResolveVerifiedProfile: async () => ({ id: 'u1', onboarding_status: 'completed' }),
      clearCachedWorkspaceProfile: () => {},
      recordAuthTiming: () => {},
    };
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

  // 5. Forgot Password redirectTo uses /reset-password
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
