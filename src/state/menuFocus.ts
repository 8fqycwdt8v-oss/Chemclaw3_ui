/**
 * Where focus goes when a menu that opened a conversation closes: the composer, not the button
 * that opened the menu (Radix would return it there, and the next keystrokes would go nowhere).
 */

let chosen = false;

/** An item that opens a conversation was picked; the menu's close then focuses the composer. */
export const markConversationChosen = (): void => {
  chosen = true;
};

/** For `onCloseAutoFocus`: take over only when an item was picked, else leave Radix's return. */
export function focusComposerAfterChoice(event: Event): void {
  if (!chosen) return;
  chosen = false;
  event.preventDefault();
  // Once the route has rendered.
  requestAnimationFrame(() => document.getElementById('composer-input')?.focus());
}
