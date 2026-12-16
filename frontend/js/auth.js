/**
 * CareerCraft AI — Real Supabase Authentication Workflows
 * Handles Google OAuth, email/password registration, email verification,
 * resend verification, login, forgot password, and password reset with
 * synchronous listener registration, instant profile resolution, and rate-limit cooldowns.
 */

import {
  clearCachedWorkspaceProfile,
  fastResolveVerifiedProfile,
  getSupabaseClient,
  isUserEmailVerified,
  recordAuthTiming,
} from './supabase-client.js';
import { clearAlert, isValidEmail, setFieldError, showAlert } from './utils.js';

const PENDING_EMAIL_KEY = 'cc_pending_verification_email';
const RESEND_COOLDOWN_UNTIL_KEY = 'cc_resend_cooldown_until';
const RESET_COOLDOWN_UNTIL_KEY = 'cc_reset_cooldown_until';
const OAUTH_NEXT_KEY = 'cc_oauth_next_path';
const DEFAULT_EMAIL_COOLDOWN_SEC = 60;

function getMissingConfigMessage() {
  return 'Supabase runtime configuration was not found. Ensure SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are set in your environment and restart the server.';
}

const NON_NEXT_AUTH_PATHS = new Set([
  '/login',
  '/login.html',
  '/register',
  '/register.html',
  '/forgot-password',
  '/forgot-password.html',
  '/reset-password',
  '/reset-password.html',
  '/verify-email',
  '/verify-email.html',
  '/auth-callback',
  '/auth-callback.html',
  '/session-expired',
  '/session-expired.html',
  '/access-denied',
  '/access-denied.html',
]);

const LEGACY_NEXT_PATH_MAP = {
  '/index.html': '/',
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
  '/features.html': '/features',
  '/how-it-works.html': '/how-it-works',
  '/about.html': '/about',
  '/contact.html': '/contact',
  '/free-access.html': '/free-access',
  '/privacy.html': '/privacy',
  '/terms.html': '/terms',
};

function normalizeSafeNextPath(path) {
  if (!path || typeof path !== 'string') return '';
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return '';
  try {
    const resolved = new URL(path, window.location.origin);
    if (resolved.origin !== window.location.origin) return '';
    const trimmed = (resolved.pathname || '/').replace(/\/+$/, '') || '/';
    if (NON_NEXT_AUTH_PATHS.has(trimmed)) return '';
    const mappedPath = LEGACY_NEXT_PATH_MAP[trimmed] || resolved.pathname;
    return `${mappedPath}${resolved.search}${resolved.hash}`;
  } catch {
    return '';
  }
}

function isSafeInternalPath(path) {
  return Boolean(normalizeSafeNextPath(path));
}

function isRateLimitError(err) {
  if (!err) return false;
  const status = Number(err.status || 0);
  const code = String(err.code || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    status === 429 ||
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit' ||
    msg.includes('rate limit') ||
    msg.includes('too many') ||
    msg.includes('only request this after')
  );
}

function parseCooldownSeconds(err, fallback = DEFAULT_EMAIL_COOLDOWN_SEC) {
  const msg = String((err && err.message) || '');
  const match = msg.match(/after\s+(\d+)\s+second/i);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.max(parsed, 15), 300);
    }
  }
  return fallback;
}

async function getSupabaseWithFeedback(alertBox, buttonEl = null, slowMessage = null) {
  let shownSlow = false;
  return getSupabaseClient({
    onSlowLoad: () => {
      if (shownSlow) return;
      shownSlow = true;
      if (buttonEl && !buttonEl.dataset.originalText) {
        buttonEl.dataset.originalText = buttonEl.textContent || '';
      }
      if (buttonEl) {
        buttonEl.textContent = 'Connecting to authentication...';
      }
      if (alertBox) {
        showAlert(
          alertBox,
          slowMessage ||
            'Connecting to authentication configuration on free hosting (this can take up to 50–60 seconds if sleeping)...',
          'info'
        );
      }
    },
  });
}

function formatAuthErrorMessage(err, context = 'auth') {
  const msg = String((err && err.message) || '');
  const lower = msg.toLowerCase();

  if (isRateLimitError(err)) {
    const waitSec = parseCooldownSeconds(err, DEFAULT_EMAIL_COOLDOWN_SEC);
    if (context === 'recovery') {
      return `Too many password recovery emails were requested. Please wait ${waitSec} seconds before requesting another link.`;
    }
    return `Too many verification emails were requested. Please wait ${waitSec} seconds before requesting another email.`;
  }

  if (
    lower.includes('error sending confirmation email') ||
    lower.includes('error sending recovery email') ||
    lower.includes('smtp') ||
    lower.includes('mail')
  ) {
    return 'Unable to send the email right now. Please confirm Brevo custom SMTP settings are active in Supabase Authentication and try again shortly.';
  }

  if (lower.includes('provider is not enabled') || lower.includes('unsupported provider')) {
    return 'Google sign-in is not enabled yet in Supabase Authentication Providers. Please sign in with email and password or enable Google OAuth in Supabase.';
  }

  if (lower.includes('already registered') || lower.includes('already exists')) {
    return 'An account with this email address already exists. Please sign in or reset your password.';
  }

  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return 'Invalid email address or password.';
  }

  if (lower.includes('failed to fetch') || lower.includes('network') || lower.includes('timed out')) {
    return 'Unable to reach the authentication service. Check your connection and try again.';
  }

  return msg || 'Authentication request failed. Please try again.';
}

function attachPersistedCooldown({ storageKey, button, idleLabel, activePrefix }) {
  if (!button) {
    return { start() {}, stop() {}, isActive: () => false };
  }

  let timerId = null;

  const stop = () => {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    sessionStorage.removeItem(storageKey);
    button.disabled = false;
    button.textContent = idleLabel;
  };

  const runTick = (untilMs) => {
    if (timerId) clearInterval(timerId);
    const update = () => {
      const remaining = Math.ceil((untilMs - Date.now()) / 1000);
      if (remaining <= 0) {
        stop();
        return;
      }
      button.disabled = true;
      button.textContent = `${activePrefix} ${remaining}s`;
    };
    update();
    timerId = setInterval(update, 1000);
  };

  const savedRaw = Number(sessionStorage.getItem(storageKey) || 0);
  if (savedRaw > Date.now()) {
    runTick(savedRaw);
  }

  return {
    start(seconds = DEFAULT_EMAIL_COOLDOWN_SEC, persist = true) {
      const untilMs = Date.now() + Math.max(1, seconds) * 1000;
      if (persist) {
        sessionStorage.setItem(storageKey, String(untilMs));
      }
      runTick(untilMs);
    },
    stop,
    isActive: () => Number(sessionStorage.getItem(storageKey) || 0) > Date.now(),
  };
}

function redirectAfterVerifiedAuth(profile, alertBox, nextUrl = '') {
  if (profile && profile.errorStatus) {
    if (alertBox) {
      showAlert(
        alertBox,
        profile.message || 'Unable to initialize or load your workspace profile right now. Please try again.',
        'error'
      );
    }
    return false;
  }

  const status = profile && profile.onboarding_status;
  if (status === 'completed' || status === 'skipped') {
    const safeNext = normalizeSafeNextPath(nextUrl);
    if (safeNext) {
      window.location.replace(safeNext);
      return true;
    }
    window.location.replace('/dashboard');
    return true;
  }
  if (status === 'in_progress' && profile.onboarding_step) {
    window.location.replace(`/onboarding?step=${encodeURIComponent(profile.onboarding_step)}`);
    return true;
  }
  window.location.replace('/onboarding');
  return true;
}

/* --------------------------------------------------------------------------
   Google OAuth Helper (Shared by login.html & register.html)
   -------------------------------------------------------------------------- */
function initGoogleOAuthButton(alertBox, params) {
  const googleBtn = document.getElementById('google-oauth-btn');
  if (!googleBtn || googleBtn.dataset.bound === '1') return;
  googleBtn.dataset.bound = '1';

  const originalHtml = googleBtn.innerHTML;
  let redirecting = false;

  googleBtn.addEventListener('click', async () => {
    if (redirecting) return;
    clearAlert(alertBox);

    redirecting = true;
    googleBtn.disabled = true;
    googleBtn.textContent = 'Connecting to Google...';

    try {
      const supabase = await getSupabaseWithFeedback(alertBox, googleBtn);
      if (!supabase) {
        showAlert(alertBox, getMissingConfigMessage(), 'error');
        return;
      }

      const nextUrl = params ? params.get('next') : '';
      if (isSafeInternalPath(nextUrl)) {
        sessionStorage.setItem(OAUTH_NEXT_KEY, nextUrl);
      } else {
        sessionStorage.removeItem(OAUTH_NEXT_KEY);
      }

      const redirectTo = `${window.location.origin}/auth-callback`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: {
            access_type: 'offline',
            prompt: 'select_account',
          },
        },
      });

      if (error) {
        showAlert(alertBox, formatAuthErrorMessage(error, 'oauth'), 'error');
      }
    } catch (err) {
      showAlert(alertBox, formatAuthErrorMessage(err, 'oauth'), 'error');
    } finally {
      redirecting = false;
      googleBtn.disabled = false;
      googleBtn.innerHTML = originalHtml;
    }
  });
}

/* --------------------------------------------------------------------------
   0. Google OAuth Callback (auth-callback.html)
   -------------------------------------------------------------------------- */
async function initAuthCallbackPage() {
  const section = document.getElementById('auth-callback-section');
  if (!section) return;

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const spinner = document.getElementById('oauth-spinner');
  const heading = document.getElementById('oauth-status-heading');
  const copy = document.getElementById('oauth-status-copy');
  const alertBox = document.getElementById('oauth-alert');
  const fallbackActions = document.getElementById('oauth-fallback-actions');

  const showCallbackError = (title, message) => {
    if (spinner) spinner.hidden = true;
    if (heading) heading.textContent = title;
    if (copy) copy.textContent = 'You can return to the login or registration page to try again.';
    showAlert(alertBox, message, 'error');
    if (fallbackActions) fallbackActions.hidden = false;
  };

  const queryParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const oauthError = queryParams.get('error') || hashParams.get('error');
  const oauthErrorDesc =
    queryParams.get('error_description') || hashParams.get('error_description');
  const code = queryParams.get('code');

  if (oauthError || oauthErrorDesc) {
    window.history.replaceState({}, document.title, window.location.pathname);
    if (String(oauthError || '').toLowerCase() === 'access_denied') {
      showCallbackError(
        'Google sign-in cancelled',
        'Google sign-in was cancelled before completion. Try again or continue with email and password.'
      );
      return;
    }
    showCallbackError(
      'Google sign-in failed',
      oauthErrorDesc || 'Authentication with Google could not be completed. Please try again.'
    );
    return;
  }

  const supabase = await getSupabaseWithFeedback(
    alertBox,
    null,
    'Loading authentication configuration...'
  );
  if (!supabase) {
    showCallbackError('Configuration unavailable', getMissingConfigMessage());
    return;
  }

  try {
    let { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    let session = sessionData && sessionData.session;

    if (!session && code) {
      if (copy) copy.textContent = 'Completing Google sign-in...';
      const { data: exchangeData, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
      if (exchangeErr) {
        window.history.replaceState({}, document.title, window.location.pathname);
        showCallbackError(
          'Sign-in link expired',
          exchangeErr.message || 'The Google authentication session could not be verified. Please sign in again.'
        );
        return;
      }
      session = exchangeData && exchangeData.session;
    }

    if (!session) {
      session = await new Promise((resolve) => {
        let settled = false;
        const finish = (sess) => {
          if (settled) return;
          settled = true;
          resolve(sess || null);
        };
        const timer = setTimeout(() => finish(null), 2500);
        const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
          if (
            nextSession &&
            (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED')
          ) {
            clearTimeout(timer);
            if (listener && listener.subscription) listener.subscription.unsubscribe();
            finish(nextSession);
          }
        });
      });
    }

    if (window.location.search || window.location.hash) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    if (sessionErr || !session) {
      showCallbackError(
        'No active sign-in session',
        'We could not establish an authenticated Google session. Please try signing in again.'
      );
      return;
    }

    let user = session.user;
    if (!user || !isUserEmailVerified(user)) {
      const { data: userData, error: userErr } = await supabase.auth.getUser();
      user = (userData && userData.user) || user;
      if (userErr || !user) {
        clearCachedWorkspaceProfile();
        await supabase.auth.signOut().catch(() => {});
        showCallbackError(
          'Account verification failed',
          'Unable to confirm your identity with Supabase Auth. Please sign in again.'
        );
        return;
      }
    }

    if (!isUserEmailVerified(user)) {
      sessionStorage.setItem(PENDING_EMAIL_KEY, user.email || '');
      window.location.replace('/verify-email');
      return;
    }

    if (heading) heading.textContent = 'Preparing your workspace';
    if (copy) copy.textContent = 'Loading your workspace...';

    const profile = await fastResolveVerifiedProfile(session, user, {
      onSlowLoad: () => {
        if (copy) {
          copy.textContent = 'Synchronizing your profile...';
        }
      },
    });
    if (profile && profile.errorStatus === 403 && profile.errorCode === 'email_not_verified') {
      sessionStorage.setItem(PENDING_EMAIL_KEY, user.email || '');
      window.location.replace('/verify-email');
      return;
    }
    if (profile && profile.errorStatus) {
      const errorTitle =
        profile.errorCode === 'schema_not_initialized'
          ? 'Database setup required'
          : profile.errorCode === 'supabase_key_error' || profile.errorCode === 'supabase_key_misconfigured'
            ? 'Authentication key configuration issue'
            : profile.errorStatus === 401
              ? 'Session expired'
              : 'Profile initialization issue';
      showCallbackError(
        errorTitle,
        profile.message || 'Signed in with Google, but we could not initialize your profile. Please retry.'
      );
      return;
    }

    recordAuthTiming(
      'oauth_callback_ms',
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
    );

    const storedNext = sessionStorage.getItem(OAUTH_NEXT_KEY);
    sessionStorage.removeItem(OAUTH_NEXT_KEY);
    redirectAfterVerifiedAuth(profile, alertBox, storedNext || '');
  } catch (err) {
    showCallbackError('Sign-in error', formatAuthErrorMessage(err, 'oauth'));
  }
}

/* --------------------------------------------------------------------------
   1. Registration (register.html)
   -------------------------------------------------------------------------- */
function initRegisterPage() {
  const form = document.getElementById('register-form');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  const alertBox = document.getElementById('auth-alert');
  const submitBtn = document.getElementById('register-submit');
  const params = new URLSearchParams(window.location.search);
  let submitting = false;

  initGoogleOAuthButton(alertBox, params);

  // Pre-warm Supabase client non-blockingly
  getSupabaseClient().catch(() => {});

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    clearAlert(alertBox);

    const nameInput = document.getElementById('full-name');
    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');
    const confirmInput = document.getElementById('confirm-password');
    const termsInput = document.getElementById('accept-terms');

    const nameErr = document.getElementById('full-name-error');
    const emailErr = document.getElementById('email-error');
    const passErr = document.getElementById('password-error');
    const confirmErr = document.getElementById('confirm-password-error');
    const termsErr = document.getElementById('terms-error');

    const fullName = nameInput.value.trim();
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;

    setFieldError(nameInput, nameErr, '');
    setFieldError(emailInput, emailErr, '');
    setFieldError(passwordInput, passErr, '');
    setFieldError(confirmInput, confirmErr, '');
    setFieldError(termsInput, termsErr, '');

    let valid = true;
    if (fullName.length < 2) {
      setFieldError(nameInput, nameErr, 'Please enter your full name.');
      valid = false;
    }
    if (!isValidEmail(email)) {
      setFieldError(emailInput, emailErr, 'Please enter a valid email address.');
      valid = false;
    }
    if (password.length < 8) {
      setFieldError(passwordInput, passErr, 'Password must be at least 8 characters long.');
      valid = false;
    }
    if (password !== confirmPassword) {
      setFieldError(confirmInput, confirmErr, 'Passwords do not match.');
      valid = false;
    }
    if (!termsInput.checked) {
      setFieldError(termsInput, termsErr, 'You must accept the Terms of Use and Privacy Policy.');
      valid = false;
    }

    if (!valid) return;

    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating account...';

    try {
      const supabase = await getSupabaseWithFeedback(alertBox, submitBtn);
      if (!supabase) {
        showAlert(alertBox, getMissingConfigMessage(), 'error');
        return;
      }

      const emailRedirectTo = `${window.location.origin}/verify-email`;
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { full_name: fullName },
          emailRedirectTo,
        },
      });

      if (error) {
        if (isRateLimitError(error)) {
          const waitSec = parseCooldownSeconds(error, DEFAULT_EMAIL_COOLDOWN_SEC);
          sessionStorage.setItem(RESEND_COOLDOWN_UNTIL_KEY, String(Date.now() + waitSec * 1000));
        }
        showAlert(alertBox, formatAuthErrorMessage(error, 'registration'), 'error');
        return;
      }

      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        showAlert(
          alertBox,
          'An account with this email address already exists. Try signing in, using Continue with Google, or requesting a password reset.',
          'info'
        );
        return;
      }

      sessionStorage.setItem(PENDING_EMAIL_KEY, email);

      if (data.session && isUserEmailVerified(data.user)) {
        submitBtn.textContent = 'Loading your workspace...';
        const profile = await fastResolveVerifiedProfile(data.session, data.user);
        redirectAfterVerifiedAuth(profile, alertBox);
        return;
      }

      sessionStorage.setItem(
        RESEND_COOLDOWN_UNTIL_KEY,
        String(Date.now() + DEFAULT_EMAIL_COOLDOWN_SEC * 1000)
      );
      window.location.replace('/verify-email?sent=1');
    } catch (err) {
      showAlert(alertBox, formatAuthErrorMessage(err, 'registration'), 'error');
    } finally {
      submitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create Free Account';
    }
  });
}

/* --------------------------------------------------------------------------
   2. Email Verification & Resend (verify-email.html)
   -------------------------------------------------------------------------- */
function initVerifyEmailPage() {
  const container = document.getElementById('verify-email-section');
  if (!container) return;

  const alertBox = document.getElementById('verify-alert');
  const statusHeading = document.getElementById('verify-heading');
  const statusCopy = document.getElementById('verify-subtitle');
  const resendForm = document.getElementById('resend-form');
  const resendEmailInput = document.getElementById('resend-email');
  const resendBtn = document.getElementById('resend-submit');
  const resendErr = document.getElementById('resend-email-error');

  const pendingEmail = sessionStorage.getItem(PENDING_EMAIL_KEY) || '';
  if (resendEmailInput && pendingEmail) {
    resendEmailInput.value = pendingEmail;
  }

  const cooldown = attachPersistedCooldown({
    storageKey: RESEND_COOLDOWN_UNTIL_KEY,
    button: resendBtn,
    idleLabel: 'Resend Verification Email',
    activePrefix: 'Resend available in',
  });

  // Attach resend handler synchronously so clicking never bypasses JS handling
  if (resendForm && resendForm.dataset.bound !== '1') {
    resendForm.dataset.bound = '1';
    let resending = false;
    resendForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (resending || cooldown.isActive()) return;
      clearAlert(alertBox);
      setFieldError(resendEmailInput, resendErr, '');

      const email = resendEmailInput.value.trim();
      if (!isValidEmail(email)) {
        setFieldError(resendEmailInput, resendErr, 'Please enter a valid email address.');
        return;
      }

      resending = true;
      resendBtn.disabled = true;
      resendBtn.textContent = 'Sending...';

      try {
        const supabase = await getSupabaseWithFeedback(alertBox, resendBtn);
        if (!supabase) {
          showAlert(alertBox, getMissingConfigMessage(), 'error');
          return;
        }
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email,
          options: {
            emailRedirectTo: `${window.location.origin}/verify-email`,
          },
        });

        if (error) {
          showAlert(alertBox, formatAuthErrorMessage(error, 'resend'), 'error');
          if (isRateLimitError(error)) {
            cooldown.start(parseCooldownSeconds(error, DEFAULT_EMAIL_COOLDOWN_SEC));
          } else {
            resendBtn.disabled = false;
            resendBtn.textContent = 'Resend Verification Email';
          }
          return;
        }

        sessionStorage.setItem(PENDING_EMAIL_KEY, email);
        showAlert(
          alertBox,
          `Verification link sent to ${email}. Please check your inbox and spam folder.`,
          'success'
        );
        cooldown.start(DEFAULT_EMAIL_COOLDOWN_SEC);
      } catch {
        showAlert(alertBox, 'Network error while resending verification email.', 'error');
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend Verification Email';
      } finally {
        resending = false;
      }
    });
  }

  // Run verification link completion in background once UI/form is bound
  (async () => {
    const supabase = await getSupabaseWithFeedback(alertBox, null);
    if (!supabase) {
      showAlert(alertBox, getMissingConfigMessage(), 'error');
      return;
    }

    const queryParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

    const linkError =
      queryParams.get('error_description') ||
      hashParams.get('error_description') ||
      queryParams.get('error') ||
      hashParams.get('error');

    if (linkError) {
      showAlert(
        alertBox,
        'Your verification link is invalid or has expired. Enter your email below to request a new link.',
        'error'
      );
    } else if (queryParams.get('sent') === '1') {
      showAlert(
        alertBox,
        pendingEmail
          ? `A verification email has been sent to ${pendingEmail}. Click the link in your inbox to activate your account.`
          : 'A verification email has been sent to your inbox. Click the link in the email to activate your account.',
        'info'
      );
      if (!cooldown.isActive()) {
        cooldown.start(DEFAULT_EMAIL_COOLDOWN_SEC);
      }
    }

    const tokenHash = queryParams.get('token_hash');
    const type = queryParams.get('type') || 'signup';
    const code = queryParams.get('code');

    try {
      if (tokenHash) {
        statusHeading.textContent = 'Verifying your email...';
        const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
        if (error) {
          showAlert(
            alertBox,
            'This verification link has expired or is invalid. Please request a fresh verification email below.',
            'error'
          );
          statusHeading.textContent = 'Verify your email address';
        }
      }

      let { data: sessionData } = await supabase.auth.getSession();
      let session = sessionData && sessionData.session;

      if (!session && code) {
        statusHeading.textContent = 'Verifying your email...';
        const { data: exchangeData, error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) {
          showAlert(
            alertBox,
            'This verification link has expired or was already used. Request a new link or try signing in.',
            'error'
          );
          statusHeading.textContent = 'Verify your email address';
        } else if (exchangeData && exchangeData.session) {
          session = exchangeData.session;
        }
      }

      if (session) {
        const { data: userData } = await supabase.auth.getUser();
        const user = (userData && userData.user) || session.user;
        if (user && isUserEmailVerified(user)) {
          sessionStorage.removeItem(PENDING_EMAIL_KEY);
          sessionStorage.removeItem(RESEND_COOLDOWN_UNTIL_KEY);
          statusHeading.textContent = 'Email verified';
          statusCopy.textContent = 'Loading your workspace...';
          const profile = await fastResolveVerifiedProfile(session, user);
          if (profile && profile.errorStatus) {
            if (profile.errorStatus === 403 && profile.errorCode === 'email_not_verified') {
              statusHeading.textContent = 'Email verification pending';
              statusCopy.textContent =
                'Your email address has not finished confirming yet. Request a fresh verification link below if needed.';
              showAlert(alertBox, profile.message, 'error');
              return;
            }

            statusHeading.textContent =
              profile.errorCode === 'schema_not_initialized'
                ? 'Database setup required'
                : profile.errorStatus === 401
                  ? 'Session verification issue'
                  : 'Profile initialization issue';
            statusCopy.textContent =
              'Your email is verified, but we could not finish preparing your workspace profile yet.';
            showAlert(
              alertBox,
              profile.message ||
                'Your email is verified, but we could not initialize your profile in Supabase. Please retry or sign in again.',
              'error'
            );

            if (!document.getElementById('retry-profile-setup-btn') && resendForm) {
              const retryBtn = document.createElement('button');
              retryBtn.id = 'retry-profile-setup-btn';
              retryBtn.type = 'button';
              retryBtn.className = 'btn btn-primary btn-full';
              retryBtn.style.marginBottom = 'var(--space-4)';
              retryBtn.textContent = 'Retry Workspace Setup';
              retryBtn.addEventListener('click', () => window.location.reload());
              resendForm.parentNode.insertBefore(retryBtn, resendForm);
              resendForm.hidden = true;
            }
            return;
          }
          showAlert(alertBox, 'Your email address has been verified. Redirecting...', 'success');
          redirectAfterVerifiedAuth(profile, alertBox);
        }
      }
    } catch (err) {
      showAlert(alertBox, formatAuthErrorMessage(err, 'verification'), 'error');
    }
  })();
}

/* --------------------------------------------------------------------------
   3. Login (login.html)
   -------------------------------------------------------------------------- */
function initLoginPage() {
  const form = document.getElementById('login-form');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  const alertBox = document.getElementById('auth-alert');
  const submitBtn = document.getElementById('login-submit');
  const params = new URLSearchParams(window.location.search);

  initGoogleOAuthButton(alertBox, params);

  if (params.get('logged_out') === '1') {
    showAlert(alertBox, 'You have been signed out securely.', 'info');
  } else if (params.get('reset') === 'success') {
    showAlert(alertBox, 'Your password has been updated. Sign in with your new password.', 'success');
  } else if (params.get('expired') === '1') {
    showAlert(alertBox, 'Your session expired. Please sign in again.', 'info');
  }

  let submitting = false;

  // Bind submit listener synchronously so early clicks are never lost or bypassed
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    clearAlert(alertBox);

    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');
    const emailErr = document.getElementById('email-error');
    const passErr = document.getElementById('password-error');

    setFieldError(emailInput, emailErr, '');
    setFieldError(passwordInput, passErr, '');

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    let valid = true;
    if (!isValidEmail(email)) {
      setFieldError(emailInput, emailErr, 'Please enter a valid email address.');
      valid = false;
    }
    if (!password) {
      setFieldError(passwordInput, passErr, 'Please enter your password.');
      valid = false;
    }

    if (!valid) return;

    const loginStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing you in.';

    try {
      const client = await getSupabaseWithFeedback(alertBox, submitBtn);
      if (!client) {
        showAlert(alertBox, getMissingConfigMessage(), 'error');
        return;
      }

      const { data, error } = await client.auth.signInWithPassword({ email, password });

      if (error) {
        const msg = (error.message || '').toLowerCase();
        if (msg.includes('email not confirmed') || msg.includes('not confirmed')) {
          sessionStorage.setItem(PENDING_EMAIL_KEY, email);
          showAlert(
            alertBox,
            'Your email address has not been verified yet. Redirecting to the email verification page...',
            'error'
          );
          window.location.href = '/verify-email';
          return;
        }
        if (isRateLimitError(error)) {
          showAlert(
            alertBox,
            'Too many sign-in attempts in a short time. Please wait a minute and try again.',
            'error'
          );
          return;
        }
        showAlert(alertBox, formatAuthErrorMessage(error, 'login'), 'error');
        return;
      }

      let verifiedUser = data.user;
      if (data.session && (!verifiedUser || !isUserEmailVerified(verifiedUser))) {
        const { data: userData } = await client.auth.getUser().catch(() => ({ data: null }));
        if (userData && userData.user) {
          verifiedUser = userData.user;
        }
      }

      if (!data.session || !verifiedUser || !isUserEmailVerified(verifiedUser)) {
        clearCachedWorkspaceProfile();
        sessionStorage.setItem(PENDING_EMAIL_KEY, email);
        await client.auth.signOut().catch(() => {});
        showAlert(alertBox, 'Please verify your email address before signing in.', 'error');
        window.location.href = '/verify-email';
        return;
      }

      submitBtn.textContent = 'Loading your workspace.';
      const profile = await fastResolveVerifiedProfile(data.session, verifiedUser);

      if (profile && profile.errorStatus === 403 && profile.errorCode === 'email_not_verified') {
        sessionStorage.setItem(PENDING_EMAIL_KEY, email);
        window.location.replace('/verify-email');
        return;
      }
      if (profile && profile.errorStatus) {
        showAlert(
          alertBox,
          profile.message ||
            'Sign-in succeeded, but we could not initialize or load your database profile. Please retry.',
          'error'
        );
        return;
      }

      recordAuthTiming(
        'login_submit_ms',
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - loginStartedAt
      );

      const nextUrl = params.get('next');
      redirectAfterVerifiedAuth(profile, alertBox, nextUrl || '');
    } catch (err) {
      showAlert(alertBox, formatAuthErrorMessage(err, 'login'), 'error');
    } finally {
      submitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });

  // Restore an existing verified session asynchronously without delaying form readiness,
  // unless the user explicitly landed here after expiry, sign-out, or password reset.
  const skipAutoSessionRestore =
    params.get('expired') === '1' ||
    params.get('logged_out') === '1' ||
    params.get('reset') === 'success';
  if (params.get('expired') === '1') {
    clearCachedWorkspaceProfile();
  }

  if (!skipAutoSessionRestore) {
    (async () => {
      try {
        const supabase = await getSupabaseClient();
        if (!supabase || submitting) return;
        const { data: sessionData } = await supabase.auth.getSession();
        const session = sessionData && sessionData.session;
        if (!session || submitting) return;

        // Always confirm the session with Supabase Auth before auto-redirecting from /login
        const { data: userData, error: userErr } = await supabase.auth
          .getUser()
          .catch(() => ({ data: null, error: new Error('auth_check_failed') }));
        const verifiedUser = userData && userData.user;
        if (userErr || !verifiedUser) {
          clearCachedWorkspaceProfile();
          return;
        }
        if (!isUserEmailVerified(verifiedUser) || submitting) return;

        const profile = await fastResolveVerifiedProfile(session, verifiedUser);
        if (!submitting && profile && !profile.errorStatus) {
          const nextUrl = params.get('next');
          redirectAfterVerifiedAuth(profile, alertBox, nextUrl || '');
        }
      } catch {
        // Allow manual login cleanly
      }
    })();
  }
}

/* --------------------------------------------------------------------------
   4. Forgot Password (forgot-password.html)
   -------------------------------------------------------------------------- */
function initForgotPasswordPage() {
  const form = document.getElementById('forgot-password-form');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  const alertBox = document.getElementById('auth-alert');
  const submitBtn = form.querySelector('button[type="submit"]');
  let submitting = false;

  const cooldown = attachPersistedCooldown({
    storageKey: RESET_COOLDOWN_UNTIL_KEY,
    button: submitBtn,
    idleLabel: 'Send Recovery Link',
    activePrefix: 'Wait',
  });

  getSupabaseClient().catch(() => {});

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || cooldown.isActive()) return;
    clearAlert(alertBox);

    const emailInput = document.getElementById('email');
    const emailErr = document.getElementById('email-error');
    setFieldError(emailInput, emailErr, '');

    const email = emailInput.value.trim();
    if (!isValidEmail(email)) {
      setFieldError(emailInput, emailErr, 'Please enter a valid email address.');
      return;
    }

    submitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending Link...';
    }

    let cooldownStarted = false;
    try {
      const supabase = await getSupabaseWithFeedback(alertBox, submitBtn);
      if (!supabase) {
        showAlert(alertBox, getMissingConfigMessage(), 'error');
        return;
      }

      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });

      if (error) {
        showAlert(alertBox, formatAuthErrorMessage(error, 'recovery'), 'error');
        if (isRateLimitError(error)) {
          cooldown.start(parseCooldownSeconds(error, DEFAULT_EMAIL_COOLDOWN_SEC));
          cooldownStarted = true;
        }
        return;
      }

      showAlert(
        alertBox,
        'If an account exists for that email address, a password recovery link has been sent. Please check your inbox and spam folder.',
        'success'
      );
      form.reset();
      cooldown.start(DEFAULT_EMAIL_COOLDOWN_SEC);
      cooldownStarted = true;
    } catch (err) {
      showAlert(alertBox, formatAuthErrorMessage(err, 'recovery'), 'error');
    } finally {
      submitting = false;
      if (submitBtn && !cooldownStarted && !cooldown.isActive()) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Recovery Link';
      }
    }
  });
}

/* --------------------------------------------------------------------------
   5. Password Reset (reset-password.html)
   -------------------------------------------------------------------------- */
function initResetPasswordPage() {
  const form = document.getElementById('reset-password-form');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  const alertBox = document.getElementById('reset-alert');
  const submitBtn = document.getElementById('reset-submit');
  let sessionReady = false;
  let submitting = false;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || !sessionReady) return;
    clearAlert(alertBox);

    const passInput = document.getElementById('new-password');
    const confirmInput = document.getElementById('confirm-new-password');
    const passErr = document.getElementById('new-password-error');
    const confirmErr = document.getElementById('confirm-new-password-error');

    setFieldError(passInput, passErr, '');
    setFieldError(confirmInput, confirmErr, '');

    const newPassword = passInput.value;
    const confirmPassword = confirmInput.value;

    let valid = true;
    if (newPassword.length < 8) {
      setFieldError(passInput, passErr, 'New password must be at least 8 characters long.');
      valid = false;
    }
    if (newPassword !== confirmPassword) {
      setFieldError(confirmInput, confirmErr, 'Passwords do not match.');
      valid = false;
    }
    if (!valid) return;

    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating Password...';

    try {
      const supabase = await getSupabaseClient();
      if (!supabase) {
        showAlert(alertBox, getMissingConfigMessage(), 'error');
        return;
      }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        showAlert(alertBox, error.message || 'Unable to update password.', 'error');
        return;
      }

      clearCachedWorkspaceProfile();
      sessionStorage.removeItem(RESET_COOLDOWN_UNTIL_KEY);
      await supabase.auth.signOut();
      window.location.replace('/login?reset=success');
    } catch {
      showAlert(alertBox, 'Network error while updating password.', 'error');
    } finally {
      submitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update Password';
    }
  });

  (async () => {
    const supabase = await getSupabaseWithFeedback(alertBox, null);
    if (!supabase) {
      showAlert(alertBox, getMissingConfigMessage(), 'error');
      submitBtn.disabled = true;
      return;
    }

    const queryParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const linkError =
      queryParams.get('error_description') ||
      hashParams.get('error_description') ||
      queryParams.get('error') ||
      hashParams.get('error');

    if (linkError) {
      showAlert(
        alertBox,
        'Your password reset link is invalid or has expired. Request a new recovery link.',
        'error'
      );
      submitBtn.disabled = true;
      return;
    }

    const tokenHash = queryParams.get('token_hash');
    const code = queryParams.get('code');

    if (tokenHash) {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
      if (error) {
        showAlert(alertBox, 'This password reset link has expired or is invalid.', 'error');
        submitBtn.disabled = true;
        return;
      }
    }

    let { data: sessionData } = await supabase.auth.getSession();
    if ((!sessionData || !sessionData.session) && code) {
      const { data: exchangeData, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        showAlert(alertBox, 'This password reset link has expired or was already used.', 'error');
        submitBtn.disabled = true;
        return;
      }
      sessionData = exchangeData;
    }

    if (!sessionData || !sessionData.session) {
      showAlert(
        alertBox,
        'No active password recovery session was found. Please open the link from your recovery email or request a new one.',
        'error'
      );
      submitBtn.disabled = true;
      return;
    }

    sessionReady = true;
    submitBtn.disabled = false;
  })();
}

document.addEventListener('DOMContentLoaded', () => {
  initAuthCallbackPage();
  initRegisterPage();
  initVerifyEmailPage();
  initLoginPage();
  initForgotPasswordPage();
  initResetPasswordPage();
});
