// @ts-nocheck
export async function load(url, context, nextLoad) {
  if (url.endsWith('/frontend/js/supabase-client.js')) {
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        const m = () => globalThis.__CC_TEST_SUPA__ || {};
        export const clearCachedWorkspaceProfile = (...a) => m().clearCachedWorkspaceProfile?.(...a);
        export const fastResolveVerifiedProfile = (...a) => m().fastResolveVerifiedProfile?.(...a);
        export const getCachedWorkspaceProfile = (...a) => m().getCachedWorkspaceProfile?.(...a);
        export const setCachedWorkspaceProfile = (...a) => m().setCachedWorkspaceProfile?.(...a);
        export const getSupabaseClient = (...a) => m().getSupabaseClient?.(...a);
        export const isUserEmailVerified = (...a) => (m().isUserEmailVerified ? m().isUserEmailVerified(...a) : true);
        export const recordAuthTiming = (...a) => m().recordAuthTiming?.(...a);
        export const signOutAndRedirect = (...a) => m().signOutAndRedirect?.(...a);
        export const syncUserProfile = (...a) => m().syncUserProfile?.(...a);
      `,
    };
  }
  if (url.endsWith('/frontend/js/route-guard.js') && url.includes('?studio_mock=1')) {
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export const enforceProtectedRoute = (...a) => globalThis.__CC_TEST_GUARD__?.enforceProtectedRoute(...a);
        export const signOutAndRedirect = (...a) => globalThis.__CC_TEST_GUARD__?.signOutAndRedirect?.(...a);
      `,
    };
  }
  return nextLoad(url, context);
}

export async function resolve(specifier, context, nextResolve) {
  if (
    specifier === './route-guard.js' &&
    context.parentURL &&
    context.parentURL.includes('/frontend/js/application-studio.js')
  ) {
    const resolved = new URL('./route-guard.js?studio_mock=1', context.parentURL).href;
    return { url: resolved, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
