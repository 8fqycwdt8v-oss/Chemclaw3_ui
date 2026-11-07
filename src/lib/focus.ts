/**
 * Hand focus to a control once the one that held it has gone from the page. The sidebar renders
 * twice (column and drawer), so the visible match is taken.
 */
export function focusSoon(selector: string): void {
  requestAnimationFrame(() => {
    const found = Array.from(document.querySelectorAll<HTMLElement>(selector));
    (found.find((el) => el.offsetParent !== null) ?? found[0])?.focus();
  });
}
