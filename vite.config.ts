import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import {defineConfig} from 'vite';
import type {Connect} from 'vite';

const frontendDir = path.resolve(__dirname, 'frontend');
const DEFAULT_DEPLOYED_BACKEND_URL = 'https://careercraft-ai-backend-1gec.onrender.com';

// Canonical clean routes mapped to their source HTML entrypoints inside frontend/
const CLEAN_ROUTE_MAP: Record<string, string> = {
  '/features': '/features.html',
  '/how-it-works': '/how-it-works.html',
  '/about': '/about.html',
  '/contact': '/contact.html',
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

// Source HTML filename -> directory output inside dist/ (excluding index.html and 404.html at dist root)
const SOURCE_HTML_TO_DIR_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(CLEAN_ROUTE_MAP).map(([cleanRoute, sourceHtml]) => [
    sourceHtml.replace(/^\//, ''),
    `${cleanRoute.replace(/^\//, '')}/index.html`,
  ])
);

// Temporary 302 redirects from legacy .html URLs and old route slugs to canonical clean directory URLs
const LEGACY_REDIRECT_MAP: Record<string, string> = {
  '/index.html': '/',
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

function isPassthroughPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/runtime-config.js' ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/@') ||
    pathname.startsWith('/__') ||
    pathname.startsWith('/node_modules/')
  );
}

function send404Html(res: import('http').ServerResponse, baseHtmlDir: string): boolean {
  const notFoundFile = path.resolve(baseHtmlDir, '404.html');
  if (fs.existsSync(notFoundFile)) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(notFoundFile, 'utf-8'));
    return true;
  }
  return false;
}

function createDevCleanUrlMiddleware(baseHtmlDir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const method = (req.method || 'GET').toUpperCase();
    if ((method !== 'GET' && method !== 'HEAD') || !req.url) {
      return next();
    }

    const parsed = new URL(req.url, 'http://localhost');
    const pathname = parsed.pathname;

    if (isPassthroughPath(pathname)) {
      return next();
    }

    const normalizedForLegacy = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const legacyTarget = LEGACY_REDIRECT_MAP[pathname] || LEGACY_REDIRECT_MAP[normalizedForLegacy];
    if (legacyTarget) {
      res.statusCode = 302;
      res.setHeader('Location', `${legacyTarget}${parsed.search}`);
      res.end();
      return;
    }

    // Internal rewrite in dev for clean routes (supports both /route and /route/ without redirect loops)
    const cleanKey = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const htmlTarget = CLEAN_ROUTE_MAP[cleanKey];
    if (htmlTarget) {
      req.url = `${htmlTarget}${parsed.search}`;
      return next();
    }

    if (pathname !== '/' && !path.extname(pathname)) {
      const candidate = path.resolve(baseHtmlDir, `.${pathname}`);
      if (!fs.existsSync(candidate) && send404Html(res, baseHtmlDir)) {
        return;
      }
    }

    return next();
  };
}

function createPreviewCleanUrlMiddleware(distDir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const method = (req.method || 'GET').toUpperCase();
    if ((method !== 'GET' && method !== 'HEAD') || !req.url) {
      return next();
    }

    const parsed = new URL(req.url, 'http://localhost');
    const pathname = parsed.pathname;

    if (isPassthroughPath(pathname)) {
      return next();
    }

    // 1. Emulate Netlify temporary 302 redirects for legacy .html and old-slug URLs
    const normalizedForLegacy = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const legacyTarget = LEGACY_REDIRECT_MAP[pathname] || LEGACY_REDIRECT_MAP[normalizedForLegacy];
    if (legacyTarget) {
      res.statusCode = 302;
      res.setHeader('Location', `${legacyTarget}${parsed.search}`);
      res.end();
      return;
    }

    // 2. Serve root / directly from dist/index.html
    if (pathname === '/') {
      req.url = `/index.html${parsed.search}`;
      return next();
    }

    // 3. Emulate Netlify Pretty URLs for directory-based index.html routes
    const cleanKey = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    if (CLEAN_ROUTE_MAP[cleanKey]) {
      const dirIndexPath = path.resolve(distDir, `${cleanKey.replace(/^\//, '')}/index.html`);
      if (fs.existsSync(dirIndexPath)) {
        if (!pathname.endsWith('/')) {
          res.statusCode = 301;
          res.setHeader('Location', `${cleanKey}/${parsed.search}`);
          res.end();
          return;
        }
        req.url = `${cleanKey}/index.html${parsed.search}`;
        return next();
      }
    }

    // 4. Clean 404 page for unknown paths or missing static files
    const candidate = path.resolve(distDir, `.${pathname}`);
    if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
      if (send404Html(res, distDir)) {
        return;
      }
    }

    return next();
  };
}

function convertDistHtmlToCleanDirectories(distDir: string): void {
  if (!fs.existsSync(distDir)) return;

  for (const [sourceFile, targetRelativePath] of Object.entries(SOURCE_HTML_TO_DIR_MAP)) {
    const sourcePath = path.resolve(distDir, sourceFile);
    const targetPath = path.resolve(distDir, targetRelativePath);
    if (!fs.existsSync(sourcePath)) continue;

    fs.mkdirSync(path.dirname(targetPath), {recursive: true});
    const htmlContent = fs.readFileSync(sourcePath, 'utf-8');
    fs.writeFileSync(targetPath, htmlContent, 'utf-8');
    fs.unlinkSync(sourcePath);
  }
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
          server.middlewares.use(createDevCleanUrlMiddleware(frontendDir));
        },
        configurePreviewServer(server) {
          const distDir = path.resolve(__dirname, 'dist');
          server.middlewares.use(createPreviewCleanUrlMiddleware(distDir));
        },
        transformIndexHtml: {
          order: 'post' as const,
          handler(html: string): string {
            const matches = html.match(/<link\b[^>]*rel=["']stylesheet["'][^>]*>\s*/gi) || [];
            const bundled = matches.filter((tag) => /href=["'][^"']*\/assets\/[^"']+\.css["']/i.test(tag));
            if (bundled.length <= 1) return html;
            const rank = (tag: string): number => {
              if (/assets\/aa-base-/i.test(tag)) return 0;
              if (/assets\/zz-responsive-/i.test(tag)) return 2;
              return 1;
            };
            const sorted = [...bundled].sort((a, b) => rank(a) - rank(b));
            let idx = 0;
            return html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>\s*/gi, (tag) => {
              if (/href=["'][^"']*\/assets\/[^"']+\.css["']/i.test(tag)) {
                return sorted[idx++];
              }
              return tag;
            });
          },
        },
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          if (fs.existsSync(distDir)) {
            convertDistHtmlToCleanDirectories(distDir);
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
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (normalized.endsWith('/frontend/css/responsive.css')) {
              return 'zz-responsive';
            }
            if (
              normalized.endsWith('/frontend/css/variables.css') ||
              normalized.endsWith('/frontend/css/global.css') ||
              normalized.endsWith('/frontend/css/components.css')
            ) {
              return 'aa-base';
            }
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': {
          target: devProxyTarget,
          changeOrigin: true,
          secure: true,
        },
      },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
