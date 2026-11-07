/**
 * Mounts the tray once, outside the React tree, the first time a card queues an action. The tray
 * lives in the card chunk so the first load carries nothing for it, and outside the tree so it
 * outlives the popover or screen that queued the action.
 */

let mounted = false;

export async function mountTray(): Promise<void> {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  const [{ createRoot }, { ActionTray }] = await Promise.all([
    import('react-dom/client'),
    import('./ActionTray.tsx'),
  ]);
  const host = document.createElement('div');
  host.setAttribute('data-inline-tray', '');
  document.body.appendChild(host);
  createRoot(host).render(<ActionTray />);
}
