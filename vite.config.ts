import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import {defineConfig} from 'vite';
import type {Connect} from 'vite';

const frontendDir = path.resolve(__dirname, 'frontend');
const DEFAULT_DEPLOYED_BACKEND_URL = 'https://careercraft-ai-backend-1gec.onrender.com';

const CLEAN_ROUTE_MAP: Record<string, string> = {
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

const LEGACY_REDIRECT_MAP: Record<string, string> = {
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

function createCleanUrlMiddleware(baseHtmlDir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const method = (req.method || 'GET').toUpperCase();
    if ((method !== 'GET' && method !== 'HEAD') || !req.url) {
      return next();
    }

    const parsed = new URL(req.url, 'http://localhost');
    const pathname = parsed.pathname;

    // Leave API proxy, runtime config, Vite internal endpoints, and static assets untouched
    if (
      pathname.startsWith('/api/') ||
      pathname === '/runtime-config.js' ||
      pathname.startsWith('/@') ||
      pathname.startsWith('/__') ||
      pathname.startsWith('/node_modules/')
    ) {
      return next();
    }

    // 1. Legacy .html and old-slug 301 redirects (preserve query params)
    const legacyTarget = LEGACY_REDIRECT_MAP[pathname];
    if (legacyTarget) {
      res.statusCode = 301;
      res.setHeader('Location', `${legacyTarget}${parsed.search}`);
      res.end();
      return;
    }

    // 2. Trailing-slash normalization for known clean routes
    if (pathname.length > 1 && pathname.endsWith('/')) {
      const stripped = pathname.slice(0, -1);
      if (CLEAN_ROUTE_MAP[stripped]) {
        res.statusCode = 301;
        res.setHeader('Location', `${stripped}${parsed.search}`);
        res.end();
        return;
      }
    }

    // 3. Internal rewrite for clean routes
    const htmlTarget = CLEAN_ROUTE_MAP[pathname];
    if (htmlTarget) {
      req.url = `${htmlTarget}${parsed.search}`;
      return next();
    }

    // 4. Clean 404 page for unknown extensionless routes
    if (pathname !== '/' && !path.extname(pathname)) {
      const candidate = path.resolve(baseHtmlDir, `.${pathname}`);
      if (!fs.existsSync(candidate)) {
        const notFoundFile = path.resolve(baseHtmlDir, '404.html');
        if (fs.existsSync(notFoundFile)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(fs.readFileSync(notFoundFile, 'utf-8'));
          return;
        }
      }
    }

    return next();
  };
}

function getHtmlInputs() {
  if (!fs.existsSync(frontendDir)) {
    return {};
  }
  const entries: Record<string, string> = {};
  for (const file of fs.readdirSync(frontendDir)) {
    if (file.endsWith('.html')) {
      const name = file.replace(/\.html$/, '');
      entries[name] = path.resolve(frontendDir, file);
    }
  }
  return entries;
}

function getSafePublicRuntimeConfigScript(mode: string): string {
  // Reload .env if present so dev server reflects local updates without exposing secrets.
  dotenv.config({path: path.resolve(__dirname, '.env'), override: false});

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabasePublishableKey = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  const envBackendUrl = (process.env.BACKEND_API_URL || process.env.VITE_BACKEND_API_URL || '').trim();
  const cleanEnvBackendUrl = envBackendUrl.startsWith('your_') ? '' : envBackendUrl;
  const apiBaseUrl =
    cleanEnvBackendUrl || (mode === 'production' ? DEFAULT_DEPLOYED_BACKEND_URL : '');

  // Strict allowlist: NEVER include SUPABASE_SECRET_KEY, GEMINI_API_KEY, or FLASK_SECRET_KEY.
  const payload = {
    supabaseUrl: supabaseUrl.startsWith('your_') ? '' : supabaseUrl,
    supabasePublishableKey: supabasePublishableKey.startsWith('your_')
      ? ''
      : supabasePublishableKey,
    apiBaseUrl,
  };

  return `window.__CAREERCRAFT_CONFIG__ = Object.freeze(${JSON.stringify(payload)});\n`;
}

export default defineConfig(({mode}) => {
  dotenv.config({path: path.resolve(__dirname, '.env'), override: false});
  const devProxyTarget =
    (process.env.BACKEND_API_URL || '').trim() || DEFAULT_DEPLOYED_BACKEND_URL;

  return {
    root: frontendDir,
    publicDir: path.resolve(__dirname, 'public'),
    plugins: [
      {
        name: 'careercraft-clean-urls-and-runtime-config',
        configureServer(server) {
          server.middlewares.use('/runtime-config.js', (_req, res) => {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(getSafePublicRuntimeConfigScript(mode));
          });
          server.middlewares.use(createCleanUrlMiddleware(frontendDir));
        },
        configurePreviewServer(server) {
          const distDir = path.resolve(__dirname, 'dist');
          server.middlewares.use(createCleanUrlMiddleware(distDir));
        },
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.resolve(distDir, 'runtime-config.js'),
              getSafePublicRuntimeConfigScript(mode),
              'utf-8'
            );
          }
        },
      },
    ],
    build: {
      outDir: path.resolve(__dirname, 'dist'),
      emptyOutDir: true,
      rollupOptions: {
        input: getHtmlInputs(),
      },
    },
    server: {
      // Proxy /api requests in dev/AI Studio preview cleanly to the Flask backend.
      proxy: {
        '/api': {
          target: devProxyTarget,
          changeOrigin: true,
          secure: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
