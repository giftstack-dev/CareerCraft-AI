/**
 * CareerCraft AI — Shared UI, Navigation, Preview Tabs, and Validation Utilities
 */

export function initMobileNavigation() {
  const toggleBtn = document.getElementById('mobile-menu-toggle');
  const drawer = document.getElementById('mobile-drawer');
  if (!toggleBtn || !drawer) return;

  const closeDrawer = ({ returnFocus = false } = {}) => {
    if (!drawer.classList.contains('is-open')) return;
    toggleBtn.setAttribute('aria-expanded', 'false');
    drawer.classList.remove('is-open');
    if (returnFocus) toggleBtn.focus();
  };

  toggleBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const isExpanded = toggleBtn.getAttribute('aria-expanded') === 'true';
    toggleBtn.setAttribute('aria-expanded', String(!isExpanded));
    drawer.classList.toggle('is-open', !isExpanded);
  });

  // Close drawer when navigating via any link or CTA inside it
  drawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => closeDrawer());
  });

  // Close drawer on outside click
  document.addEventListener('click', (event) => {
    if (
      drawer.classList.contains('is-open') &&
      !drawer.contains(event.target) &&
      !toggleBtn.contains(event.target)
    ) {
      closeDrawer();
    }
  });

  // Close drawer on Escape key
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drawer.classList.contains('is-open')) {
      closeDrawer({ returnFocus: true });
    }
  });
}

export function initPreviewTabs() {
  const tablist = document.querySelector('[data-preview-tabs]');
  if (!tablist) return;

  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
  if (!tabs.length) return;

  const activateTab = (nextTab) => {
    tabs.forEach((tab) => {
      const selected = tab === nextTab;
      tab.setAttribute('aria-selected', String(selected));
      tab.classList.toggle('is-active', selected);
      tab.tabIndex = selected ? 0 : -1;
      const panelId = tab.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      if (panel) {
        panel.hidden = !selected;
      }
    });
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const nextIndex = (index + offset + tabs.length) % tabs.length;
      activateTab(tabs[nextIndex]);
      tabs[nextIndex].focus();
    });
  });
}

export function initPasswordToggles() {
  const toggleButtons = document.querySelectorAll('[data-password-toggle]');
  toggleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-password-toggle');
      const input = targetId ? document.getElementById(targetId) : null;
      if (!input) return;

      const isHidden = input.getAttribute('type') === 'password';
      input.setAttribute('type', isHidden ? 'text' : 'password');
      btn.textContent = isHidden ? 'Hide' : 'Show';
      btn.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
    });
  });
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export function showAlert(container, message, variant = 'info') {
  if (!container) return;
  container.className = `alert alert-${variant}`;
  container.textContent = message;
  container.hidden = false;
}

export function clearAlert(container) {
  if (!container) return;
  container.hidden = true;
  container.textContent = '';
}

export function setFieldError(inputEl, errorEl, message) {
  if (inputEl) {
    inputEl.setAttribute('aria-invalid', message ? 'true' : 'false');
  }
  if (errorEl) {
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initMobileNavigation();
  initPreviewTabs();
  initPasswordToggles();
});
