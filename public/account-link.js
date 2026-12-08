// Adds a "Password" link next to the Logout button
(function () {
  var logout = document.getElementById('logoutBtn');
  if (!logout || !logout.parentNode) return;

  var link = document.createElement('a');
  link.href = '/account.html';
  link.textContent = 'Password';
  link.style.cssText = 'color:#dbe4f0;text-decoration:none;font-size:15px;';
  link.addEventListener('mouseover', function () { link.style.color = '#c9a227'; });
  link.addEventListener('mouseout', function () { link.style.color = '#dbe4f0'; });

  logout.parentNode.insertBefore(link, logout);
})();