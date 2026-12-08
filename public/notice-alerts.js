(function () {
  'use strict';

  const POLL_INTERVAL = 30000;
  const audioContextType = window.AudioContext || window.webkitAudioContext;
  let audioContext = null;
  let activeOscillator = null;
  let soundUnlockWarned = false;
  let lastNoticeId = 0;
  let storageKey = '';
  let stopped = false;

  function unlockAudio() {
    if (!audioContextType) return;

    try {
      audioContext = audioContext || new audioContextType();
      audioContext.resume().then(function () {
        if (audioContext.state === 'running') {
          document.removeEventListener('pointerdown', unlockAudio);
          document.removeEventListener('keydown', unlockAudio);
        }
      }).catch(function (err) {
        if (!soundUnlockWarned) {
          soundUnlockWarned = true;
          console.info('Notice sounds will be available after browser audio is unlocked.', err);
        }
      });
    } catch (err) {
      if (!soundUnlockWarned) {
        soundUnlockWarned = true;
        console.info('Notice sounds are not supported by this browser.', err);
      }
    }
  }

  document.addEventListener('pointerdown', unlockAudio);
  document.addEventListener('keydown', unlockAudio);

  function stopSound() {
    if (!activeOscillator) return;
    const oscillator = activeOscillator;
    activeOscillator = null;
    try {
      oscillator.stop();
    } catch (err) {
      if (err.name !== 'InvalidStateError') {
        console.error('Could not stop the notice sound:', err);
      }
    }
  }

  function playSound() {
    if (!audioContextType) return;

    try {
      audioContext = audioContext || new audioContextType();
      audioContext.resume().then(function () {
        if (audioContext.state !== 'running') return;

        stopSound();
        const now = audioContext.currentTime;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(880, now);
        gain.gain.setValueAtTime(0.0001, now);
        [0, 0.35, 0.7, 1.05, 1.4, 1.75].forEach(function (offset, index) {
          const start = now + offset;
          oscillator.frequency.setValueAtTime(index % 2 === 0 ? 880 : 1175, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
        });
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.onended = function () {
          if (activeOscillator === oscillator) activeOscillator = null;
        };
        activeOscillator = oscillator;
        oscillator.start(now);
        oscillator.stop(now + 2);
      }).catch(function (err) {
        if (!soundUnlockWarned) {
          soundUnlockWarned = true;
          console.info('Notice sound playback is blocked until a user interacts with the page.', err);
        }
      });
    } catch (err) {
      console.error('Could not play the notice sound:', err);
    }
  }

  function showNotice(notice) {
    let toast = document.getElementById('noticeAlertToast');
    if (!toast) {
      toast = document.createElement('button');
      toast.id = 'noticeAlertToast';
      toast.type = 'button';
      toast.setAttribute('aria-live', 'polite');
      toast.style.cssText = [
        'position:fixed',
        'top:16px',
        'right:16px',
        'z-index:1001',
        'max-width:min(360px, calc(100vw - 32px))',
        'padding:14px 18px',
        'border:0',
        'border-radius:8px',
        'background:#fff',
        'color:#0f2a4a',
        'box-shadow:0 4px 18px rgba(0,0,0,.2)',
        'font:14px Segoe UI,Arial,sans-serif',
        'text-align:left',
        'cursor:pointer'
      ].join(';');
      toast.addEventListener('click', function () {
        stopSound();
        toast.style.display = 'none';
      });
      document.body.appendChild(toast);
    }
    toast.textContent = 'New notice: ' + notice.title;
    toast.setAttribute('aria-label', 'New notice: ' + notice.title + '. Click to dismiss and stop the sound.');
    toast.style.display = 'block';
    clearTimeout(toast.hideTimer);
    toast.hideTimer = setTimeout(function () {
      toast.style.display = 'none';
    }, 7000);
    playSound();
  }

  function getStoredId() {
    try {
      return Number(localStorage.getItem(storageKey)) || 0;
    } catch (err) {
      return lastNoticeId;
    }
  }

  function storeId(id) {
    lastNoticeId = id;
    try {
      localStorage.setItem(storageKey, String(id));
    } catch (err) {
      // Continue with the in-memory value when browser storage is unavailable.
    }
  }

  async function checkNotices(initial) {
    if (stopped) return;
    try {
      const response = await fetch('/api/notices', { cache: 'no-store' });
      if (response.status === 401) {
        stopped = true;
        return;
      }
      if (!response.ok) throw new Error('Notice check failed with status ' + response.status);

      const data = await response.json();
      if (!data.success || !Array.isArray(data.notices)) {
        throw new Error('The server returned an invalid notice list.');
      }

      const newestId = data.notices.reduce(function (maxId, notice) {
        return Math.max(maxId, Number(notice.id) || 0);
      }, 0);
      const previousId = getStoredId();

      if (initial) {
        if (previousId === 0 || newestId < previousId) storeId(newestId);
        else if (newestId > previousId) {
          const newest = data.notices.find(function (notice) {
            return Number(notice.id) === newestId;
          });
          storeId(newestId);
          if (newest) showNotice(newest);
        }
      } else if (newestId < previousId) {
        storeId(newestId);
      } else if (newestId > previousId) {
        const newest = data.notices.find(function (notice) {
          return Number(notice.id) === newestId;
        });
        storeId(newestId);
        if (newest) showNotice(newest);
      }
    } catch (err) {
      console.error('Could not check for new notices:', err);
    } finally {
      if (!stopped) setTimeout(function () { checkNotices(false); }, POLL_INTERVAL);
    }
  }

  fetch('/api/me', { cache: 'no-store' })
    .then(function (response) {
      if (response.status === 401) {
        stopped = true;
        return null;
      }
      if (!response.ok) throw new Error('Could not verify the signed-in user.');
      return response.json();
    })
    .then(function (data) {
      if (!data || !data.user) return;
      storageKey = 'edumanage:last-notice:' + data.user.school_id + ':' + data.user.id;
      checkNotices(true);
    })
    .catch(function (err) {
      console.error('Notice alerts could not be started:', err);
      stopped = true;
    });
})();
