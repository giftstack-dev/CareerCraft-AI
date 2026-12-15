/**
 * CareerCraft AI — Protected Route Guard, Fast Workspace Reveal & Typed Error Recovery
 * Guards all protected pages cleanly without blocking verified users behind backend cold starts:
 * - Resolves local Supabase session & verified email status immediately
 * - Reveals cached verified workspace in milliseconds while validating session & syncing in background
 * - On cache miss, validates auth user + resolves profile directly via RLS (~150-300ms)
 * - Strictly separates auth/session, timeout, backend availability, profile initialization, and DOM rendering errors
 */

import {
  clearCachedWorkspaceProfile,
  fastResolveVerifiedProfile,
  getCachedWorkspaceProfile,
  getSupabaseClient,
  isUserEmailVerified,
  recordAuthTiming,
  signOutAndRedirect,
  syncUserProfile,
} from './supabase-client.js';
import { initWorkspaceShell } from './workspace-shell.js';

let authListenerAttached = false;

function withTimeout(promise, ms, label = 'Request timed out', signal = null, stage = 'session_check') {
  let timerId = null;
  let onAbort = null;
  const guardPromise = new Promise((_, reject) => {
    timerId = setTimeout(
      () => reject(Object.assign(new Error(label), { code: 'REQUEST_TIMEOUT', isTimeout: true, stage })),
      ms
    );
    if (signal) {
      if (signal.aborted) {
        reject(Object.assign(new Error('Verification cancelled.'), { name: 'AbortError' }));
        return;
      }
      onAbort = () => reject(Object.assign(new Error('Verification cancelled.'), { name: 'AbortError' }));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return Promise.race([promise, guardPromise]).finally(() => {
    if (timerId) clearTimeout(timerId);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  });
}

function sanitizeDiagnostic(err) {
  const raw = err && (err.message || String(err));
  if (!raw) return 'Unknown error';
  return String(raw)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]+/gi, '[REDACTED_KEY]')
    .slice(0, 240);
}

export function classifyRouteGuardError(err) {
  if (err && err.name === 'AbortError') {
    return {
      category: 'cancelled',
      title: 'Verification Cancelled',
      message: 'Workspace verification was cancelled. Click Retry to reconnect.',
      secondaryHref: '/login',
      secondaryLabel: 'Back to Login',
    };
  }

  if (err && (err.isTimeout || err.code === 'REQUEST_TIMEOUT')) {
    return {
      category: 'timeout',
      title: 'Session Verification Timed Out',
      message:
        err.message ||
        'Checking your session took longer than expected. Check your connection and click Retry.',
      secondaryHref: '/login',
      secondaryLabel: 'Back to Login',
    };
  }

  if (err && err.code === 'WORKSPACE_RENDER_ERROR') {
    return {
      category: 'workspace_render',
      title: 'Workspace Display Error',
      message:
        'Your account is signed in, but this page encountered a layout initialization problem. Click Retry to reload or return Home.',
      secondaryHref: '/dashboard',
      secondaryLabel: 'Return Home',
    };
  }

  const msg = String((err && err.message) || '');
  if (
    (err && err.code === 'BACKEND_UNAVAILABLE') ||
    (err && err.name === 'TypeError' && /fetch|network/i.test(msg))
  ) {
    return {
      category: 'backend_unavailable',
      title: 'Service Temporarily Unavailable',
      message:
        'Could not reach the authentication or workspace service. Your session is preserved — please retry shortly.',
      secondaryHref: '/dashboard',
      secondaryLabel: 'Return Home',
    };
  }

  return {
    category: 'unexpected',
    title: 'Workspace Startup Issue',
    message:
      'An unexpected error interrupted loading this page. Your session remains active — please click Retry.',
    secondaryHref: '/dashboard',
    secondaryLabel: 'Return Home',
  };
}

function attachGateCancelControl(loadingGate, controller) {
  if (!loadingGate) return;
  const card = loadingGate.querySelector('.auth-gate-card');
  if (!card || card.querySelector('[data-gate-cancel]')) return;

  const copyEl = card.querySelector('.card-text');
  const btnWrap = document.createElement('div');
  btnWrap.style.marginTop = '1rem';
  btnWrap.style.display = 'flex';
  btnWrap.style.justifyContent = 'center';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-secondary btn-sm';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.setAttribute('data-gate-cancel', '1');
  cancelBtn.addEventListener('click', () => {
    cancelBtn.disabled = true;
    if (copyEl) copyEl.textContent = 'Cancelling verification...';
    controller.abort();
  });

  btnWrap.appendChild(cancelBtn);
  card.appendChild(btnWrap);
}

function updateGateStatus(loadingGate, message) {
  if (!loadingGate || !message) return;
  const copyEl = loadingGate.querySelector('.card-text');
  if (copyEl) {
    copyEl.textContent = message;
  }
}

function renderGateError(
  loadingGate,
  title,
  message,
  { showSecondary = true, secondaryHref = '/login', secondaryLabel = 'Back to Login' } = {}
) {
  if (!loadingGate) return;
  loadingGate.hidden = false;
  loadingGate.innerHTML = '';

  const card = document.createElement('div');
  card.className = 'auth-gate-card';

  const heading = document.createElement('h1');
  heading.className = 'card-title';
  heading.textContent = title;

  const copy = document.createElement('p');
  copy.className = 'card-text';
  copy.style.marginBottom = '1.25rem';
  copy.textContent = message;

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.gap = '0.75rem';
  actions.style.justifyContent = 'center';
  actions.style.flexWrap = 'wrap';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'btn btn-primary';
  retryBtn.textContent = 'Retry';
  retryBtn.addEventListener('click', () => window.location.reload());
  actions.appendChild(retryBtn);

  if (showSecondary && secondaryHref) {
    const altLink = document.createElement('a');
    altLink.href = secondaryHref;
    altLink.className = 'btn btn-secondary';
    altLink.textContent = secondaryLabel;
    actions.appendChild(altLink);
  }

  card.appendChild(heading);
  card.appendChild(copy);
  card.appendChild(actions);
  loadingGate.appendChild(card);
}

function subscribeAuthEvents(supabase) {
  if (authListenerAttached) return;
  authListenerAttached = true;
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      clearCachedWorkspaceProfile();
      const normalizedPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
      if (normalizedPath !== '/login') {
        window.location.replace('/login?logged_out=1');
      }
    }
  });
}

function revealWorkspace(loadingGate, appShell, user, profile) {
  initWorkspaceShell({ user, profile });
  if (loadingGate) {
    loadingGate.hidden = true;
    loadingGate.remove();
  }
  if (appShell) {
    appShell.hidden = false;
  }
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function safeRevealWorkspace(loadingGate, appShell, user, profile) {
  try {
    revealWorkspace(loadingGate, appShell, user, profile);
    return true;
  } catch (renderErr) {
    console.error('[CareerCraft] Workspace rendering failed:', {
      path: window.location.pathname,
      error: sanitizeDiagnostic(renderErr),
    });
    if (appShell) appShell.hidden = true;
    const classified = classifyRouteGuardError(
      Object.assign(new Error(renderErr && renderErr.message ? renderErr.message : 'Render error'), {
        code: 'WORKSPACE_RENDER_ERROR',
      })
    );
    renderGateError(loadingGate, classified.title, classified.message, {
      showSecondary: true,
      secondaryHref: classified.secondaryHref,
      secondaryLabel: classified.secondaryLabel,
    });
    return false;
  }
}

export async function enforceProtectedRoute() {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const loadingGate = document.getElementById('auth-loading-gate');
  const appShell = document.getElementById('protected-app-shell');

  if (appShell) appShell.hidden = true;
  if (loadingGate) {
    loadingGate.hidden = false;
    updateGateStatus(loadingGate, 'Checking your session...');
  }

  const gateController = new AbortController();
  attachGateCancelControl(loadingGate, gateController);

  const onSlowWake = (msg) => updateGateStatus(loadingGate, msg);

  try {
    const supabase = await withTimeout(
      getSupabaseClient({ signal: gateController.signal, onSlowLoad: onSlowWake }),
      72000,
      'Loading authentication configuration timed out while waiting for the backend service. Please retry.',
      gateController.signal,
      'config'
    );

    if (!supabase) {
      renderGateError(
        loadingGate,
        'Configuration Unavailable',
        'Could not load Supabase configuration from the backend service. Please retry in a few seconds.',
        { showSecondary: true, secondaryHref: '/login', secondaryLabel: 'Back to Login' }
      );
      return null;
    }

    const { data: sessionData, error: sessionError } = await withTimeout(
      supabase.auth.getSession(),
      15000,
      'Checking your local session timed out.',
      gateController.signal,
      'local_session'
    );
    const session = sessionData && sessionData.session;

    if (sessionError || !session) {
      clearCachedWorkspaceProfile();
      const nextPath = encodeURIComponent(
        `${window.location.pathname}${window.location.search}${window.location.hash || ''}`
      );
      window.location.replace(`/login?next=${nextPath}`);
      return null;
    }

    const sessionUser = session.user;
    const cachedProfile = sessionUser ? getCachedWorkspaceProfile(sessionUser.id) : null;

    // Fast path for verified returning/navigating users with warm session profile cache
    if (sessionUser && isUserEmailVerified(sessionUser) && cachedProfile) {
      subscribeAuthEvents(supabase);
      const revealed = safeRevealWorkspace(loadingGate, appShell, sessionUser, cachedProfile);
      if (!revealed) {
        return null;
      }
      recordAuthTiming(
        'route_guard_fast_ms',
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      );

      // Revalidate session + backend profile silently in background without blocking UX
      Promise.resolve()
        .then(async () => {
          const { data: userData, error: userErr } = await supabase.auth.getUser();
          const liveUser = userData && userData.user;
          if (userErr || !liveUser) {
            clearCachedWorkspaceProfile();
            await supabase.auth.signOut().catch(() => {});
            window.location.replace('/session-expired');
            return;
          }
          if (!isUserEmailVerified(liveUser)) {
            clearCachedWorkspaceProfile();
            sessionStorage.setItem('cc_pending_verification_email', liveUser.email || '');
            window.location.replace('/verify-email');
            return;
          }
          const synced = await syncUserProfile(session, liveUser, { timeoutMs: 65000 });
          if (synced && synced.errorStatus === 401) {
            clearCachedWorkspaceProfile();
            await supabase.auth.signOut().catch(() => {});
            window.location.replace('/session-expired');
            return;
          }
          if (synced && synced.errorStatus === 403 && synced.errorCode === 'email_not_verified') {
            clearCachedWorkspaceProfile();
            sessionStorage.setItem('cc_pending_verification_email', liveUser.email || '');
            window.location.replace('/verify-email');
            return;
          }
          if (synced && !synced.errorStatus && synced.id) {
            try {
              initWorkspaceShell({ user: liveUser, profile: synced });
            } catch (bgRenderErr) {
              console.warn('[CareerCraft] Non-fatal workspace header refresh issue:', sanitizeDiagnostic(bgRenderErr));
            }
          }
        })
        .catch(() => {});

      return { supabase, session, user: sessionUser, profile: cachedProfile };
    }

    updateGateStatus(loadingGate, 'Loading your workspace...');

    // Verify user state directly against Supabase Auth server + resolve profile in parallel via RLS
    const { data: userData, error: userError } = await withTimeout(
      supabase.auth.getUser(),
      20000,
      'Verifying your account with Supabase Auth timed out.',
      gateController.signal,
      'supabase_auth'
    );
    const user = userData && userData.user;

    if (userError || !user) {
      clearCachedWorkspaceProfile();
      await supabase.auth.signOut().catch(() => {});
      window.location.replace('/session-expired');
      return null;
    }

    if (!isUserEmailVerified(user)) {
      clearCachedWorkspaceProfile();
      sessionStorage.setItem('cc_pending_verification_email', user.email || '');
      window.location.replace('/verify-email');
      return null;
    }

    const profile = await withTimeout(
      fastResolveVerifiedProfile(session, user, {
        signal: gateController.signal,
        onSlowLoad: onSlowWake,
      }),
      72000,
      'Loading your workspace profile timed out. Please retry.',
      gateController.signal,
      'profile_resolution'
    );

    if (profile && profile.cancelled) {
      renderGateError(
        loadingGate,
        'Verification Cancelled',
        'Session verification was cancelled. Click Retry whenever you are ready to load your workspace.'
      );
      return null;
    }

    if (profile && profile.errorStatus === 401) {
      clearCachedWorkspaceProfile();
      await supabase.auth.signOut().catch(() => {});
      window.location.replace('/session-expired');
      return null;
    }

    if (profile && profile.errorStatus === 403 && profile.errorCode === 'email_not_verified') {
      clearCachedWorkspaceProfile();
      sessionStorage.setItem('cc_pending_verification_email', user.email || '');
      window.location.replace('/verify-email');
      return null;
    }

    if (profile && profile.errorStatus) {
      const errorTitle =
        profile.errorCode === 'schema_not_initialized'
          ? 'Database Setup Required'
          : profile.errorCode === 'supabase_key_error' || profile.errorCode === 'supabase_key_misconfigured'
            ? 'Authentication Key Configuration Issue'
            : profile.errorCode === 'profile_initialization_failed'
              ? 'Profile Initialization Issue'
              : profile.errorStatus === 403
                ? 'Account Access Restricted'
                : profile.errorStatus >= 500 || profile.errorCode === 'network_error'
                  ? 'Backend Service Unavailable'
                  : 'Profile Loading Issue';
      renderGateError(
        loadingGate,
        errorTitle,
        profile.message ||
          'We verified your identity, but could not load your workspace profile.',
        {
          showSecondary: true,
          secondaryHref: profile.errorStatus >= 500 ? '/dashboard' : '/login',
          secondaryLabel: profile.errorStatus >= 500 ? 'Return Home' : 'Back to Login',
        }
      );
      return null;
    }

    subscribeAuthEvents(supabase);
    const revealed = safeRevealWorkspace(loadingGate, appShell, user, profile);
    if (!revealed) {
      return null;
    }
    recordAuthTiming(
      'route_guard_cold_ms',
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
    );

    return { supabase, session, user, profile };
  } catch (err) {
    const classified = classifyRouteGuardError(err);
    console.error(`[CareerCraft] Route guard (${classified.category}):`, {
      path: window.location.pathname,
      error: sanitizeDiagnostic(err),
    });
    renderGateError(loadingGate, classified.title, classified.message, {
      showSecondary: true,
      secondaryHref: classified.secondaryHref,
      secondaryLabel: classified.secondaryLabel,
    });
    return null;
  }
}

export { signOutAndRedirect };
