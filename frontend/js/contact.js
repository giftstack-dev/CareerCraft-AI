/**
 * CareerCraft AI — Dedicated Contact Form Controller
 * Performs accessible client-side validation, anti-spam timing/honeypot tracking,
 * loading state feedback, and real backend POST /api/contact submission.
 */

import { apiRequest } from './api.js';
import { clearAlert, isValidEmail, setFieldError, showAlert } from './utils.js';

export const CONTACT_CATEGORY_VALUES = new Set([
  'general_enquiries',
  'technical_support',
  'bug_reports',
  'feature_suggestions',
  'account_assistance',
  'partnerships',
]);

function setFormDisabled(form, disabled) {
  if (!form) return;
  const controls = form.querySelectorAll('input, select, textarea, button');
  controls.forEach((ctrl) => {
    ctrl.disabled = disabled;
  });
}

function validateContactFields({ fullName, email, category, subject, message }) {
  const fieldErrors = {};

  if (!fullName || fullName.length < 2 || fullName.length > 100) {
    fieldErrors.full_name = 'Enter your full name (2 to 100 characters).';
  }
  if (!email || email.length > 254 || !isValidEmail(email)) {
    fieldErrors.email = 'Enter a valid email address.';
  }
  if (!category || !CONTACT_CATEGORY_VALUES.has(category)) {
    fieldErrors.category = 'Select an enquiry category.';
  }
  if (!subject || subject.length < 3 || subject.length > 140) {
    fieldErrors.subject = 'Enter a subject between 3 and 140 characters.';
  }
  if (!message || message.length < 15 || message.length > 3000) {
    fieldErrors.message = 'Enter a message between 15 and 3,000 characters.';
  }

  return fieldErrors;
}

export function initContactForm(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return;
  const form = doc.getElementById('contact-form');
  if (!form || form.dataset.initialized === 'true') return;
  form.dataset.initialized = 'true';

  const alertEl = doc.getElementById('contact-alert');
  const submitBtn = doc.getElementById('contact-submit');

  const fields = {
    full_name: {
      input: doc.getElementById('contact-full-name'),
      error: doc.getElementById('contact-full-name-error'),
    },
    email: {
      input: doc.getElementById('contact-email'),
      error: doc.getElementById('contact-email-error'),
    },
    category: {
      input: doc.getElementById('contact-category'),
      error: doc.getElementById('contact-category-error'),
    },
    subject: {
      input: doc.getElementById('contact-subject'),
      error: doc.getElementById('contact-subject-error'),
    },
    message: {
      input: doc.getElementById('contact-message'),
      error: doc.getElementById('contact-message-error'),
    },
  };
  const honeypotInput = doc.getElementById('contact-website-url');

  let formRenderedAt = Date.now();
  const defaultBtnText = submitBtn ? submitBtn.textContent.trim() : 'Send Message';

  // Optional category preselection via ?category=bug_reports
  try {
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    const presetCategory = String(params.get('category') || '').trim().toLowerCase();
    if (presetCategory && CONTACT_CATEGORY_VALUES.has(presetCategory) && fields.category.input) {
      fields.category.input.value = presetCategory;
    }
  } catch {
    // Ignore invalid URL query strings
  }

  // Clear field errors interactively as the user edits
  Object.values(fields).forEach(({ input, error }) => {
    if (!input) return;
    const clearThisField = () => setFieldError(input, error, '');
    input.addEventListener('input', clearThisField);
    input.addEventListener('change', clearThisField);
  });

  const applyFieldErrors = (errorMap) => {
    let firstInvalid = null;
    Object.entries(fields).forEach(([key, { input, error }]) => {
      const msg = errorMap && errorMap[key] ? String(errorMap[key]) : '';
      setFieldError(input, error, msg);
      if (msg && !firstInvalid && input) {
        firstInvalid = input;
      }
    });
    if (firstInvalid && typeof firstInvalid.focus === 'function') {
      firstInvalid.focus();
    }
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAlert(alertEl);
    applyFieldErrors({});

    const payload = {
      full_name: String(fields.full_name.input ? fields.full_name.input.value : '').trim(),
      email: String(fields.email.input ? fields.email.input.value : '').trim(),
      category: String(fields.category.input ? fields.category.input.value : '').trim().toLowerCase(),
      subject: String(fields.subject.input ? fields.subject.input.value : '').trim(),
      message: String(fields.message.input ? fields.message.input.value : '').trim(),
      website_url: String(honeypotInput ? honeypotInput.value : '').trim(),
      form_rendered_at: formRenderedAt,
    };

    const clientErrors = validateContactFields({
      fullName: payload.full_name,
      email: payload.email,
      category: payload.category,
      subject: payload.subject,
      message: payload.message,
    });

    if (Object.keys(clientErrors).length > 0) {
      applyFieldErrors(clientErrors);
      showAlert(alertEl, 'Please correct the highlighted fields and try again.', 'error');
      return;
    }

    if (submitBtn) {
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = 'Sending message...';
    }
    setFormDisabled(form, true);

    try {
      const res = await apiRequest('/api/contact', {
        method: 'POST',
        timeoutMs: 30000,
        onSlowRequest: (msg) => {
          showAlert(alertEl, msg, 'info');
        },
        body: JSON.stringify(payload),
      });

      if (!res.success) {
        const serverFields =
          res.error && res.error.details && res.error.details.fields ? res.error.details.fields : null;
        if (serverFields) {
          applyFieldErrors(serverFields);
        }

        const errorCode = res.error && res.error.code ? res.error.code : '';
        let actionMessage = res.message || 'Unable to send your message right now. Please try again.';
        if (errorCode === 'contact_service_not_configured') {
          actionMessage =
            'Email delivery is not configured on the backend server yet. Please contact the site administrator to verify the Resend email configuration.';
        } else if (errorCode === 'contact_invalid_credentials') {
          actionMessage =
            res.message ||
            'Email provider authentication failed on the backend server. Please verify the Resend configuration.';
        } else if (errorCode === 'contact_sender_restricted') {
          actionMessage =
            res.message ||
            'Email delivery was blocked by an email provider sender or recipient restriction.';
        } else if (res.status === 429) {
          actionMessage =
            res.message || 'Too many submissions were sent recently. Please wait a few minutes and try again.';
        }

        showAlert(alertEl, actionMessage, 'error');
        return;
      }

      form.reset();
      formRenderedAt = Date.now();
      applyFieldErrors({});
      showAlert(
        alertEl,
        res.message || 'Your message has been sent successfully. Thank you for contacting CareerCraft AI.',
        'success'
      );
    } finally {
      setFormDisabled(form, false);
      if (submitBtn) {
        submitBtn.removeAttribute('aria-busy');
        submitBtn.textContent = defaultBtnText;
      }
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    initContactForm(document);
  });
}
