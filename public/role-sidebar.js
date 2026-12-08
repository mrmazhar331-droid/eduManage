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

  const sidebar = document.getElementById('roleSidebar');
  if (!sidebar) return;

  const menus = {
    teacher: {
      home: 'teacher.html',
      items: [
        { label: 'Dashboard', href: '/teacher.html', page: 'teacher.html' },
        { label: 'Attendance', href: '/attendance.html', page: 'attendance.html' },
        { label: 'Marks', href: '/marks.html', page: 'marks.html' },
        { label: 'Homework', href: '/homework.html', page: 'homework.html' },
        { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' },
        { label: 'Notices', href: '/notices.html', page: 'notices.html' }
      ]
    },
    principal: {
      home: 'principal.html',
      items: [
        { label: 'Overview', tab: 'overview' },
        { label: 'Attendance', tab: 'attendance' },
        { label: 'Teachers', tab: 'teachers' },
        { label: 'Fees', tab: 'fees' },
        { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' },
        { label: 'Notices', href: '/notices.html', page: 'notices.html' }
      ]
    },
    accountant: {
      home: 'accountant.html',
      items: [
        { label: 'Overview', tab: 'overview' },
        { label: 'Fee Structure', tab: 'structure' },
        { label: 'Vouchers', tab: 'vouchers' },
        { label: 'Defaulters', tab: 'defaulters' },
        { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' },
        { label: 'Notices', href: '/notices.html', page: 'notices.html' }
      ]
    },
    parent: {
      home: 'parent.html',
      items: [
        { label: 'Dashboard', href: '/parent.html', page: 'parent.html', defaultPage: true },
        { label: 'Attendance', href: '/parent.html#parentAttendance', page: 'parent.html', hash: 'parentAttendance' },
        { label: 'Fees', href: '/parent.html#parentFees', page: 'parent.html', hash: 'parentFees' },
        { label: 'Exam Results', href: '/parent.html#parentResults', page: 'parent.html', hash: 'parentResults' },
        { label: 'Homework', href: '/parent.html#parentHomework', page: 'parent.html', hash: 'parentHomework' },
        { label: 'Timetable', href: '/parent.html#parentTimetable', page: 'parent.html', hash: 'parentTimetable' },
        { label: 'Complaints', href: '/parent.html#parentComplaints', page: 'parent.html', hash: 'parentComplaints' },
        { label: 'Notices', href: '/notices.html', page: 'notices.html' }
      ]
    },
    admin: {
      home: 'admin.html',
      items: [
        { label: 'Dashboard', href: '/admin.html', page: 'admin.html' },
        { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' }
      ]
    }
  };

  function initials(name) {
    return String(name || 'User').trim().split(/\s+/).slice(0, 2)
      .map(function (part) { return part.charAt(0); }).join('').toUpperCase();
  }

  function updateProfile(user, schoolName) {
    const initialsLabel = sidebar.querySelector('#roleInitials');
    const schoolLabel = sidebar.querySelector('.school-profile-copy strong');
    if (!initialsLabel || !schoolLabel) return;

    initialsLabel.textContent = initials(user && user.full_name);
    schoolLabel.textContent = (user && user.full_name) || schoolName || 'Account';
  }

  function render(role) {
    const menu = menus[role];
    if (!menu) return;

    const currentPage = window.location.pathname.split('/').pop() || menu.home;
    const currentTab = window.location.hash.slice(1) || 'overview';
    const profileActive = currentPage === 'account.html';
    const items = (role === 'principal' || role === 'accountant') && currentPage !== menu.home
      ? [
          { label: 'Dashboard', href: '/' + menu.home, page: menu.home },
          { label: 'Complaints', href: '/complaints.html', page: 'complaints.html' },
          { label: 'Notices', href: '/notices.html', page: 'notices.html' }
        ]
      : menu.items;

    sidebar.innerHTML =
      '<a class="side-link school-profile-link' + (profileActive ? ' active' : '') + '" href="/account.html"' +
        (profileActive ? ' aria-current="page"' : '') + '>' +
        '<span class="school-avatar">' +
          '<img class="user-avatar-image" src="/api/profile-photo" alt="" aria-hidden="true">' +
          '<span class="school-avatar-fallback" id="roleInitials">ME</span>' +
        '</span>' +
        '<span class="school-profile-copy">' +
          '<span class="school-profile-label">My Account</span>' +
          '<strong>Loading...</strong>' +
        '</span>' +
      '</a>' +
      items.map(function (item) {
        const active = item.tab
          ? currentPage === menu.home && currentTab === item.tab
          : currentPage === item.page &&
            (item.hash ? currentTab === item.hash : (!item.defaultPage || !window.location.hash));
        if (item.tab) {
          return '<button class="tab-btn' + (active ? ' active' : '') + '" type="button" data-tab="' +
            item.tab + '"' + (active ? ' aria-current="page"' : '') + '>' + item.label + '</button>';
        }
        return '<a class="side-link' + (active ? ' active' : '') + '" href="' + item.href + '"' +
          (active ? ' aria-current="page"' : '') + '>' + item.label + '</a>';
      }).join('');

    const avatar = sidebar.querySelector('.user-avatar-image');
    avatar.addEventListener('error', function () {
      this.hidden = true;
    });
    avatar.addEventListener('load', function () {
      this.hidden = false;
    });
    updateProfile(null);
    sidebar.hidden = false;
  }

  sidebar.addEventListener('click', function (event) {
    const button = event.target.closest('.tab-btn[data-tab]');
    if (!button) return;
    sidebar.querySelectorAll('.tab-btn[data-tab]').forEach(function (item) {
      item.removeAttribute('aria-current');
    });
    button.setAttribute('aria-current', 'page');
  });

  const declaredRole = sidebar.dataset.role;
  if (declaredRole) render(declaredRole);

  fetch('/api/me').then(function (response) {
    if (!response.ok) return null;
    return response.json();
  }).then(function (data) {
    if (!data || !data.user) return;
    if (!declaredRole) render(data.user.role);
    updateProfile(data.user, data.school_name);
  });
})();
