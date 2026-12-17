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

function installDomGlobals(html, url = 'https://yourcareercraft.netlify.app/my-cvs') {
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
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.DOMException = window.DOMException;
  globalThis.FormData = window.FormData;
  globalThis.URL = window.URL;
  globalThis.URLSearchParams = window.URLSearchParams;
  globalThis.sessionStorage = window.sessionStorage;
  globalThis.localStorage = window.localStorage;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator });
  return { dom, window: winProxy, document: window.document, navCalls };
}

function buildMockSupabase(profile) {
  return {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: 'mock-jwt-token',
            user: {
              id: profile.id,
              email: profile.email || 'user@example.com',
              email_confirmed_at: '2026-01-01T00:00:00Z',
            },
          },
        },
        error: null,
      }),
      getUser: async () => ({
        data: {
          user: {
            id: profile.id,
            email: profile.email || 'user@example.com',
            email_confirmed_at: '2026-01-01T00:00:00Z',
          },
        },
        error: null,
      }),
      onAuthStateChange: () => {},
      signOut: async () => {},
    },
  };
}

test('Onboarding redirect helpers classify active vs completed/skipped users accurately', async () => {
  installDomGlobals('<!doctype html><html><body></body></html>');
  const { isOnboardingEligible, resolvePostCvConfirmRedirect } = await import(
    `../frontend/js/cv-upload.js?t=helpers${Date.now()}`
  );

  assert.equal(isOnboardingEligible({ onboarding_status: 'not_started' }), true);
  assert.equal(isOnboardingEligible({ onboarding_status: 'in_progress' }), true);
  assert.equal(isOnboardingEligible({}), true);
  assert.equal(isOnboardingEligible({ onboarding_status: 'completed' }), false);
  assert.equal(isOnboardingEligible({ onboarding_status: 'skipped' }), false);

  assert.equal(resolvePostCvConfirmRedirect({ onboarding_status: 'not_started' }), '/onboarding');
  assert.equal(resolvePostCvConfirmRedirect({ onboarding_status: 'in_progress' }), '/onboarding');
  assert.equal(resolvePostCvConfirmRedirect({ onboarding_status: 'completed' }), null);
  assert.equal(resolvePostCvConfirmRedirect({ onboarding_status: 'skipped' }), null);
});

test('Confirming extracted CV on /my-cvs awaits backend, updates cache, prevents double-submit, and redirects eligible users to /onboarding', async () => {
  const cvHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'cv-upload.html'), 'utf8');
  const { document, window, navCalls } = installDomGlobals(
    cvHtml,
    'https://yourcareercraft.netlify.app/my-cvs?from=onboarding'
  );
  window.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://api.example.com',
  };

  const userProfile = {
    id: '11111111-1111-4111-8111-111111111111',
    full_name: '',
    email: 'chidinma@example.com',
    onboarding_status: 'in_progress',
    onboarding_step: 1,
  };

  globalThis.__CC_TEST_SUPA__ = {
    getSupabaseClient: async () => buildMockSupabase(userProfile),
    isUserEmailVerified: () => true,
    fastResolveVerifiedProfile: async () => userProfile,
    getCachedWorkspaceProfile: () => userProfile,
    setCachedWorkspaceProfile: (_uid, prof) => {
      sessionStorage.setItem('cc_workspace_profile_v1', JSON.stringify({ userId: _uid, cachedAt: Date.now(), profile: prof }));
    },
    clearCachedWorkspaceProfile: () => {},
    recordAuthTiming: () => {},
  };

  let confirmCalls = 0;
  let resolveConfirm = null;
  const confirmGate = new Promise((res) => {
    resolveConfirm = res;
  });

  const sampleCv = {
    id: '22222222-2222-4222-8222-222222222222',
    original_filename: 'chidinma_cv.pdf',
    parsing_status: 'parsed',
    confirmation_status: 'pending_review',
    created_at: '2026-12-01T10:00:00Z',
    extracted_data: {
      readable: true,
      extracted_links: [{ label: 'GitHub', url: 'https://github.com/chidinma', category: 'github' }],
      parsed: {
        personal_details: {
          full_name: 'Chidinma Okafor',
          professional_title: 'Graduate Software Engineer',
          city: 'Lagos',
          country: 'Nigeria',
          portfolio_url: 'https://chidinma.dev',
          professional_links: [{ label: 'GitHub', url: 'https://github.com/chidinma', category: 'github' }],
        },
        professional_summary: 'Computer Science graduate focused on Python and web systems.',
        experience: [],
        education: [],
        skills: [{ skill_name: 'Python', skill_category: 'technical' }],
        projects: [],
        certifications: [],
      },
    },
  };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/auth/me')) {
      return new Response(JSON.stringify({ success: true, data: { profile: userProfile } }), { status: 200 });
    }
    if (u.endsWith('/api/cv')) {
      return new Response(JSON.stringify({ success: true, data: { items: [sampleCv] } }), { status: 200 });
    }
    if (u.endsWith('/api/cv/confirm') && opts.method === 'POST') {
      confirmCalls += 1;
      await confirmGate;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            merged_counts: { experience: 0, education: 0, skills: 1, projects: 0, certifications: 0 },
            confirmation_status: 'confirmed',
            profile: {
              id: userProfile.id,
              full_name: 'Chidinma Okafor',
              email: userProfile.email,
              onboarding_status: 'in_progress',
              onboarding_step: 1,
            },
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  await import(`../frontend/js/cv-upload.js?t=flow1${Date.now()}`);
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  await new Promise((r) => setTimeout(r, 40));

  const reviewForm = document.querySelector('#cv-review-panel form');
  assert.ok(reviewForm, 'Parsed CV review form rendered');
  const submitBtn = reviewForm.querySelector('button[type="submit"]');
  assert.ok(submitBtn);
  // Active onboarding hides redundant Open Career Profile button
  assert.equal(reviewForm.querySelector('a[href="/profile"]'), null);

  // Trigger submit + immediate duplicate submit
  reviewForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  reviewForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(confirmCalls, 1, 'Duplicate submission prevented');
  assert.equal(submitBtn.disabled, true);
  assert.equal(submitBtn.textContent, 'Saving your profile...');
  assert.deepEqual(navCalls, [], 'Must wait for /api/cv/confirm response before redirecting');

  // Resolve backend confirmation response
  resolveConfirm();
  await new Promise((r) => setTimeout(r, 40));

  assert.deepEqual(navCalls, [{ type: 'replace', target: '/onboarding' }]);
  const cached = JSON.parse(sessionStorage.getItem('cc_workspace_profile_v1'));
  assert.equal(cached.profile.full_name, 'Chidinma Okafor');
});

test('Returning completed user stays on /my-cvs after CV confirm and failed API confirmation never redirects', async () => {
  // 1. Returning user with onboarding_status === 'completed'
  {
    const cvHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'cv-upload.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(
      cvHtml,
      'https://yourcareercraft.netlify.app/my-cvs'
    );
    window.__CAREERCRAFT_CONFIG__ = {
      supabaseUrl: 'https://example.supabase.co',
      supabasePublishableKey: 'sb_publishable_test',
      apiBaseUrl: 'https://api.example.com',
    };
    const completedProfile = {
      id: '11111111-1111-4111-8111-111111111111',
      full_name: 'Daniel Adeyemi',
      email: 'daniel@example.com',
      onboarding_status: 'completed',
      onboarding_step: 7,
    };
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => buildMockSupabase(completedProfile),
      isUserEmailVerified: () => true,
      fastResolveVerifiedProfile: async () => completedProfile,
      getCachedWorkspaceProfile: () => completedProfile,
      setCachedWorkspaceProfile: () => {},
      clearCachedWorkspaceProfile: () => {},
      recordAuthTiming: () => {},
    };
    const parsedCv = {
      id: '33333333-3333-4333-8333-333333333333',
      original_filename: 'daniel_cv.pdf',
      parsing_status: 'parsed',
      confirmation_status: 'pending_review',
      created_at: '2026-12-01T10:00:00Z',
      extracted_data: {
        readable: true,
        parsed: { personal_details: { full_name: 'Daniel Adeyemi' }, skills: [] },
      },
    };
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/api/cv')) {
        return new Response(JSON.stringify({ success: true, data: { items: [parsedCv] } }), { status: 200 });
      }
      if (u.endsWith('/api/cv/confirm') && opts.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              merged_counts: { experience: 0, education: 0, skills: 0, projects: 0, certifications: 0 },
              confirmation_status: 'confirmed',
              profile: completedProfile,
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    };

    await import(`../frontend/js/cv-upload.js?t=completed${Date.now()}`);
    document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 40));

    const reviewForm = document.querySelector('#cv-review-panel form');
    assert.ok(reviewForm.querySelector('a[href="/profile"]'), 'Returning user retains Open Career Profile link');
    reviewForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(navCalls, [], 'Completed returning user must NOT redirect to /onboarding');
    assert.match(document.getElementById('cv-alert').textContent, /Merged confirmed records/i);
  }

  // 2. Failed confirmation response does NOT trigger redirection
  {
    const cvHtml = fs.readFileSync(path.join(FRONTEND_DIR, 'cv-upload.html'), 'utf8');
    const { document, window, navCalls } = installDomGlobals(
      cvHtml,
      'https://yourcareercraft.netlify.app/my-cvs'
    );
    window.__CAREERCRAFT_CONFIG__ = {
      supabaseUrl: 'https://example.supabase.co',
      supabasePublishableKey: 'sb_publishable_test',
      apiBaseUrl: 'https://api.example.com',
    };
    const starterProfile = {
      id: '11111111-1111-4111-8111-111111111111',
      full_name: '',
      email: 'aisha@example.com',
      onboarding_status: 'not_started',
      onboarding_step: 1,
    };
    globalThis.__CC_TEST_SUPA__ = {
      getSupabaseClient: async () => buildMockSupabase(starterProfile),
      isUserEmailVerified: () => true,
      fastResolveVerifiedProfile: async () => starterProfile,
      getCachedWorkspaceProfile: () => starterProfile,
      setCachedWorkspaceProfile: () => {},
      clearCachedWorkspaceProfile: () => {},
      recordAuthTiming: () => {},
    };
    const parsedCv = {
      id: '44444444-4444-4444-8444-444444444444',
      original_filename: 'aisha_cv.pdf',
      parsing_status: 'parsed',
      confirmation_status: 'pending_review',
      created_at: '2026-12-01T10:00:00Z',
      extracted_data: {
        readable: true,
        parsed: { personal_details: { full_name: 'Aisha Mohammed' }, skills: [] },
      },
    };
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith('/api/cv')) {
        return new Response(JSON.stringify({ success: true, data: { items: [parsedCv] } }), { status: 200 });
      }
      if (u.endsWith('/api/cv/confirm') && opts.method === 'POST') {
        return new Response(
          JSON.stringify({ success: false, message: 'Database merge failed.' }),
          { status: 400 }
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    };

    await import(`../frontend/js/cv-upload.js?t=fail${Date.now()}`);
    document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 40));

    const reviewForm = document.querySelector('#cv-review-panel form');
    const submitBtn = reviewForm.querySelector('button[type="submit"]');
    reviewForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(navCalls, [], 'Failed confirmation must NEVER trigger redirection');
    assert.equal(submitBtn.disabled, false);
    assert.match(document.getElementById('cv-alert').textContent, /Database merge failed/i);
  }
});

test('buildPersonalisedFilename, extractFilenameFromDisposition, and downloadAuthenticatedBlob produce personalised safe filenames', async () => {
  const { document, window } = installDomGlobals('<!doctype html><html><body></body></html>');
  window.__CAREERCRAFT_CONFIG__ = {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test',
    apiBaseUrl: 'https://api.example.com',
  };

  const {
    buildPersonalisedFilename,
    extractFilenameFromDisposition,
    downloadAuthenticatedBlob,
  } = await import(`../frontend/js/workspace-utils.js?t=dl${Date.now()}`);

  // Standard name, middle name, hyphens, apostrophes, unsafe chars
  assert.equal(buildPersonalisedFilename('Chidinma Okafor', 'cv', 'pdf'), 'Chidinma_Okafor_CV.pdf');
  assert.equal(
    buildPersonalisedFilename('Chidinma Ada Okafor', 'cover_letter', 'docx'),
    'Chidinma_Ada_Okafor_Cover_Letter.docx'
  );
  assert.equal(
    buildPersonalisedFilename("Siobhan O\u2019Connor-Smith", 'screening_response', 'pdf'),
    "Siobhan_O'Connor-Smith_Application_Responses.pdf"
  );
  assert.equal(
    buildPersonalisedFilename('Aisha Mohammed', 'interview_preparation', 'pdf'),
    'Aisha_Mohammed_Interview_Preparation.pdf'
  );
  assert.equal(
    buildPersonalisedFilename('Daniel Adeyemi', 'job_analysis', 'pdf'),
    'Daniel_Adeyemi_Job_Analysis.pdf'
  );
  assert.equal(
    buildPersonalisedFilename('Daniel Adeyemi', 'application_package', 'zip'),
    'Daniel_Adeyemi_Application_Package.zip'
  );

  // Empty, email, or UUID never leak
  assert.equal(buildPersonalisedFilename('', 'cv', 'pdf'), 'CareerCraft_CV.pdf');
  assert.equal(buildPersonalisedFilename('user@example.com', 'cv', 'pdf'), 'CareerCraft_CV.pdf');
  assert.equal(
    buildPersonalisedFilename('11111111-1111-4111-8111-111111111111', 'cover_letter', 'docx'),
    'CareerCraft_Cover_Letter.docx'
  );

  // Disposition extraction (basic + RFC5987 UTF-8)
  assert.equal(
    extractFilenameFromDisposition('attachment; filename="Chidinma_Okafor_CV.pdf"'),
    'Chidinma_Okafor_CV.pdf'
  );
  assert.equal(
    extractFilenameFromDisposition("attachment; filename=\"Jose_CV.pdf\"; filename*=UTF-8''Jos%C3%A9_CV.pdf"),
    'José_CV.pdf'
  );

  // downloadAuthenticatedBlob honors backend Content-Disposition & falls back safely to personalised filename
  const downloads = [];
  const origCreateElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (tag.toLowerCase() === 'a') {
      el.click = () => downloads.push(el.download);
    }
    return el;
  };
  URL.createObjectURL = () => 'blob:mock';
  URL.revokeObjectURL = () => {};

  const session = { access_token: 'tok' };
  globalThis.fetch = async () =>
    new Response(new Uint8Array([37, 80, 68, 70]), {
      status: 200,
      headers: { 'Content-Disposition': 'attachment; filename="Chidinma_Okafor_Cover_Letter.pdf"' },
    });
  const gotFromHeader = await downloadAuthenticatedBlob(
    session,
    '/api/documents/1/export?format=pdf',
    buildPersonalisedFilename('Chidinma Okafor', 'cover_letter', 'pdf')
  );
  assert.equal(gotFromHeader, 'Chidinma_Okafor_Cover_Letter.pdf');

  globalThis.fetch = async () =>
    new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 });
  const gotFromFallback = await downloadAuthenticatedBlob(
    session,
    '/api/documents/1/export?format=docx',
    buildPersonalisedFilename('Daniel Adeyemi', 'cv', 'docx')
  );
  assert.equal(gotFromFallback, 'Daniel_Adeyemi_CV.docx');
  assert.deepEqual(downloads, ['Chidinma_Okafor_Cover_Letter.pdf', 'Daniel_Adeyemi_CV.docx']);
});
