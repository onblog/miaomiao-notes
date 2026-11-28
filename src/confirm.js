import { t } from './i18n.js';

/**
 * Self-drawn replacement for the native message box.
 *
 * The renderer owns all UI: the main process only ever supplied an answer, so the
 * question is rendered here as one more modal (same backdrop/title/actions as the
 * existing input dialog). Returns a real boolean; Escape, the cancel button and a
 * backdrop click all resolve `false`.
 */
export function confirmDialog({
  title,
  message = '',
  detail = '',
  confirmLabel,
  cancelLabel,
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal modal--confirm" role="dialog" aria-modal="true">
        <h2 class="modal__title"></h2>
        <p class="modal__message"></p>
        <p class="modal__detail"></p>
        <div class="modal__actions">
          <button class="modal__cancel" type="button"></button>
          <button class="modal__confirm" type="button"></button>
        </div>
      </div>
    `;

    const card = backdrop.querySelector('.modal--confirm');
    const titleNode = backdrop.querySelector('.modal__title');
    const messageNode = backdrop.querySelector('.modal__message');
    const detailNode = backdrop.querySelector('.modal__detail');
    const cancelButton = backdrop.querySelector('.modal__cancel');
    const confirmButton = backdrop.querySelector('.modal__confirm');

    const heading = title || t('dialog.confirm');
    card.setAttribute('aria-label', heading);

    titleNode.textContent = heading;
    messageNode.textContent = message;
    messageNode.hidden = !message;
    detailNode.textContent = detail;
    detailNode.hidden = !detail;
    cancelButton.textContent = cancelLabel || t('action.cancel');
    confirmButton.textContent = confirmLabel || t('dialog.confirm');
    confirmButton.classList.toggle('is-danger', Boolean(danger));

    let settled = false;
    const close = (value) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      resolve(value);
    };

    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(false);
    };

    cancelButton.addEventListener('click', () => close(false));
    confirmButton.addEventListener('click', () => close(true));
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close(false);
    });
    document.addEventListener('keydown', onKey);

    document.body.appendChild(backdrop);
    confirmButton.focus();
  });
}
