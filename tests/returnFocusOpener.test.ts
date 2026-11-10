// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentOpener } from '@/components/ui/returnFocus';

/** Safari and Firefox on macOS leave a clicked button unfocused: the press itself names the opener. */
describe('currentOpener', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  function button(): HTMLButtonElement {
    const b = document.createElement('button');
    document.body.append(b);
    return b;
  }
  const press = (el: Element): boolean =>
    el.dispatchEvent(new Event('pointerdown', { bubbles: true }));

  it('is the focused element when there is one', () => {
    const a = button();
    a.focus();
    press(button());
    expect(currentOpener()).toBe(a);
  });

  it('is the pressed button when the press focused nothing', () => {
    const b = button();
    press(b);
    expect(document.activeElement).toBe(document.body);
    expect(currentOpener()).toBe(b);
  });

  it('forgets the press after a key, after a while, or once it left the page', () => {
    const b = button();
    press(b);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' }));
    expect(currentOpener()).toBe(document.body);

    vi.useFakeTimers();
    press(b);
    vi.advanceTimersByTime(5_000);
    expect(currentOpener()).toBe(document.body);

    vi.useRealTimers();
    press(b);
    b.remove();
    expect(currentOpener()).toBe(document.body);
  });
});
