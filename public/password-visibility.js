(function () {
  document.querySelectorAll('input[type="password"]').forEach(function (input, index) {
    let inputId = input.id;
    if (!inputId) {
      inputId = 'password-input-' + index;
      input.id = inputId;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'password-input-wrap';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);

    const toggle = document.createElement('button');
    toggle.className = 'password-visibility-toggle';
    toggle.type = 'button';
    toggle.textContent = 'Show';
    toggle.setAttribute('aria-label', 'Show password');
    toggle.setAttribute('aria-controls', inputId);
    toggle.setAttribute('aria-pressed', 'false');
    toggle.addEventListener('click', function () {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      toggle.textContent = visible ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(visible));
    });
    wrapper.appendChild(toggle);
  });
})();
