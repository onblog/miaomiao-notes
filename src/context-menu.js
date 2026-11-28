/**
 * Self-drawn context menu (replaces `Menu.popup()`).
 *
 * Items are plain data: `{ label, onSelect, danger, disabled }` or `{ separator: true }`.
 * The panel is appended to <body> and positioned in the viewport, so it is never clipped
 * by the note list's overflow. Escape, an outside click, resize or app blur closes it.
 */
export function openContextMenu({ x = 0, y = 0, items = [], onClose } = {}) {
  if (!Array.isArray(items) || items.length === 0) return () => {};

  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');

  const buttons = [];
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    menu.remove();
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    onClose?.();
  };

  const onPointer = (event) => {
    if (!menu.contains(event.target)) close();
  };

  const focusStep = (step) => {
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement);
    const next = (index + step + buttons.length) % buttons.length;
    buttons[next].focus();
  };

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusStep(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Tab') close();
  };

  for (const item of items) {
    if (item.separator) {
      const separator = document.createElement('div');
      separator.className = 'context-menu__separator';
      separator.setAttribute('role', 'separator');
      menu.appendChild(separator);
      continue;
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.className = `context-menu__item${item.danger ? ' is-danger' : ''}`;
    button.textContent = item.label;
    button.setAttribute('role', 'menuitem');
    button.disabled = Boolean(item.disabled);
    button.addEventListener('click', () => {
      close();
      item.onSelect?.();
    });
    menu.appendChild(button);
    buttons.push(button);
  }

  document.body.appendChild(menu);

  // Measure after insertion, then clamp inside the window like the native menu did.
  const rect = menu.getBoundingClientRect();
  const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - rect.width - 8));
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - rect.height - 8));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);

  buttons[0]?.focus();
  return close;
}
