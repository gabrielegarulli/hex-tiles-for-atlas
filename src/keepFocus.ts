const FOCUSABLE = 'button, input, select';

/** What stays the same about a control when it is drawn again: its id here, or its name. */
function identity(el: Element): string {
  return el.getAttribute('data-aht') ?? el.getAttribute('aria-label') ?? '';
}

/**
 * Runs `render`, which draws the inside of `container` again, and puts the keyboard focus back
 * on the control it was on. Without this, every change would send it to the top of the page.
 */
export function keepFocus(container: HTMLElement, render: () => void): void {
  const active = container.ownerDocument.activeElement;
  const controls = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
  const index = active ? controls().findIndex((el) => el === active) : -1;
  render();
  if (!active || index < 0 || container.contains(active)) return;
  const after = controls();
  const id = identity(active);
  const same = (id ? after.find((el) => identity(el) === id) : undefined) ?? after[index];
  if (same?.tagName === active.tagName) same.focus({ preventScroll: true });
}
