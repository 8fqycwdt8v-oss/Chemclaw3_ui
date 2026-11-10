/**
 * Moving the router from outside React: a notification's click handler runs long after the
 * component that made it, and a full page load would end the turns running in this tab. The shell
 * registers the router's `navigate`; with none registered (the app is still starting) the address
 * is loaded instead.
 */

type Navigate = (to: string) => void | Promise<void>;

let navigate: Navigate | null = null;

/** Register the router's navigate; pass `null` to clear. Returns a disposer. */
export function setNavigator(fn: Navigate | null): () => void {
  navigate = fn;
  return () => {
    if (navigate === fn) navigate = null;
  };
}

/** Go to an app path without reloading when the router is up. */
export function openPath(path: string): void {
  if (navigate) void navigate(path);
  else window.location.assign(path);
}
