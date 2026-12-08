(function () {
  const layout = document.querySelector('.admin-layout, .role-layout, .notice-layout');
  const navbar = document.querySelector('.navbar');
  if (!layout || !navbar || window.mobileSidebarInitialized) return;
  window.mobileSidebarInitialized = true;

  const toggle = document.createElement('button');
  toggle.className = 'mobile-menu-toggle';
  toggle.type = 'button';
  toggle.textContent = '☰';
  toggle.setAttribute('aria-label', 'Open navigation menu');
  toggle.setAttribute('aria-expanded', 'false');

  const logo = navbar.querySelector('.logo');
  if (logo) navbar.insertBefore(toggle, logo);
  else navbar.insertBefore(toggle, navbar.firstChild);

  const backdrop = document.createElement('button');
  backdrop.className = 'mobile-sidebar-backdrop';
  backdrop.type = 'button';
  backdrop.setAttribute('aria-label', 'Close navigation menu');
  document.body.appendChild(backdrop);

  function activeSidebar() {
    return Array.from(layout.querySelectorAll('.admin-sidebar, .app-sidebar'))
      .find(function (sidebar) {
        return !sidebar.hidden;
      });
  }

  function updateToggle() {
    const sidebar = activeSidebar();
    toggle.disabled = !sidebar;
    if (sidebar && sidebar.id) toggle.setAttribute('aria-controls', sidebar.id);
    if (!sidebar) closeMenu(false);
  }

  function closeMenu(restoreFocus) {
    layout.querySelectorAll('.mobile-sidebar-open').forEach(function (sidebar) {
      sidebar.classList.remove('mobile-sidebar-open');
    });
    backdrop.classList.remove('visible');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open navigation menu');
    if (restoreFocus) toggle.focus();
  }

  function openMenu() {
    const sidebar = activeSidebar();
    if (!sidebar) return;

    document.documentElement.style.setProperty(
      '--mobile-menu-top',
      Math.round(navbar.getBoundingClientRect().bottom) + 'px'
    );
    sidebar.classList.add('mobile-sidebar-open');
    backdrop.classList.add('visible');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'Close navigation menu');
  }

  toggle.addEventListener('click', function () {
    if (toggle.getAttribute('aria-expanded') === 'true') closeMenu(true);
    else openMenu();
  });
  backdrop.addEventListener('click', function () {
    closeMenu(true);
  });
  layout.addEventListener('click', function (event) {
    const item = event.target.closest('.mobile-sidebar-open a, .mobile-sidebar-open button');
    if (item) closeMenu(false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      closeMenu(true);
    }
  });
  window.addEventListener('resize', function () {
    if (window.innerWidth > 800) closeMenu(false);
    else if (toggle.getAttribute('aria-expanded') === 'true') {
      document.documentElement.style.setProperty(
        '--mobile-menu-top',
        Math.round(navbar.getBoundingClientRect().bottom) + 'px'
      );
    }
    updateToggle();
  });

  new MutationObserver(updateToggle).observe(layout, {
    attributes: true,
    attributeFilter: ['hidden'],
    childList: true,
    subtree: true
  });
  updateToggle();
})();
