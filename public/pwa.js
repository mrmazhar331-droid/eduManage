(function () {
  var deferredPrompt = null;
  var isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  var isStandalone = window.matchMedia
    ? window.matchMedia('(display-mode: standalone)').matches
    : (window.navigator.standalone === true);

  function showInstallInstructions() {
    var existing = document.getElementById('pwa-install-message');
    if (existing) {
      existing.remove();
      return;
    }

    var message = document.createElement('div');
    message.id = 'pwa-install-message';
    message.setAttribute('role', 'dialog');
    message.setAttribute('aria-live', 'polite');
    message.textContent = isIos
      ? 'On iPhone/iPad: tap Share, then “Add to Home Screen”.'
      : 'In Chrome or Edge: open the browser menu and choose “Install app” or “Install EduManage”.';
    Object.assign(message.style, {
      position: 'fixed',
      left: '50%',
      bottom: '24px',
      zIndex: '10000',
      width: 'calc(100% - 40px)',
      maxWidth: '420px',
      transform: 'translateX(-50%)',
      boxSizing: 'border-box',
      padding: '14px 18px',
      borderRadius: '10px',
      background: '#FFFFFF',
      color: '#27364B',
      boxShadow: '0 10px 36px rgba(27,54,93,.28)',
      border: '1px solid #DCE5EF',
      textAlign: 'center',
      fontFamily: 'Segoe UI, Arial, sans-serif',
      fontSize: '14px',
      fontWeight: '600'
    });
    document.body.appendChild(message);

    window.setTimeout(function () {
      if (message.parentNode) message.remove();
    }, 7000);
  }

  window.EduManagePWA = {
    install: async function () {
      if (isStandalone) return;
      if (!deferredPrompt) {
        showInstallInstructions();
        return;
      }
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
    }
  };

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/service-worker.js').catch(function () {});
    });
  }

  function showInstallButton(label) {
    if (isStandalone || document.getElementById('pwa-install-button')) return;

    var button = document.createElement('button');
    button.id = 'pwa-install-button';
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      position: 'fixed',
      right: '18px',
      bottom: '18px',
      zIndex: '9999',
      maxWidth: 'calc(100vw - 36px)',
      boxSizing: 'border-box',
      border: '0',
      borderRadius: '999px',
      padding: '12px 18px',
      background: '#1B365D',
      color: '#FFFFFF',
      boxShadow: '0 8px 24px rgba(27,54,93,.28)',
      fontFamily: 'Segoe UI, Arial, sans-serif',
      fontSize: '14px',
      fontWeight: '700',
      cursor: 'pointer'
    });
    document.body.appendChild(button);
    return button;
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    var button = showInstallButton('Install EduManage');
    if (!button) return;

    button.addEventListener('click', async function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      button.remove();
    });
  });

  window.addEventListener('DOMContentLoaded', function () {
    var downloadButton = document.getElementById('download-app-button');
    if (downloadButton) {
      downloadButton.addEventListener('click', function () {
        window.EduManagePWA.install();
      });
    }
  });

  if (isIos) {
    var button = showInstallButton('Add EduManage to Home Screen');
    if (button) {
      button.addEventListener('click', function () {
        alert('Tap Share, then choose “Add to Home Screen”.');
      });
    }
  }
})();
