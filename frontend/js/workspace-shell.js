/**
 * CareerCraft AI — Consolidated 6-Item Workspace Sidebar, Topbar & Mobile Navigation
 */

import { signOutAndRedirect } from './supabase-client.js';

const NAV_ITEMS = [
  {
    href: '/dashboard',
    label: 'Home',
    matchPaths: ['/dashboard', '/dashboard.html', '/'],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  },
  {
    href: '/applications',
    label: 'Applications',
    matchPaths: [
      '/applications',
      '/applications/new',
      '/job-analyzer',
      '/applications.html',
      '/application-studio.html',
      '/job-analyzer.html',
    ],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  },
  {
    href: '/profile',
    label: 'My Profile',
    matchPaths: ['/profile', '/my-cvs', '/profile.html', '/cv-upload.html'],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  },
  {
    href: '/documents',
    label: 'Documents',
    matchPaths: ['/documents', '/documents.html'],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  },
  {
    href: '/interviews',
    label: 'Interviews',
    matchPaths: ['/interviews', '/interview-prep.html'],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  },
  {
    href: '/settings',
    label: 'Settings',
    matchPaths: ['/settings', '/settings.html'],
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.74 0-1.25.4-1.51 1z"/></svg>',
  },
];

const BRAND_MARK_SVG = `
  <svg viewBox="0 0 40 40" width="28" height="28" fill="none" aria-hidden="true">
    <rect width="40" height="40" rx="10" fill="#1E293B" />
    <path d="M12 10.5C12 9.67157 12.6716 9 13.5 9H22.25L28 14.75V29.5C28 30.3284 27.3284 31 26.5 31H13.5C12.6716 31 12 30.3284 12 29.5V10.5Z" stroke="#F8FAFC" stroke-width="1.75" stroke-linejoin="round" />
    <path d="M22 9V15H28" stroke="#94A3B8" stroke-width="1.5" stroke-linejoin="round" />
    <path d="M15.5 23.5L18.5 26L24.5 19" stroke="#2563EB" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
`;

const LOGOUT_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>';

function ensureTopbarLeftGroup(topbar) {
  if (!topbar) return null;

  // Reuse an existing .workspace-topbar-left wrapper if present
  const directExisting = Array.from(topbar.children || []).find(
    (child) => child.classList && child.classList.contains('workspace-topbar-left')
  );
  let leftGroup = directExisting || topbar.querySelector('.workspace-topbar-left');
  if (leftGroup) {
    return leftGroup;
  }

  const titleEl = topbar.querySelector('.workspace-page-title');
  if (titleEl) {
    // Direct child of topbar: wrap cleanly without altering sibling order
    if (titleEl.parentNode === topbar) {
      leftGroup = document.createElement('div');
      leftGroup.className = 'workspace-topbar-left';
      topbar.insertBefore(leftGroup, titleEl);
      leftGroup.appendChild(titleEl);
      return leftGroup;
    }

    // Nested title inside another container: locate direct-child ancestor inside topbar
    let topbarChild = titleEl.parentNode;
    while (topbarChild && topbarChild.parentNode !== topbar) {
      topbarChild = topbarChild.parentNode;
    }

    if (
      topbarChild &&
      topbarChild.parentNode === topbar &&
      topbarChild.nodeType === 1 &&
      !topbarChild.classList.contains('workspace-user-bar')
    ) {
      // Reuse existing direct-child title container to preserve sibling controls (e.g. #studio-save-status)
      topbarChild.classList.add('workspace-topbar-left');
      return topbarChild;
    }

    if (topbarChild && topbarChild.parentNode === topbar) {
      leftGroup = document.createElement('div');
      leftGroup.className = 'workspace-topbar-left';
      topbar.insertBefore(leftGroup, topbarChild);
      return leftGroup;
    }
  }

  // Missing title or non-standard structure: create leftGroup safely before .workspace-user-bar
  leftGroup = document.createElement('div');
  leftGroup.className = 'workspace-topbar-left';
  const userBar = Array.from(topbar.children || []).find(
    (child) => child.classList && child.classList.contains('workspace-user-bar')
  );
  if (userBar && userBar.parentNode === topbar) {
    topbar.insertBefore(leftGroup, userBar);
  } else {
    topbar.prepend(leftGroup);
  }
  return leftGroup;
}

export function initWorkspaceShell({ user, profile } = {}) {
  const sidebar = document.querySelector('.workspace-sidebar');
  const currentPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/';

  if (sidebar) {
    sidebar.id = sidebar.id || 'workspace-sidebar';
    sidebar.innerHTML = '';

    const topSection = document.createElement('div');

    const drawerHeader = document.createElement('div');
    drawerHeader.className = 'workspace-drawer-header';

    const brand = document.createElement('a');
    brand.href = '/dashboard';
    brand.className = 'sidebar-brand';
    brand.innerHTML = `${BRAND_MARK_SVG}<span>CareerCraft AI</span>`;
    drawerHeader.appendChild(brand);

    const drawerCloseBtn = document.createElement('button');
    drawerCloseBtn.id = 'workspace-drawer-close-btn';
    drawerCloseBtn.type = 'button';
    drawerCloseBtn.className = 'workspace-drawer-close';
    drawerCloseBtn.setAttribute('aria-label', 'Close workspace navigation');
    drawerCloseBtn.textContent = '×';
    drawerHeader.appendChild(drawerCloseBtn);

    topSection.appendChild(drawerHeader);

    const nav = document.createElement('nav');
    nav.className = 'sidebar-nav';
    nav.setAttribute('aria-label', 'Workspace navigation');

    NAV_ITEMS.forEach((item) => {
      const link = document.createElement('a');
      link.href = item.href;
      link.className = 'sidebar-link';
      if (item.matchPaths.includes(currentPath)) {
        link.setAttribute('aria-current', 'page');
      }
      link.innerHTML = `${item.icon}<span></span>`;
      link.querySelector('span').textContent = item.label;
      nav.appendChild(link);
    });

    topSection.appendChild(nav);
    sidebar.appendChild(topSection);

    const footer = document.createElement('div');
    footer.className = 'sidebar-footer';
    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'sidebar-logout-btn';
    logoutBtn.setAttribute('data-logout-btn', 'true');
    logoutBtn.innerHTML = `${LOGOUT_ICON}<span>Logout</span>`;
    footer.appendChild(logoutBtn);
    sidebar.appendChild(footer);
  }

  // Ensure mobile sidebar drawer toggle exists inside topbar cleanly & idempotently
  const topbar = document.querySelector('.workspace-topbar');
  if (topbar && sidebar) {
    const leftGroup = ensureTopbarLeftGroup(topbar);

    let toggleBtn =
      (leftGroup && leftGroup.querySelector('#workspace-mobile-nav-btn')) ||
      document.getElementById('workspace-mobile-nav-btn');

    if (!toggleBtn) {
      toggleBtn = document.createElement('button');
      toggleBtn.id = 'workspace-mobile-nav-btn';
      toggleBtn.type = 'button';
      toggleBtn.className = 'workspace-mobile-toggle';
      toggleBtn.setAttribute('aria-label', 'Open workspace navigation');
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.setAttribute('aria-controls', sidebar.id);
      toggleBtn.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';
    } else {
      toggleBtn.setAttribute('aria-controls', sidebar.id);
    }

    if (leftGroup && toggleBtn.parentNode !== leftGroup) {
      leftGroup.prepend(toggleBtn);
    }

    let backdrop = document.getElementById('workspace-sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'workspace-sidebar-backdrop';
      backdrop.className = 'workspace-sidebar-backdrop';
      backdrop.hidden = true;
      document.body.appendChild(backdrop);
    }

    const setDrawerState = (open, { returnFocus = false, moveFocusIn = false } = {}) => {
      const liveSidebar = document.getElementById(sidebar.id) || sidebar;
      const liveBackdrop = document.getElementById('workspace-sidebar-backdrop') || backdrop;
      const liveToggle = document.getElementById('workspace-mobile-nav-btn') || toggleBtn;
      if (liveSidebar) liveSidebar.classList.toggle('is-open', open);
      if (liveBackdrop) liveBackdrop.hidden = !open;
      if (liveToggle) liveToggle.setAttribute('aria-expanded', String(open));
      if (document.body) {
        document.body.classList.toggle('cc-drawer-open', open);
      }
      if (open && moveFocusIn && liveSidebar) {
        const focusTarget =
          liveSidebar.querySelector('#workspace-drawer-close-btn') ||
          liveSidebar.querySelector('a.sidebar-link');
        if (focusTarget && typeof focusTarget.focus === 'function') {
          focusTarget.focus();
        }
      } else if (!open && returnFocus && liveToggle && typeof liveToggle.focus === 'function') {
        liveToggle.focus();
      }
    };

    const closeDrawer = (opts = {}) => setDrawerState(false, opts);

    if (toggleBtn.dataset.bound !== '1') {
      toggleBtn.dataset.bound = '1';
      toggleBtn.addEventListener('click', () => {
        const liveSidebar = document.getElementById(sidebar.id) || sidebar;
        const open = !liveSidebar.classList.contains('is-open');
        setDrawerState(open, { moveFocusIn: open, returnFocus: !open });
      });
    }

    const closeBtn = sidebar.querySelector('#workspace-drawer-close-btn');
    if (closeBtn && closeBtn.dataset.bound !== '1') {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', () => closeDrawer({ returnFocus: true }));
    }

    sidebar.querySelectorAll('a').forEach((link) => {
      if (link.dataset.drawerBound === '1') return;
      link.dataset.drawerBound = '1';
      link.addEventListener('click', () => closeDrawer());
    });

    if (backdrop.dataset.bound !== '1') {
      backdrop.dataset.bound = '1';
      backdrop.addEventListener('click', () => closeDrawer({ returnFocus: true }));
    }

    if (document.documentElement.dataset.ccDrawerEscBound !== '1') {
      document.documentElement.dataset.ccDrawerEscBound = '1';
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const liveSidebar = document.querySelector('.workspace-sidebar');
        if (liveSidebar && liveSidebar.classList.contains('is-open')) {
          closeDrawer({ returnFocus: true });
        }
      });
    }

    if (document.documentElement.dataset.ccDrawerResizeBound !== '1') {
      document.documentElement.dataset.ccDrawerResizeBound = '1';
      window.addEventListener(
        'resize',
        () => {
          const liveSidebar = document.querySelector('.workspace-sidebar');
          if (!liveSidebar || !liveSidebar.classList.contains('is-open')) return;
          if (window.innerWidth > 1024) {
            closeDrawer();
          }
        },
        { passive: true }
      );
    }
  }

  // Update header user label
  const headerName = document.getElementById('header-user-name');
  if (headerName && user) {
    const meta = user['user_metadata'] || {};
    const fullName = (profile && profile.full_name) || meta.full_name || meta.name || '';
    const label = fullName || user.email || 'Account';
    headerName.textContent = label;
    headerName.title = label;
  }

  // Wire all logout buttons cleanly without duplicate listeners
  document.querySelectorAll('[data-logout-btn]').forEach((btn) => {
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await signOutAndRedirect('/login?logged_out=1');
    });
  });
}
