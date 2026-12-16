import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire('/tmp/pw-runner/package.json');
const { chromium } = require('playwright-core');

const EXECUTABLE_PATH = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
const PHASE = process.env.AUDIT_PHASE || 'before';
const OUT_DIR = process.env.AUDIT_OUT_DIR || `/tmp/pw-audit-${PHASE}`;
const PORT = Number(process.env.AUDIT_PORT || 4173);
const BASE_URL = `http://127.0.0.1:${PORT}`;

fs.mkdirSync(OUT_DIR, { recursive: true });

const MOCK_USER = {
  id: 'u-ada-1',
  email: 'ada@example.com',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  user_metadata: { full_name: 'Ada Lovelace' },
};

const MOCK_PROFILE = {
  id: 'u-ada-1',
  full_name: 'Ada Lovelace',
  email: 'ada@example.com',
  professional_title: 'Senior Backend & AI Platform Engineer',
  target_role: 'Principal Platform Engineer',
  phone: '+44 20 7946 0958',
  city: 'London',
  country: 'United Kingdom',
  portfolio_url: 'https://adalovelace.dev',
  professional_links: [
    { label: 'GitHub', url: 'https://github.com/ada-lovelace', category: 'github', confirmed: true },
    { label: 'LinkedIn', url: 'https://www.linkedin.com/in/ada-lovelace', category: 'linkedin', confirmed: true },
  ],
  languages: [{ language: 'English', proficiency: 'Native' }],
  professional_summary:
    'Backend engineer designing high-throughput Python/Flask APIs, PostgreSQL schemas, and low-latency AI workflows with verifiable quality checks.',
  career_objective: 'Lead backend architecture for developer productivity tools.',
  onboarding_status: 'completed',
  onboarding_step: 7,
};

const MOCK_BUNDLE = {
  profile: MOCK_PROFILE,
  completion: { percentage: 92 },
  experience: [
    {
      id: 'exp-1',
      job_title: 'Senior Backend Engineer',
      employer: 'Analytical Engines Ltd',
      start_date: '2022-03-01',
      end_date: '',
      is_current: true,
      responsibilities: ['Designed Flask & PostgreSQL microservices handling 12M daily requests'],
      achievements: ['Cut P95 API latency by 44% across core endpoints'],
      links: [{ label: 'Platform Architecture Notes', url: 'https://adalovelace.dev/arch', category: 'article', confirmed: true }],
    },
  ],
  education: [
    {
      id: 'edu-1',
      institution: 'University of London',
      qualification: 'MSc Computer Science',
      field_of_study: 'Distributed Systems',
      start_date: '2018-09-01',
      end_date: '2020-06-01',
      links: [],
    },
  ],
  skills: [
    { id: 'sk-1', skill_name: 'Python', skill_category: 'technical', proficiency: 'Expert' },
    { id: 'sk-2', skill_name: 'PostgreSQL', skill_category: 'technical', proficiency: 'Advanced' },
    { id: 'sk-3', skill_name: 'Flask', skill_category: 'technical', proficiency: 'Expert' },
  ],
  projects: [
    {
      id: 'pr-1',
      project_title: 'OpenTelemetry Flask Pipeline',
      description: 'Structured tracing middleware for distributed Python web APIs.',
      personal_contribution: 'Sole author and maintainer',
      tools: ['Python', 'Flask', 'OpenTelemetry'],
      project_url: 'https://github.com/ada-lovelace/otel-flask',
      links: [{ label: 'GitHub Repo', url: 'https://github.com/ada-lovelace/otel-flask', category: 'github', confirmed: true }],
    },
  ],
  certifications: [
    {
      id: 'cert-1',
      certification_name: 'AWS Solutions Architect',
      issuing_organisation: 'Amazon Web Services',
      issue_date: '2024-02-15',
      credential_url: 'https://aws.amazon.com/verification/123',
      links: [{ label: 'Verify Credential', url: 'https://aws.amazon.com/verification/123', category: 'certification', confirmed: true }],
    },
  ],
};

const MOCK_JOB = {
  id: 'job-1',
  job_title: 'Staff Backend Software Engineer',
  company_name: 'Northstar Systems',
  job_url: 'https://northstar.example/careers/staff-backend',
  application_deadline: '2026-12-30',
  original_job_description:
    'We are seeking a Staff Backend Engineer with deep Python, Flask, PostgreSQL, and distributed systems expertise to scale our developer platform.',
  screening_questions: ['Describe a time you reduced API latency under load.'],
  created_at: '2026-12-10T10:00:00Z',
  latest_analysis: {
    id: 'ana-1',
    structured_analysis: {
      job_title: 'Staff Backend Software Engineer',
      company_name: 'Northstar Systems',
      mandatory_requirements: ['5+ years Python & Flask', 'PostgreSQL optimization'],
      required_skills: ['Python', 'Flask', 'PostgreSQL', 'Distributed Systems'],
      preferred_requirements: ['OpenTelemetry observability'],
      responsibilities: ['Architect core REST APIs', 'Mentor backend engineers'],
      requested_documents: ['CV', 'Cover Letter'],
      screening_questions: ['Describe a time you reduced API latency under load.'],
    },
    compatibility_results: {
      alignment_score: 91,
      score_explanation: 'Strong overlap across Python, Flask, PostgreSQL, and telemetry.',
      matching_skills: ['Python', 'Flask', 'PostgreSQL', 'OpenTelemetry'],
      missing_requirements: ['Go'],
      relevant_experience: ['Senior Backend Engineer — Analytical Engines Ltd'],
      recommended_emphasis: ['Highlight 44% P95 latency reduction'],
    },
  },
};

const MOCK_DOC = {
  id: 'doc-1',
  document_type: 'cv',
  document_title: 'CV — Staff Backend Software Engineer (Northstar Systems)',
  template: 'modern_minimalist',
  document_status: 'reviewed',
  current_version: 2,
  updated_at: '2026-12-14T15:30:00Z',
  validation_info: { verification_status: 'verified', grounding_report: { verification_status: 'verified' } },
  structured_content: {
    header: {
      full_name: 'Ada Lovelace',
      headline: 'Senior Backend & AI Platform Engineer',
      email: 'ada@example.com',
      phone: '+44 20 7946 0958',
      location: 'London, UK',
      links: [
        { label: 'GitHub', url: 'https://github.com/ada-lovelace', category: 'github', confirmed: true },
        { label: 'LinkedIn', url: 'https://www.linkedin.com/in/ada-lovelace', category: 'linkedin', confirmed: true },
      ],
    },
    summary:
      'Backend engineer with 6+ years designing Python/Flask APIs, PostgreSQL schemas, and reliable telemetry pipelines.',
    sections: [
      {
        heading: 'Experience',
        entries: [
          {
            record_id: 'exp-1',
            title: 'Senior Backend Engineer — Analytical Engines Ltd',
            meta: 'Mar 2022 – Present',
            bullets: [
              'Designed Flask & PostgreSQL microservices serving 12M daily requests at 99.98% uptime.',
              'Cut P95 endpoint latency by 44% through query indexing and connection pooling.',
            ],
            links: [{ label: 'Architecture Notes', url: 'https://adalovelace.dev/arch', category: 'article', confirmed: true }],
          },
        ],
      },
      {
        heading: 'Selected Projects',
        entries: [
          {
            record_id: 'pr-1',
            title: 'OpenTelemetry Flask Pipeline',
            meta: 'Open Source',
            bullets: ['Instrumented Flask request lifecycles with structured spans.'],
            links: [{ label: 'GitHub Repo', url: 'https://github.com/ada-lovelace/otel-flask', category: 'github', confirmed: true }],
          },
        ],
      },
    ],
    paragraphs: [],
    closing: '',
  },
};

const MOCK_APPS = [
  {
    id: 'app-1',
    company_name: 'Northstar Systems',
    job_title: 'Staff Backend Software Engineer',
    status: 'Preparing',
    workflow_stage: 5,
    completed_stages: [1, 2, 3, 4],
    job_opportunity_id: 'job-1',
    job_url: 'https://northstar.example/careers/staff-backend',
    application_deadline: '2026-12-30',
    updated_at: '2026-12-15T14:20:00Z',
    linked_documents: [{ id: 'doc-1', document_title: MOCK_DOC.document_title }],
    notes: 'Ready to approve final CV & Cover Letter.',
  },
  {
    id: 'app-2',
    company_name: 'Meridian Cloud',
    job_title: 'Senior API Engineer',
    status: 'Applied',
    workflow_stage: 6,
    completed_stages: [1, 2, 3, 4, 5, 6],
    application_date: '2026-12-10',
    updated_at: '2026-12-10T09:00:00Z',
    linked_documents: [],
    notes: 'Submitted via company portal.',
  },
];

const MOCK_CVS = [
  {
    id: 'cv-1',
    original_filename: 'Ada_Lovelace_Backend_CV_2026.pdf',
    parsing_status: 'parsed',
    confirmation_status: 'pending_review',
    created_at: '2026-12-14T11:00:00Z',
    extracted_data: {
      readable: true,
      extracted_links: [
        { label: 'GitHub', url: 'https://github.com/ada-lovelace' },
        { label: 'Portfolio', url: 'https://adalovelace.dev' },
      ],
      parsed: {
        personal_details: {
          full_name: 'Ada Lovelace',
          professional_title: 'Senior Backend Engineer',
          city: 'London',
          country: 'United Kingdom',
          phone: '+44 20 7946 0958',
          portfolio_url: 'https://adalovelace.dev',
          professional_links: [{ label: 'GitHub', url: 'https://github.com/ada-lovelace', category: 'github', confirmed: true }],
        },
        professional_summary: 'Backend engineer specializing in resilient Python APIs.',
        experience: MOCK_BUNDLE.experience,
        education: MOCK_BUNDLE.education,
        skills: MOCK_BUNDLE.skills,
        projects: MOCK_BUNDLE.projects,
        certifications: MOCK_BUNDLE.certifications,
        unassociated_links: [
          { label: 'Conference Talk Slides', url: 'https://slides.example/ada-talk', category: 'other', context: 'Found on page 2 footer' },
        ],
      },
    },
  },
];

const MOCK_INTERVIEW = {
  id: 'int-1',
  job_title: 'Staff Backend Software Engineer',
  company_name: 'Northstar Systems',
  updated_at: '2026-12-15T12:00:00Z',
  questions: [
    {
      id: 'q1',
      category: 'behavioral',
      question: 'Tell me about a time you significantly improved API tail latency in production.',
      suggested_structure: 'Situation -> Bottleneck Diagnosis -> Indexing & Pooling -> 44% P95 Gain',
      star_guidance: 'Reference your Analytical Engines Ltd latency reduction work.',
      grounded_profile_reference: 'Cut P95 API latency by 44% across core endpoints.',
    },
  ],
  practice_answers: {
    q1: 'At Analytical Engines Ltd, our checkout service P95 reached 680ms during peak batch syncs...',
  },
};

async function startPreviewServer() {
  const proc = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'], {
    cwd: '/app/applet',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('vite preview startup timeout')), 15000);
    const onData = (chunk) => {
      const s = chunk.toString();
      if (s.includes(String(PORT)) || s.includes('Local')) {
        clearTimeout(timeout);
        resolve();
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`vite preview exited early with code ${code}`));
    });
  });
  return proc;
}

async function attachMocks(page) {
  await page.route('**/runtime-config.js', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'window.__CAREERCRAFT_CONFIG__ = Object.freeze({ supabaseUrl: "https://mockproj.supabase.co", supabasePublishableKey: "sb_publishable_mock", apiBaseUrl: "https://mockapi.local" });',
    });
  });

  await page.route('https://mockproj.supabase.co/**', (route) => {
    const url = route.request().url();
    if (url.includes('/auth/v1/user')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_USER) });
    }
    if (url.includes('/rest/v1/profiles')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_PROFILE) });
    }
    if (url.includes('/rest/v1/applications')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_APPS) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('https://mockapi.local/**', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (data, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });

    if (p === '/api/auth/me') return json({ profile: MOCK_PROFILE });
    if (p === '/api/dashboard') {
      return json({
        incomplete_application: { ...MOCK_APPS[0], stage_label: 'Review & Approval' },
        recent_applications: MOCK_APPS,
      });
    }
    if (p === '/api/profile') return json(MOCK_BUNDLE);
    if (p === '/api/cv') return json({ items: MOCK_CVS });
    if (p === '/api/jobs') return json({ items: [MOCK_JOB] });
    if (p === '/api/documents') return json({ items: [MOCK_DOC] });
    if (p.endsWith('/versions')) {
      return json({
        items: [
          { version_number: 2, template_snapshot: 'modern_minimalist', created_at: '2026-12-14T15:30:00Z' },
          { version_number: 1, template_snapshot: 'classic_professional', created_at: '2026-12-14T14:00:00Z' },
        ],
      });
    }
    if (p === '/api/applications') return json({ items: MOCK_APPS });
    if (p === '/api/applications/app-1/workspace') {
      return json({
        application: MOCK_APPS[0],
        profile: MOCK_BUNDLE,
        job: MOCK_JOB,
        analysis: MOCK_JOB.latest_analysis,
        documents: [MOCK_DOC],
      });
    }
    if (p === '/api/applications/app-1') return json({ item: MOCK_APPS[0] });
    if (p === '/api/interviews') return json({ items: [MOCK_INTERVIEW] });
    if (p === '/api/usage') {
      return json({
        daily_limit: 25,
        used_today: 4,
        reset_schedule: 'Resets daily at 00:00 UTC',
        recent_records: [{ operation_type: 'document_generation', created_at: '2026-12-14T15:00:00Z', request_status: 'completed' }],
      });
    }
    if (p === '/api/notifications') {
      return json({
        items: [{ id: 'n1', message: 'Your Staff Backend CV draft passed factual grounding checks.', is_read: false, created_at: '2026-12-14T15:31:00Z' }],
      });
    }
    return json({});
  });

  await page.addInitScript((user) => {
    try {
      const tokenPayload = {
        access_token: 'mock-jwt-token',
        refresh_token: 'mock-refresh-token',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
        user,
      };
      localStorage.setItem('sb-mockproj-auth-token', JSON.stringify(tokenPayload));
      sessionStorage.setItem(
        'cc_workspace_profile_v1',
        JSON.stringify({
          userId: user.id,
          cachedAt: Date.now(),
          profile: { id: user.id, full_name: 'Ada Lovelace', email: user.email, onboarding_status: 'completed', onboarding_step: 7 },
        })
      );
    } catch {}
  }, MOCK_USER);
}

const ALL_VIEWPORTS =
  process.env.AUDIT_FULL === '1'
    ? [
        { name: '320x568', width: 320, height: 568, isMobile: true, hasTouch: true },
        { name: '360x800', width: 360, height: 800, isMobile: true, hasTouch: true },
        { name: '375x667', width: 375, height: 667, isMobile: true, hasTouch: true },
        { name: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
        { name: '414x896', width: 414, height: 896, isMobile: true, hasTouch: true },
        { name: '430x932', width: 430, height: 932, isMobile: true, hasTouch: true },
        { name: '600x960', width: 600, height: 960, isMobile: true, hasTouch: true },
        { name: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true },
        { name: '820x1180', width: 820, height: 1180, isMobile: false, hasTouch: true },
        { name: '1024x768', width: 1024, height: 768, isMobile: false, hasTouch: false },
        { name: '1280x800', width: 1280, height: 800, isMobile: false, hasTouch: false },
        { name: '1440x900', width: 1440, height: 900, isMobile: false, hasTouch: false },
        { name: '1920x1080', width: 1920, height: 1080, isMobile: false, hasTouch: false },
        { name: '667x375-land', width: 667, height: 375, isMobile: true, hasTouch: true },
        { name: '844x390-land', width: 844, height: 390, isMobile: true, hasTouch: true },
        { name: '980x1742-desktopsite', width: 980, height: 1742, isMobile: false, hasTouch: true },
      ]
    : [
        { name: '320x568', width: 320, height: 568, isMobile: true, hasTouch: true },
        { name: '375x667', width: 375, height: 667, isMobile: true, hasTouch: true },
        { name: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true },
        { name: '980x1742-desktopsite', width: 980, height: 1742, isMobile: false, hasTouch: true },
        { name: '1440x900', width: 1440, height: 900, isMobile: false, hasTouch: false },
      ];

const ROUTES =
  process.env.AUDIT_FULL === '1'
    ? [
        { name: 'home', path: '/' },
        { name: 'features', path: '/features/' },
        { name: 'how-it-works', path: '/how-it-works/' },
        { name: 'about', path: '/about/' },
        { name: 'free-access', path: '/free-access/' },
        { name: 'login', path: '/login/' },
        { name: 'register', path: '/register/' },
        { name: 'dashboard', path: '/dashboard/', waitSel: '.home-primary-card' },
        { name: 'applications', path: '/applications/', waitSel: '#tracker-list .record-item' },
        { name: 'studio-s5', path: '/applications/new/?app=app-1&stage=5', waitSel: '.doc-preview-sheet' },
        { name: 'studio-s2', path: '/applications/new/?app=app-1&stage=2', waitSel: '#studio-stage-host form' },
        { name: 'profile', path: '/profile/', waitSel: '#profile-panel form' },
        { name: 'my-cvs', path: '/my-cvs/', waitSel: '#cv-review-panel form' },
        { name: 'documents', path: '/documents/', waitSel: '.doc-preview-sheet' },
        { name: 'interviews', path: '/interviews/', waitSel: '#interview-session-detail form' },
        { name: 'settings', path: '/settings/', waitSel: '#usage-count-badge' },
        { name: 'job-analyzer', path: '/job-analyzer/', waitSel: '#job-detail-panel' },
        { name: 'onboarding', path: '/onboarding/', waitSel: '#onboarding-step-container form' },
      ]
    : [
        { name: 'home', path: '/' },
        { name: 'login', path: '/login/' },
        { name: 'dashboard', path: '/dashboard/', waitSel: '.home-primary-card' },
        { name: 'studio-s5', path: '/applications/new/?app=app-1&stage=5', waitSel: '.doc-preview-sheet' },
        { name: 'my-cvs', path: '/my-cvs/', waitSel: '#cv-review-panel form' },
        { name: 'documents', path: '/documents/', waitSel: '.doc-preview-sheet' },
      ];

const server = await startPreviewServer();
const browser = await chromium.launch({
  executablePath: EXECUTABLE_PATH,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const findings = [];
const SCREENSHOT_ROUTES = new Set(['home', 'dashboard', 'studio-s5', 'my-cvs', 'documents']);
const SCREENSHOT_VPS = new Set(['320x568', '375x667', '768x1024', '980x1742-desktopsite', '1440x900']);

try {
  for (const vp of ALL_VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
    });
    const page = await context.newPage();
    await attachMocks(page);

    for (const r of ROUTES) {
      const consoleErrors = [];
      const pageErrors = [];
      const onConsole = (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      };
      const onPageErr = (err) => pageErrors.push(err.message);
      page.on('console', onConsole);
      page.on('pageerror', onPageErr);

      await page.goto(`${BASE_URL}${r.path}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
      if (r.waitSel) {
        await page.waitForSelector(r.waitSel, { timeout: 6000 }).catch(() => {});
      }
      await page.waitForTimeout(180);

      const metrics = await page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const overflowX = document.documentElement.scrollWidth - vw;

        const offenders = [];
        const smallTargets = [];
        const interactiveSel = 'a, button, input, select, textarea, summary, [role="button"], [role="tab"]';
        const isSmallVp = vw <= 768 || window.matchMedia('(pointer: coarse)').matches;

        document.querySelectorAll('body *').forEach((el) => {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) return;

          if (rect.right > vw + 2) {
            offenders.push({
              tag: el.tagName,
              cls: (el.className || '').toString().slice(0, 60),
              right: Math.round(rect.right),
              vw,
            });
          }

          if (isSmallVp && el.matches(interactiveSel) && !el.closest('.doc-preview-sheet')) {
            if (rect.height > 0 && rect.height < 42 && !el.matches('input[type="checkbox"], input[type="radio"]')) {
              smallTargets.push({
                tag: el.tagName,
                text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 28),
                h: Math.round(rect.height),
                w: Math.round(rect.width),
              });
            }
          }
        });

        const topHeader = document.querySelector('.workspace-topbar, .site-header');
        const bottomNav = document.querySelector('.mobile-bottom-nav');
        const headerH = topHeader && getComputedStyle(topHeader).position === 'sticky' ? Math.round(topHeader.getBoundingClientRect().height) : 0;
        const bottomNavH = bottomNav && getComputedStyle(bottomNav).display !== 'none' ? Math.round(bottomNav.getBoundingClientRect().height) : 0;
        const chromeRatio = vh > 0 ? Math.round(((headerH + bottomNavH) / vh) * 100) : 0;

        return {
          vw,
          vh,
          overflowX,
          offendersCount: offenders.length,
          offenders: offenders.slice(0, 5),
          smallTargetsCount: smallTargets.length,
          smallTargets: smallTargets.slice(0, 8),
          headerH,
          bottomNavH,
          chromeRatio,
          hasBottomNav: Boolean(bottomNav && getComputedStyle(bottomNav).display !== 'none'),
          hasFinalCta: Boolean(document.querySelector('.cta-band, [data-final-cta]')),
        };
      });

      findings.push({
        vp: vp.name,
        route: r.name,
        ...metrics,
        consoleErrors,
        pageErrors,
      });

      if (SCREENSHOT_ROUTES.has(r.name) && SCREENSHOT_VPS.has(vp.name)) {
        await page.screenshot({
          path: path.join(OUT_DIR, `${r.name}__${vp.name}.png`),
          fullPage: false,
        });
      }

      page.off('console', onConsole);
      page.off('pageerror', onPageErr);
    }

    await context.close();
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

const summaryPath = path.join(OUT_DIR, 'audit-report.json');
fs.writeFileSync(summaryPath, JSON.stringify(findings, null, 2));

let issues = 0;
for (const f of findings) {
  if (f.overflowX > 0 || f.offendersCount > 0 || f.smallTargetsCount > 0 || f.consoleErrors.length > 0 || f.pageErrors.length > 0) {
    issues += 1;
    console.log(
      `[${f.vp}][${f.route}] overflowX=${f.overflowX} offenders=${f.offendersCount} smallTargets=${f.smallTargetsCount} chrome=${f.chromeRatio}%`,
      f.offenders.length ? f.offenders : '',
      f.smallTargets.length ? f.smallTargets.map((s) => `${s.text}(${s.h}px)`).join(', ') : '',
      f.consoleErrors.length ? `consoleErr=${f.consoleErrors.length}` : '',
      f.pageErrors.length ? `pageErr=${f.pageErrors.length}` : ''
    );
  }
}
console.log(`Total checks: ${findings.length}, checks with findings: ${issues}. Report: ${summaryPath}`);
