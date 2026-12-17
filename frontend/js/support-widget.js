/**
 * CareerCraft AI — Cross-Page Floating Support Widget
 * Available across public, auth, and authenticated workspace pages.
 * Connects to real /api/contact backend routes and existing self-service pages without fake live-agent claims.
 */

import { apiRequest } from './api.js';

const SUPPORT_HEADSET_SVG = `
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
    <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
  </svg>
`;

const CHEVRON_RIGHT_SVG = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
`;

const FAQ_ITEMS = [
  {
    q: 'How do I create a tailored CV and cover letter?',
    a: 'Sign in, complete your career profile or upload an existing CV, then start a connected workflow from Applications to analyse a job description and generate tailored documents.',
  },
  {
    q: 'What CV file types and size limits are supported?',
    a: 'You can upload PDF and DOCX files up to 10 MB under My CVs. Extracted details and hyperlinks are always shown for your confirmation before updating your profile.',
  },
  {
    q: 'Can I edit and export documents cleanly?',
    a: 'Yes. Review live previews inside Application Studio or Documents, switch templates, make edits, and export clean PDF or DOCX files.',
  },
  {
    q: 'Is CareerCraft AI free to use?',
    a: 'Yes. The initial release provides free access to the full toolkit with fair daily AI usage safeguards that reset at 00:00 UTC.',
  },
];

const SUPPORT_MODES = {
  contact_support: {
    category: 'technical_support',
    title: 'Contact Support',
    description: 'Send a direct support request to our team.',
    subjectPlaceholder: 'e.g. Help with account or document export',
  },
  report_issue: {
    category: 'bug_reports',
    title: 'Report an Issue',
    description: 'Describe what went wrong and which page you were using.',
    subjectPlaceholder: 'e.g. Unexpected behaviour on Applications page',
  },
  share_feedback: {
    category: 'feature_suggestions',
    title: 'Share Feedback',
    description: 'Suggest an improvement or share feedback about CareerCraft AI.',
    subjectPlaceholder: 'e.g. Feedback on interview preparation workflow',
  },
};

function isValidEmailAddress(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export function initSupportWidget({ user = null, profile = null, doc = typeof document !== 'undefined' ? document : null } = {}) {
  if (!doc || !doc.body) return null;

  let root = doc.getElementById('cc-support-root');
  if (root && root.dataset.initialized === 'true') {
    applyPrefillValues(root, user, profile);
    syncBottomNavOffset(root, doc);
    return root;
  }

  if (!root) {
    root = doc.createElement('div');
    root.id = 'cc-support-root';
    root.className = 'cc-support-root';
    doc.body.appendChild(root);
  }
  root.dataset.initialized = 'true';

  root.innerHTML = `
    <div id="cc-support-panel" class="cc-support-panel" role="dialog" aria-modal="false" aria-labelledby="cc-support-heading" hidden>
      <div class="cc-support-header">
        <div>
          <h2 id="cc-support-heading" class="cc-support-heading">CareerCraft Support</h2>
          <p class="cc-support-welcome">Hi there! How can we help you today?</p>
        </div>
        <button id="cc-support-close" type="button" class="cc-support-close" aria-label="Close support panel">×</button>
      </div>

      <div id="cc-support-menu-view" class="cc-support-body">
        <div class="cc-support-options" role="list">
          <button type="button" class="cc-support-option-btn" data-support-action="faq" role="listitem">
            <span class="cc-support-option-text">
              <strong>Frequently Asked Questions</strong>
              <small>Quick answers on CVs, tailoring, and exports</small>
            </span>
            ${CHEVRON_RIGHT_SVG}
          </button>
          <button type="button" class="cc-support-option-btn" data-support-action="contact_support" role="listitem">
            <span class="cc-support-option-text">
              <strong>Contact Support</strong>
              <small>Ask a technical or account question</small>
            </span>
            ${CHEVRON_RIGHT_SVG}
          </button>
          <button type="button" class="cc-support-option-btn" data-support-action="report_issue" role="listitem">
            <span class="cc-support-option-text">
              <strong>Report an Issue</strong>
              <small>Flag a bug or unexpected page behaviour</small>
            </span>
            ${CHEVRON_RIGHT_SVG}
          </button>
          <button type="button" class="cc-support-option-btn" data-support-action="share_feedback" role="listitem">
            <span class="cc-support-option-text">
              <strong>Share Feedback</strong>
              <small>Suggest improvements or new capabilities</small>
            </span>
            ${CHEVRON_RIGHT_SVG}
          </button>
        </div>
      </div>

      <div id="cc-support-faq-view" class="cc-support-body" hidden>
        <button id="cc-support-faq-back" type="button" class="cc-support-back-btn">← Back to Support Options</button>
        <div id="cc-support-faq-list" class="cc-support-faq-list"></div>
        <div class="cc-support-links-row">
          <a href="/how-it-works">How It Works</a>
          <a href="/about">About</a>
          <a href="/contact">Full Contact Page</a>
        </div>
      </div>

      <div id="cc-support-form-view" class="cc-support-body" hidden>
        <button id="cc-support-form-back" type="button" class="cc-support-back-btn">← Back to Support Options</button>
        <div class="cc-support-subhead">
          <h3 id="cc-support-form-title" class="cc-support-subtitle">Contact Support</h3>
          <p id="cc-support-form-desc" class="cc-support-subdesc"></p>
        </div>
        <div id="cc-support-alert" class="alert" role="status" aria-live="polite" hidden></div>
        <form id="cc-support-form" class="form-stack" novalidate>
          <div class="form-group">
            <label for="cc-support-name" class="form-label">Full Name</label>
            <input id="cc-support-name" name="full_name" type="text" class="form-input" required maxlength="100" placeholder="Your full name" />
            <p id="cc-support-name-error" class="form-error" hidden></p>
          </div>
          <div class="form-group">
            <label for="cc-support-email" class="form-label">Email Address</label>
            <input id="cc-support-email" name="email" type="email" class="form-input" required maxlength="254" placeholder="you@example.com" />
            <p id="cc-support-email-error" class="form-error" hidden></p>
          </div>
          <div class="form-group">
            <label for="cc-support-subject" class="form-label">Subject</label>
            <input id="cc-support-subject" name="subject" type="text" class="form-input" required maxlength="140" />
            <p id="cc-support-subject-error" class="form-error" hidden></p>
          </div>
          <div class="form-group">
            <label for="cc-support-message" class="form-label">Message</label>
            <textarea id="cc-support-message" name="message" class="form-input cc-support-textarea" required maxlength="3000" placeholder="Describe your question, issue, or feedback (at least 15 characters)..."></textarea>
            <p id="cc-support-message-error" class="form-error" hidden></p>
          </div>
          <div class="contact-hp-field" aria-hidden="true">
            <label for="cc-support-website-url">Website</label>
            <input id="cc-support-website-url" name="website_url" type="text" tabindex="-1" autocomplete="off" />
          </div>
          <button id="cc-support-submit" type="submit" class="btn btn-primary btn-full">Send Message</button>
        </form>
        <div class="cc-support-links-row">
          <a id="cc-support-full-contact-link" href="/contact?category=technical_support">Open full Contact page</a>
        </div>
      </div>
    </div>

    <button
      id="cc-support-trigger"
      type="button"
      class="cc-support-trigger"
      aria-label="Open CareerCraft Support"
      aria-expanded="false"
      aria-controls="cc-support-panel"
    >
      ${SUPPORT_HEADSET_SVG}
    </button>
  `;

  // Populate FAQ items cleanly using textContent
  const faqListEl = root.querySelector('#cc-support-faq-list');
  if (faqListEl) {
    FAQ_ITEMS.forEach((item) => {
      const details = doc.createElement('details');
      details.className = 'cc-support-faq-item';
      const summary = doc.createElement('summary');
      summary.textContent = item.q;
      const answer = doc.createElement('p');
      answer.textContent = item.a;
      details.appendChild(summary);
      details.appendChild(answer);
      faqListEl.appendChild(details);
    });
  }

  const triggerBtn = root.querySelector('#cc-support-trigger');
  const panelEl = root.querySelector('#cc-support-panel');
  const closeBtn = root.querySelector('#cc-support-close');
  const menuView = root.querySelector('#cc-support-menu-view');
  const faqView = root.querySelector('#cc-support-faq-view');
  const formView = root.querySelector('#cc-support-form-view');
  const faqBackBtn = root.querySelector('#cc-support-faq-back');
  const formBackBtn = root.querySelector('#cc-support-form-back');
  const formTitleEl = root.querySelector('#cc-support-form-title');
  const formDescEl = root.querySelector('#cc-support-form-desc');
  const fullContactLink = root.querySelector('#cc-support-full-contact-link');
  const alertEl = root.querySelector('#cc-support-alert');
  const formEl = root.querySelector('#cc-support-form');
  const submitBtn = root.querySelector('#cc-support-submit');
  const hpInput = root.querySelector('#cc-support-website-url');

  const formFields = {
    full_name: {
      input: root.querySelector('#cc-support-name'),
      error: root.querySelector('#cc-support-name-error'),
    },
    email: {
      input: root.querySelector('#cc-support-email'),
      error: root.querySelector('#cc-support-email-error'),
    },
    subject: {
      input: root.querySelector('#cc-support-subject'),
      error: root.querySelector('#cc-support-subject-error'),
    },
    message: {
      input: root.querySelector('#cc-support-message'),
      error: root.querySelector('#cc-support-message-error'),
    },
  };

  let activeCategory = 'technical_support';
  let formRenderedAt = Date.now();
  const defaultSubmitText = submitBtn ? submitBtn.textContent.trim() : 'Send Message';

  function showAlertBanner(msg, variant = 'info') {
    if (!alertEl) return;
    alertEl.className = `alert alert-${variant}`;
    alertEl.textContent = msg;
    alertEl.hidden = false;
  }

  function clearAlertBanner() {
    if (!alertEl) return;
    alertEl.hidden = true;
    alertEl.textContent = '';
  }

  function setInputError(input, errEl, msg) {
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    if (errEl) {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    }
  }

  function showView(viewName, modeKey = null) {
    if (menuView) menuView.hidden = viewName !== 'menu';
    if (faqView) faqView.hidden = viewName !== 'faq';
    if (formView) formView.hidden = viewName !== 'form';

    if (viewName === 'form' && modeKey && SUPPORT_MODES[modeKey]) {
      const cfg = SUPPORT_MODES[modeKey];
      activeCategory = cfg.category;
      formRenderedAt = Date.now();
      clearAlertBanner();
      Object.values(formFields).forEach(({ input, error }) => setInputError(input, error, ''));
      if (formTitleEl) formTitleEl.textContent = cfg.title;
      if (formDescEl) formDescEl.textContent = cfg.description;
      if (formFields.subject.input) {
        formFields.subject.input.placeholder = cfg.subjectPlaceholder;
      }
      if (fullContactLink) {
        fullContactLink.setAttribute('href', `/contact?category=${encodeURIComponent(cfg.category)}`);
      }
    }
  }

  function setPanelOpen(open, { returnFocus = false } = {}) {
    if (!panelEl || !triggerBtn) return;
    panelEl.hidden = !open;
    triggerBtn.setAttribute('aria-expanded', String(open));
    root.classList.toggle('is-open', open);
    if (open) {
      syncBottomNavOffset(root, doc);
      if (closeBtn && typeof closeBtn.focus === 'function') {
        closeBtn.focus();
      }
    } else if (returnFocus && typeof triggerBtn.focus === 'function') {
      triggerBtn.focus();
    }
  }

  applyPrefillValues(root, user, profile);
  syncBottomNavOffset(root, doc);

  if (triggerBtn) {
    triggerBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = panelEl ? panelEl.hidden : true;
      if (willOpen) {
        showView('menu');
      }
      setPanelOpen(willOpen);
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => setPanelOpen(false, { returnFocus: true }));
  }

  root.querySelectorAll('[data-support-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-support-action');
      if (action === 'faq') {
        showView('faq');
      } else if (SUPPORT_MODES[action]) {
        showView('form', action);
      }
    });
  });

  if (faqBackBtn) faqBackBtn.addEventListener('click', () => showView('menu'));
  if (formBackBtn) formBackBtn.addEventListener('click', () => showView('menu'));

  Object.values(formFields).forEach(({ input, error }) => {
    if (!input) return;
    const clearFn = () => setInputError(input, error, '');
    input.addEventListener('input', clearFn);
    input.addEventListener('change', clearFn);
  });

  if (formEl) {
    formEl.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearAlertBanner();
      Object.values(formFields).forEach(({ input, error }) => setInputError(input, error, ''));

      const payload = {
        full_name: String(formFields.full_name.input ? formFields.full_name.input.value : '').trim(),
        email: String(formFields.email.input ? formFields.email.input.value : '').trim(),
        category: activeCategory,
        subject: String(formFields.subject.input ? formFields.subject.input.value : '').trim(),
        message: String(formFields.message.input ? formFields.message.input.value : '').trim(),
        website_url: String(hpInput ? hpInput.value : '').trim(),
        form_rendered_at: formRenderedAt,
      };

      const fieldErrors = {};
      if (payload.full_name.length < 2 || payload.full_name.length > 100) {
        fieldErrors.full_name = 'Enter your full name (2 to 100 characters).';
      }
      if (!payload.email || payload.email.length > 254 || !isValidEmailAddress(payload.email)) {
        fieldErrors.email = 'Enter a valid email address.';
      }
      if (payload.subject.length < 3 || payload.subject.length > 140) {
        fieldErrors.subject = 'Enter a subject between 3 and 140 characters.';
      }
      if (payload.message.length < 15 || payload.message.length > 3000) {
        fieldErrors.message = 'Enter a message between 15 and 3,000 characters.';
      }

      if (Object.keys(fieldErrors).length > 0) {
        let firstBad = null;
        Object.entries(formFields).forEach(([k, { input, error }]) => {
          const msg = fieldErrors[k] || '';
          setInputError(input, error, msg);
          if (msg && !firstBad && input) firstBad = input;
        });
        if (firstBad && typeof firstBad.focus === 'function') firstBad.focus();
        showAlertBanner('Please correct the highlighted fields and try again.', 'error');
        return;
      }

      const controls = formEl.querySelectorAll('input, textarea, button');
      controls.forEach((c) => {
        c.disabled = true;
      });
      if (submitBtn) {
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.textContent = 'Sending...';
      }

      try {
        const res = await apiRequest('/api/contact', {
          method: 'POST',
          timeoutMs: 30000,
          onSlowRequest: (msg) => showAlertBanner(msg, 'info'),
          body: JSON.stringify(payload),
        });

        if (!res.success) {
          const serverFields =
            res.error && res.error.details && res.error.details.fields ? res.error.details.fields : null;
          if (serverFields) {
            Object.entries(formFields).forEach(([k, { input, error }]) => {
              if (serverFields[k]) setInputError(input, error, String(serverFields[k]));
            });
          }

          const code = res.error && res.error.code ? res.error.code : '';
          let msg = res.message || 'Unable to send your message right now. Your inputs have been preserved.';
          if (code === 'contact_service_not_configured') {
            msg =
              'Email delivery is not configured on the backend server yet. Please contact the site administrator to verify the Resend email configuration.';
          } else if (res.status === 429) {
            msg = res.message || 'Too many submissions were sent recently. Please wait a few minutes and try again.';
          }
          showAlertBanner(msg, 'error');
          return;
        }

        if (formFields.subject.input) formFields.subject.input.value = '';
        if (formFields.message.input) formFields.message.input.value = '';
        formRenderedAt = Date.now();
        showAlertBanner(
          res.message || 'Your message has been sent successfully. Thank you for contacting CareerCraft AI.',
          'success'
        );
      } finally {
        controls.forEach((c) => {
          c.disabled = false;
        });
        if (submitBtn) {
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = defaultSubmitText;
        }
      }
    });
  }

  // Close on Escape key & outside click (idempotent per document)
  if (doc.documentElement && doc.documentElement.dataset.ccSupportDocBound !== '1') {
    doc.documentElement.dataset.ccSupportDocBound = '1';

    doc.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const liveRoot = doc.getElementById('cc-support-root');
      const livePanel = doc.getElementById('cc-support-panel');
      const liveTrigger = doc.getElementById('cc-support-trigger');
      if (liveRoot && livePanel && !livePanel.hidden) {
        livePanel.hidden = true;
        liveRoot.classList.remove('is-open');
        if (liveTrigger) {
          liveTrigger.setAttribute('aria-expanded', 'false');
          if (typeof liveTrigger.focus === 'function') liveTrigger.focus();
        }
      }
    });

    doc.addEventListener('click', (event) => {
      const liveRoot = doc.getElementById('cc-support-root');
      const livePanel = doc.getElementById('cc-support-panel');
      const liveTrigger = doc.getElementById('cc-support-trigger');
      if (liveRoot && livePanel && !livePanel.hidden && !liveRoot.contains(event.target)) {
        livePanel.hidden = true;
        liveRoot.classList.remove('is-open');
        if (liveTrigger) liveTrigger.setAttribute('aria-expanded', 'false');
      }
    });
  }

  if (typeof window !== 'undefined' && doc.documentElement && doc.documentElement.dataset.ccSupportScrollBound !== '1') {
    doc.documentElement.dataset.ccSupportScrollBound = '1';
    const onScroll = () => {
      const liveRoot = doc.getElementById('cc-support-root');
      if (!liveRoot) return;
      liveRoot.classList.toggle('is-scrolled', (window.scrollY || 0) > 48);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  return root;
}

function applyPrefillValues(root, user, profile) {
  if (!root || (!user && !profile)) return;
  const nameInput = root.querySelector('#cc-support-name');
  const emailInput = root.querySelector('#cc-support-email');
  const meta = (user && user['user_metadata']) || {};
  const fullName = String((profile && profile.full_name) || meta.full_name || meta.name || '').trim();
  const email = String((user && user.email) || (profile && profile.email) || '').trim();

  if (nameInput && !nameInput.value && fullName) {
    nameInput.value = fullName;
  }
  if (emailInput && !emailInput.value && email) {
    emailInput.value = email;
  }
}

function syncBottomNavOffset(root, doc) {
  if (!root || !doc) return;
  const hasBottomNav = Boolean(doc.getElementById('mobile-bottom-nav'));
  root.classList.toggle('cc-support-has-bottom-nav', hasBottomNav);
}
