(function () {
  const brand = document.querySelector('.navbar .logo');
  if (!brand || brand.querySelector('.school-brand-logo')) return;

  const mark = brand.querySelector('.logo-mark');
  const word = brand.querySelector('.logo-word');
  const platformBrand = document.createElement('span');
  platformBrand.className = 'platform-brand';
  if (mark) platformBrand.appendChild(mark);
  if (word) platformBrand.appendChild(word);

  const image = document.createElement('img');
  image.className = 'school-brand-logo';
  image.alt = '';
  image.setAttribute('aria-hidden', 'true');
  image.hidden = true;

  image.addEventListener('load', function () {
    if (!this.naturalWidth) return;
    this.hidden = false;
  });
  image.addEventListener('error', function () {
    this.remove();
  });

  brand.insertBefore(image, brand.firstChild);
  brand.appendChild(platformBrand);

  function refreshLogo() {
    image.hidden = true;
    image.src = '/api/school/logo?t=' + Date.now();
  }

  window.addEventListener('school-logo-updated', refreshLogo);
  refreshLogo();
})();
