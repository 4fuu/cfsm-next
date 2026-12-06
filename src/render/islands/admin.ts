function showError(form: HTMLFormElement, message: string): void {
  let notice = form.parentElement?.querySelector<HTMLElement>(':scope > .notice.error');
  if (!notice) {
    form.insertAdjacentHTML('beforebegin', '<div class="notice error" role="alert"></div>');
    notice = form.parentElement?.querySelector<HTMLElement>(':scope > .notice.error') ?? null;
  }
  if (!notice) return;
  notice.textContent = message;
}

export function initAdmin(): void {
  for (const form of document.querySelectorAll<HTMLFormElement>('[data-admin-form]')) {
    form.addEventListener('submit', async (event) => {
      const confirmation = form.dataset.confirm;
      if (confirmation && !confirm(confirmation)) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const data = new FormData(form);
      const action = String(data.get('action') ?? '');
      const payload: Record<string, unknown> = {};
      for (const [key, value] of data.entries()) {
        if (key !== 'action') payload[key] = value;
      }
      if (form.hasAttribute('data-settings-form')) payload.settings = { ...payload };
      payload.action = action;
      const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (button) button.disabled = true;
      try {
        const response = await fetch('/admin/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        const contentType = response.headers.get('content-type') ?? '';
        const result = contentType.includes('application/json') ? await response.json() as { error?: string; message?: string; success?: boolean } : null;
        if (!response.ok || result?.success === false || result?.error) {
          showError(form, result?.error || `Request failed (${response.status})`);
          return;
        }
        location.reload();
      } catch {
        showError(form, 'Network error. Please try again.');
      } finally {
        if (button) button.disabled = false;
      }
    });
  }
}

initAdmin();
