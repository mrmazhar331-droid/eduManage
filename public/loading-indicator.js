(function () {
  const indicator = document.createElement('div');
  indicator.className = 'page-loading-indicator is-loading';
  indicator.setAttribute('aria-hidden', 'true');
  document.documentElement.appendChild(indicator);

  function finishLoading() {
    indicator.classList.remove('is-loading');
    indicator.classList.add('is-done');
    window.setTimeout(function () {
      indicator.remove();
    }, 250);
  }

  if (document.readyState === 'complete') {
    finishLoading();
  } else {
    window.addEventListener('load', finishLoading, { once: true });
  }
})();
