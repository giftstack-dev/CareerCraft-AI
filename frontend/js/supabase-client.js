/**
 * CareerCraft AI — Supabase Auth & Persistent Profile Client
 * Uses @supabase/supabase-js with SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.
 * Prioritizes instant /runtime-config.js + direct RLS profile resolution so login
 * and workspace navigation never block behind Render free-tier cold starts.
 */

import { createClient } from '@supabase/supabase-js';
import { apiRequest } from './api.js';
import { APP_CONFIG, isSupabasePublicConfigured, loadRuntimeConfig } from './config.js';

const WORKSPACE_PROFILE_CACHE_KEY = 'cc_workspace_profile_v1';
const PROFILE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const PROFILE_SELECT_COLS =
  'id, full_name, email, onboarding_status, onboarding_step, created_at, updated_at';

let supabaseInstance = null;
let backgroundSyncPromise = null;

export function recordAuthTiming(phase, durationMs) {
  try {
    if (typeof window === 'undefined') return;
    if (!window.__ccAuthTimings) {
      window.__ccAuthTimings = {};
    }
    window.__ccAuthTimings[phase] = Math.round(durationMs);
  } catch {
    // Non-fatal instrumentation hook
  }
}

export function getCachedWorkspaceProfile(userId) {
  if (!userId) return null;
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(WORKSPACE_PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.userId !== userId || !parsed.profile) {
      return null;
    }
    if (Date.now() - Number(parsed.cachedAt || 0) > PROFILE_CACHE_TTL_MS) {
      sessionStorage.removeItem(WORKSPACE_PROFILE_CACHE_KEY);
      return null;
    }
    return parsed.profile;
  } catch {
    return null;
  }
}

export function setCachedWorkspaceProfile(userId, profile) {
  if (!userId || !profile || profile.errorStatus) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(
      WORKSPACE_PROFILE_CACHE_KEY,
      JSON.stringify({
        userId,
        cachedAt: Date.now(),
        profile: {
          id: profile.id || userId,
          full_name: profile.full_name || '',
          email: profile.email || '',
          onboarding_status: profile.onboarding_status || 'not_started',
          onboarding_step: Number(profile.onboarding_step || 1),
        },
      })
    );
  } catch {
    // Ignore storage write failures
  }
}

export function clearCachedWorkspaceProfile() {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(WORKSPACE_PROFILE_CACHE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export async function getSupabaseClient(options = {}) {
  const { signal = null, onSlowLoad = null } = options;
  if (supabaseInstance) {
    return supabaseInstance;
  }

  await loadRuntimeConfig({ signal, onSlowLoad });

  if (!isSupabasePublicConfigured()) {
    return null;
  }

  if (!supabaseInstance) {
    supabaseInstance = createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabasePublishableKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    });
  }

  return supabaseInstance;
}

/**
 * Check server-confirmed email verification timestamps and verified OAuth identities
 * from the Supabase Auth user record.
 * Never rely on user-editable metadata fields.
 */
export function isUserEmailVerified(user) {
  if (!user || typeof user !== 'object') return false;
  if (user.email_confirmed_at || user.confirmed_at) {
    return true;
  }

  const userEmail = String(user.email || '').trim().toLowerCase();
  if (Array.isArray(user.identities)) {
    return user.identities.some((ident) => {
      if (!ident || typeof ident !== 'object') return false;
      const provider = String(ident.provider || '').trim().toLowerCase();
      const identData =
        ident.identity_data && typeof ident.identity_data === 'object' ? ident.identity_data : {};
      const identEmail = String(identData.email || ident.email || '').trim().toLowerCase();
      return (
        provider === 'google' &&
        identData.email_verified === true &&
        (!userEmail || !identEmail || identEmail === userEmail)
      );
    });
  }

  return false;
}

/**
 * Non-blocking background sync with Flask /api/auth/me to warm up Render and refresh cached profile.
 */
export function warmUpBackendAndSync(session) {
  if (!session || !session.access_token || !session.user) {
    return Promise.resolve(null);
  }
  if (backgroundSyncPromise) {
    return backgroundSyncPromise;
  }

  const userId = session.user.id;
  backgroundSyncPromise = apiRequest('/api/auth/me', {
    method: 'GET',
    timeoutMs: 65000,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
  })
    .then((apiRes) => {
      if (apiRes && apiRes.success && apiRes.data && apiRes.data.profile) {
        setCachedWorkspaceProfile(userId, apiRes.data.profile);
        return apiRes.data.profile;
      }
      if (apiRes && apiRes.status === 401) {
        clearCachedWorkspaceProfile();
        return { errorStatus: 401, errorCode: (apiRes.error && apiRes.error.code) || 'invalid_session' };
      }
      if (apiRes && apiRes.status === 403 && apiRes.error && apiRes.error.code === 'email_not_verified') {
        clearCachedWorkspaceProfile();
        return { errorStatus: 403, errorCode: 'email_not_verified' };
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      backgroundSyncPromise = null;
    });

  return backgroundSyncPromise;
}

/**
 * Resolves a verified user's profile quickly via:
 *   1. Short-lived sessionStorage cache (0ms)
 *   2. Direct RLS-protected query/insert on Supabase `public.profiles` (~120–300ms)
 *   3. Fallback to Flask `/api/auth/me` only if direct Supabase RLS access fails
 * Always triggers a background Render warm-up/sync without blocking interactive navigation.
 */
export async function fastResolveVerifiedProfile(session, user, options = {}) {
  if (!session || !user) {
    return { errorStatus: 401, errorCode: 'missing_session', message: 'No active session found.' };
  }

  const { forceRefresh = false, skipBackgroundWarmup = false, signal = null, onSlowLoad = null } = options;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (!forceRefresh) {
    const cached = getCachedWorkspaceProfile(user.id);
    if (cached) {
      recordAuthTiming(
        'profile_resolve_ms',
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      );
      if (!skipBackgroundWarmup) {
        warmUpBackendAndSync(session);
      }
      return cached;
    }
  }

  try {
    const supabase = await getSupabaseClient({ signal });
    if (supabase) {
      const { data: existing, error: selectErr } = await supabase
        .from('profiles')
        .select(PROFILE_SELECT_COLS)
        .eq('id', user.id)
        .maybeSingle();

      if (selectErr && String(selectErr.code || '') === 'PGRST205') {
        return {
          errorStatus: 503,
          errorCode: 'schema_not_initialized',
          message:
            'The Supabase database tables have not been initialized yet. Execute the SQL schema and migrations in Supabase before signing in.',
        };
      }

      if (!selectErr && existing) {
        setCachedWorkspaceProfile(user.id, existing);
        recordAuthTiming(
          'profile_resolve_ms',
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
        );
        if (!skipBackgroundWarmup) {
          warmUpBackendAndSync(session);
        }
        return existing;
      }

      // If DB trigger row wasn't created yet, initialize directly under strict own-user RLS
      if (!selectErr && !existing) {
        const metaObj = user['user_metadata'] || {};
        const fallbackName = String(metaObj.full_name || metaObj.name || '').trim().slice(0, 140);
        const { data: inserted, error: insertErr } = await supabase
          .from('profiles')
          .insert({
            id: user.id,
            email: String(user.email || '').trim().slice(0, 255),
            full_name: fallbackName,
            onboarding_status: 'not_started',
            onboarding_step: 1,
          })
          .select(PROFILE_SELECT_COLS)
          .maybeSingle();

        if (!insertErr && inserted) {
          setCachedWorkspaceProfile(user.id, inserted);
          recordAuthTiming(
            'profile_resolve_ms',
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
          );
          if (!skipBackgroundWarmup) {
            warmUpBackendAndSync(session);
          }
          return inserted;
        }

        // Handle rare race conflict (23505) cleanly by re-reading
        if (insertErr && String(insertErr.code || '') === '23505') {
          const { data: raced } = await supabase
            .from('profiles')
            .select(PROFILE_SELECT_COLS)
            .eq('id', user.id)
            .maybeSingle();
          if (raced) {
            setCachedWorkspaceProfile(user.id, raced);
            if (!skipBackgroundWarmup) {
              warmUpBackendAndSync(session);
            }
            return raced;
          }
        }
      }
    }
  } catch {
    // Fall back cleanly to authoritative Flask endpoint below
  }

  return syncUserProfile(session, user, { signal, onSlowLoad });
}

/**
 * Verifies session against Flask /api/auth/me and initializes user profile.
 * Strictly distinguishes unverified accounts (403 email_not_verified), invalid sessions (401),
 * cancellations, and backend/SDK/database availability errors (503).
 */
export async function syncUserProfile(session, user, options = {}) {
  if (!session || !user) {
    return { errorStatus: 401, errorCode: 'missing_session', message: 'No active session found.' };
  }

  const { signal = null, onSlowLoad = null, timeoutMs = 70000 } = options;

  const apiRes = await apiRequest('/api/auth/me', {
    method: 'GET',
    timeoutMs,
    signal,
    onSlowRequest: onSlowLoad,
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
  });

  if (apiRes.cancelled) {
    return {
      errorStatus: 0,
      cancelled: true,
      errorCode: 'cancelled',
      message: apiRes.message || 'Verification cancelled.',
    };
  }

  if (apiRes.success && apiRes.data && apiRes.data.profile) {
    setCachedWorkspaceProfile(user.id, apiRes.data.profile);
    return apiRes.data.profile;
  }

  const errorCode = (apiRes.error && apiRes.error.code) || '';

  if (apiRes.status === 401) {
    clearCachedWorkspaceProfile();
    return {
      errorStatus: 401,
      errorCode: errorCode || 'invalid_session',
      message: apiRes.message || 'Your session is invalid or has expired. Please sign in again.',
    };
  }

  if (apiRes.status === 403) {
    if (errorCode === 'email_not_verified') {
      clearCachedWorkspaceProfile();
    }
    return {
      errorStatus: 403,
      errorCode: errorCode || 'forbidden',
      message: apiRes.message || 'Access denied for this account.',
    };
  }

  // Read-only RLS profile lookup ONLY if the backend was unreachable (status 0)
  if (apiRes.status === 0 && !(signal && signal.aborted)) {
    try {
      const supabase = await getSupabaseClient({ signal });
      if (supabase) {
        const { data: existing, error: selectErr } = await supabase
          .from('profiles')
          .select(PROFILE_SELECT_COLS)
          .eq('id', user.id)
          .maybeSingle();

        if (!selectErr && existing) {
          setCachedWorkspaceProfile(user.id, existing);
          return existing;
        }
        if (selectErr && String(selectErr.code || '') === 'PGRST205') {
          return {
            errorStatus: 503,
            errorCode: 'schema_not_initialized',
            message:
              'The Supabase database tables have not been initialized yet. Execute the SQL schema and migrations in Supabase before signing in.',
          };
        }
        if (selectErr) {
          console.warn('[CareerCraft] Direct Supabase profile fallback failed:', selectErr.code || 'unknown_error');
        }
      }
    } catch {
      // Fall through to structured backend unavailable response below
    }
  }

  return {
    errorStatus: apiRes.status || 503,
    errorCode: errorCode || 'backend_unavailable',
    message:
      apiRes.message ||
      'Unable to initialize or load your profile from the CareerCraft AI backend. Please retry shortly.',
  };
}

export async function signOutAndRedirect(redirectUrl = '/login.html?logged_out=1') {
  clearCachedWorkspaceProfile();
  try {
    const supabase = await getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
  } catch {
    // Proceed to clear local client state and redirect
  }
  sessionStorage.removeItem('cc_pending_verification_email');
  window.location.replace(redirectUrl);
}
