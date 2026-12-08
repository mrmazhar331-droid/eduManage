(function () {
  if (!document.getElementById('school-brand-script')) {
    const script = document.createElement('script');
    script.id = 'school-brand-script';
    script.src = '/school-brand.js';
    document.head.appendChild(script);
  }

  if (!document.getElementById('mobile-sidebar-script')) {
    const script = document.createElement('script');
    script.id = 'mobile-sidebar-script';
    script.src = '/mobile-sidebar.js';
    document.head.appendChild(script);
  }

  const sidebar = document.getElementById('adminSidebar');
  if (!sidebar) return;

  const links = [
    { label: 'Overview', href: '/admin.html#overview', page: 'admin.html', tab: 'overview' },
    { label: 'Users', href: '/admin.html#users', page: 'admin.html', tab: 'users' },
    { label: 'Classes', href: '/admin.html#classes', page: 'admin.html', tab: 'classes' },
    { label: 'Subjects', href: '/admin.html#subjects', page: 'admin.html', tab: 'subjects' },
    { label: 'Timetable', href: '/timetable.html', page: 'timetable.html' },
    { label: 'Students', href: '/students.html', page: 'students.html' },
    { label: 'Notices', href: '/notices.html', page: 'notices.html' },
    { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' },
    { label: 'Exams', href: '/exams.html', page: 'exams.html' }
  ];
  const currentPage = window.location.pathname.split('/').pop() || 'admin.html';
  const currentTab = window.location.hash.slice(1) || 'overview';
  const profileActive = currentPage === 'school.html';
  const accountActive = currentPage === 'account.html';

  sidebar.innerHTML =
    '<a class="side-link school-profile-link' + (profileActive ? ' active' : '') + '" href="/school.html"' +
      (profileActive ? ' aria-current="page"' : '') + '>' +
      '<span class="school-avatar">' +
        '<img src="/api/school/logo" alt="" aria-hidden="true">' +
        '<span class="school-avatar-fallback" aria-hidden="true">SP</span>' +
      '</span>' +
      '<span class="school-profile-copy">' +
        '<span class="school-profile-label">School Profile</span>' +
        '<strong id="schoolTitle">Loading...</strong>' +
      '</span>' +
    '</a>' +
    '<a class="side-link school-profile-link account-profile-link' + (accountActive ? ' active' : '') +
      '" href="/account.html"' + (accountActive ? ' aria-current="page"' : '') + '>' +
      '<span class="school-avatar">' +
        '<img class="user-avatar-image" src="/api/profile-photo" alt="" aria-hidden="true">' +
        '<span class="school-avatar-fallback" id="adminInitials" aria-hidden="true">ME</span>' +
      '</span>' +
      '<span class="school-profile-copy">' +
        '<span class="school-profile-label">My Account</span>' +
        '<strong id="accountTitle">Loading...</strong>' +
      '</span>' +
    '</a>' +
    links.map(function (link) {
      const active = currentPage === link.page &&
        (!link.tab || currentTab === link.tab);
      return '<a class="side-link' + (active ? ' active' : '') + '"' +
        (link.tab ? ' data-tab="' + link.tab + '"' : '') + ' href="' + link.href + '"' +
        (active ? ' aria-current="page"' : '') + '>' + link.label + '</a>';
    }).join('');

  sidebar.querySelector('.school-profile-link .school-avatar img').addEventListener('error', function () {
    this.hidden = true;
  });
  const userAvatar = sidebar.querySelector('.user-avatar-image');
  userAvatar.addEventListener('error', function () {
    this.hidden = true;
  });
  userAvatar.addEventListener('load', function () {
    this.hidden = false;
  });

  fetch('/api/me').then(function (response) {
    if (!response.ok) return null;
    return response.json();
  }).then(function (data) {
    if (!data || !data.user) return;
    sidebar.querySelector('#accountTitle').textContent = data.user.full_name;
    sidebar.querySelector('#adminInitials').textContent = String(data.user.full_name || 'User')
      .trim().split(/\s+/).slice(0, 2).map(function (part) {
        return part.charAt(0);
      }).join('').toUpperCase();
  }).catch(function (err) {
    console.error('Could not load the account profile:', err);
  });
})();
