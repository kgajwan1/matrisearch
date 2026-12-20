// The exported scenarios run in an opaque frame; only named screen transitions reach the host (2026-12-19).
document.addEventListener('click', event => {
  const control = event.target.closest('[data-screen], [data-action]');
  if (!control) return;
  event.preventDefault();
  if (control.dataset.screen) {
    parent.postMessage({ cairnScreen: control.dataset.screen }, '*');
    return;
  }
  let message;
  switch (control.dataset.action) {
    case 'source':
      document.querySelectorAll('[data-action="source"]').forEach(option => option.setAttribute('aria-pressed', String(option === control)));
      message = `Demo source selected: ${control.textContent.trim().replace(/\s+/g, ' ')}. No platform records changed.`;
      break;
    case 'correct': {
      const input = document.getElementById('fact-new');
      if (!input.value.trim()) { input.setCustomValidity('Enter a corrected value.'); input.reportValidity(); return; }
      message = `Demo correction: ${input.value.trim()}. No model ran; the projected score is an example.`;
      break;
    }
    case 'retry': message = 'Offline demo: input preserved. No Gemma runtime is connected.'; break;
    default: return;
  }
  let notice = document.getElementById('demo-response');
  if (!notice) {
    notice = document.createElement('p');
    notice.id = 'demo-response';
    notice.setAttribute('role', 'status');
    control.parentElement.after(notice);
  }
  notice.textContent = message;
});
document.getElementById('fact-new')?.addEventListener('input', event => event.target.setCustomValidity(''));
