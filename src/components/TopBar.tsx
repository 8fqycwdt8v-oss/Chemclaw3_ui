/**
 * Header: service health, auth state, the error banner, the draw-structures preference and (below
 * `lg`) the entity-rail drawer. The health probe is unauthenticated and pauses while hidden; an
 * offline marker shows when the browser reports offline. The banner renders `retry` as well as
 * `reset` and `reauth` actions.
 */

import { announceStatus } from '../state/announce.ts';
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, Keyboard, Menu, RefreshCw, Search, UserRound, X } from 'lucide-react';
import { config } from '../env.ts';
import { useAuth } from '../auth/AuthContext.tsx';
import { keys, useApiQuery } from '../api/queryClient.ts';
import { forgetLocalHistory, useChatStore } from '../state/chatStore.ts';
import { usePrefsStore } from '../state/prefsStore.ts';
import { unreadCount, useToasts } from '../state/toasts.ts';
import { useThemeStore, type ThemeChoice } from '../state/themeStore.ts';
import { useOffline } from '../hooks/useOffline.ts';
import { modKey } from '../hooks/useShortcuts.ts';
import { resetSession } from '../state/sendMessage.ts';
import { SidebarBody } from './Sidebar.tsx';
import { EntityRailTrigger } from './EntityRail.tsx';
import { ExhibitPaneTrigger } from './exhibits/RightColumn.tsx';
import { MembersTrigger } from './MembersPanel.tsx';
import { AttentionStrip } from './AttentionStrip.tsx';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { StatusDot, type Status } from '@/components/chem/StatusDot';
import { ThemeToggle } from '@/components/chem/ThemeToggle';
import { DrawStructuresToggle } from '@/components/chem/DrawStructuresToggle';
import { ConfirmDialog } from '@/components/chem/ConfirmDialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Below Tailwind's `sm` breakpoint. */
const PHONE = '(max-width: 639px)';

/**
 * Whether the viewport is phone-sized. For what must not exist at all on a wider screen: a menu
 * item hidden with CSS is still reached by the arrow keys, which would stop on nothing.
 */
function useIsPhone(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const query = window.matchMedia(PHONE);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches,
    () => false,
  );
}

const NotificationsPanel = lazy(() => import('./NotificationsPanel.tsx'));

type Health = 'checking' | 'ok' | 'down';

/**
 * How often the service is probed. Each probe has its own deadline (`HEALTH_TIMEOUT_MS`, shorter
 * than this), so "checking" is transient. Exported for tests.
 */
export const HEALTH_POLL_MS = 10_000;
/** While the service is not answering, so its return is seen as soon as it happens. */
export const HEALTH_POLL_DOWN_MS = 5_000;
const HEALTH_TIMEOUT_MS = 5_000;

const HEALTH: Record<Health, { status: Status; label: string }> = {
  checking: { status: 'pending', label: 'checking' },
  ok: { status: 'ok', label: 'connected' },
  down: { status: 'down', label: 'unreachable' },
};

export function TopBar({
  onRetry,
  onOpenSwitcher,
  onShowShortcuts,
  conversationId,
}: {
  onRetry?: () => void;
  /** Opens the quick switcher: the way in for a screen with no keyboard. */
  onOpenSwitcher?: () => void;
  /** Opens the keyboard-shortcut sheet, so it has a way in other than knowing the key. */
  onShowShortcuts?: () => void;
  /**
   * The conversation shown, for the small-screen rail drawer; absent on non-conversation screens.
   */
  conversationId?: string;
}): React.JSX.Element {
  const { auth, refresh, failure } = useAuth();
  const [drawer, setDrawer] = useState(false);
  /** Open, and what opened it (focus goes back there when it closes). */
  const [notices, setNotices] = useState<'bell' | 'menu' | null>(null);
  const unreadNotices = useToasts(unreadCount);
  const phone = useIsPhone();
  const header = useRef<HTMLElement>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  // Where the bar ends, for whatever must sit just below it (the notices): on a phone it is two
  // rows and a fixed offset would cover the second.
  useEffect(() => {
    const el = header.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const publish = (): void =>
      document.documentElement.style.setProperty(
        '--topbar-bottom',
        `${Math.ceil(el.getBoundingClientRect().bottom)}px`,
      );
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    publish();
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--topbar-bottom');
    };
  }, []);
  const draw = usePrefsStore((s) => s.drawStructures);
  const setDraw = usePrefsStore((s) => s.setDrawStructures);
  const theme = useThemeStore((s) => s.choice);
  const setTheme = useThemeStore((s) => s.setChoice);
  const screenId = useChatStore((s) => s.screenId);
  // The conversation on screen's own banner first, then the account's. A background turn's failure
  // is another conversation's banner and never shows here.
  const conversationBanner = useChatStore((s) => (s.screenId ? s.banners[s.screenId] : undefined));
  const accountBanner = useChatStore((s) => s.accountBanner);
  const banner = conversationBanner ?? accountBanner;
  /** Whose banner is shown: the target of its reset and dismiss. `null`: the account's. */
  const bannerOwner = conversationBanner ? screenId : null;
  const offline = useOffline();

  /**
   * The health probe — the one read that refetches on focus and reconnect (disabled globally in
   * `queryClient.ts`), so the dot recovers as soon as the network returns. `refetchInterval` polls;
   * react-query skips overlapping probes and pauses in the background. `api_health` resolves
   * `false` rather than throwing, so `isPending` is true only before the first answer.
   */
  const { data: reachable, isPending: probing } = useApiQuery({
    queryKey: keys.health,
    queryFn: api_health,
    refetchInterval: (query) => (query.state.data === false ? HEALTH_POLL_DOWN_MS : HEALTH_POLL_MS),
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 0,
  });
  const health: Health = probing ? 'checking' : reachable ? 'ok' : 'down';
  // Said once on each change, not on every probe: a listener hears the outage and the return.
  const lastHealth = useRef<Health>('checking');
  useEffect(() => {
    const before = lastHealth.current;
    lastHealth.current = health;
    if (health === 'down' && before !== 'down') announceStatus('Can’t reach the service.');
    else if (health === 'ok' && before === 'down') announceStatus('Reconnected to the service.');
  }, [health]);

  const account = auth.account;
  const meta = HEALTH[health];

  return (
    <header
      ref={header}
      className="border-b border-border-subtle bg-surface-raised/85 backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-4">
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Conversations" className="lg:hidden">
              <Menu />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" title="Conversations" className="p-0">
            <div className="flex h-full flex-col pt-10">
              <SidebarBody onNavigate={() => setDrawer(false)} />
            </div>
          </SheetContent>
        </Sheet>

        {/* The app's only h1. On the narrowest bars the name gives way to the controls. */}
        <h1 className="text-sm font-semibold tracking-tight max-[359px]:sr-only">Chemclaw</h1>

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center">
              {/* The dot is never the only carrier: `StatusDot` renders the label for assistive tech, so this visible copy is `aria-hidden`. */}
              <StatusDot status={meta.status} label={meta.label} showLabel={false} />
              <span
                aria-hidden
                className="sr-only-live sm:not-sr-only sm:ml-1.5 sm:text-xs sm:text-ink-muted"
              >
                {meta.label}
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent>Chemclaw service: {meta.label}</TooltipContent>
        </Tooltip>

        {/* Offline is shown beside the service dot, never "online": `navigator.onLine` is trustworthy only when false. */}
        {offline && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center">
                <StatusDot status="down" label="offline" showLabel={false} />
                <span
                  aria-hidden
                  className="sr-only-live sm:not-sr-only sm:ml-1.5 sm:text-xs sm:text-ink-muted"
                >
                  offline
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              This device reports no network connection, so nothing here can reach the service. The
              browser only knows about the link — a connected network with no route out still reads
              as online.
            </TooltipContent>
          </Tooltip>
        )}

        {auth.mode === 'dev' && (
          <Badge tone="warn" className="hidden sm:inline-flex">
            dev auth — no sign-in
          </Badge>
        )}

        {/* Always there: what needs the person, is running, or is new. On a phone it takes the
            row beneath, so no control has to give up its place for it. */}
        <div className="order-last basis-full sm:order-none sm:basis-auto">
          <AttentionStrip stale={health === 'down'} />
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-1">
          {onOpenSwitcher && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Switch conversation"
                  onClick={onOpenSwitcher}
                >
                  <Search />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Switch conversation ({modKey()} K)</TooltipContent>
            </Tooltip>
          )}
          {/* What the app told the person while they were elsewhere, and how much of it is new. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={
                  unreadNotices > 0 ? `Notifications, ${unreadNotices} unread` : 'Notifications'
                }
                className="relative"
                onClick={() => setNotices('bell')}
              >
                <Bell />
                {unreadNotices > 0 && (
                  <span
                    aria-hidden
                    className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-brand px-1 text-center text-[10px] leading-4 font-semibold text-brand-fg tabular-nums"
                  >
                    {unreadNotices > 9 ? '9+' : unreadNotices}
                  </span>
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>Notifications</TooltipContent>
          </Tooltip>
          {/* Before the theme toggle: content controls first. */}
          {/* The artefacts toggle (column at `lg`, sheet below); absent where the deployment has none. */}
          {conversationId && <ExhibitPaneTrigger conversationId={conversationId} />}
          {conversationId && <EntityRailTrigger conversationId={conversationId} />}
          {/* Who else is in this conversation — a fact about the conversation, so not in the account menu. */}
          {conversationId && <MembersTrigger conversationId={conversationId} />}
          {/* On a phone these two live in the account menu, where the room is. */}
          <span className="hidden items-center gap-1 sm:flex">
            <DrawStructuresToggle />
            <ThemeToggle />
          </span>

          {auth.mode === 'bff' && !account && (
            <Button
              size="xs"
              onClick={() => {
                void auth.login();
                refresh();
              }}
            >
              Sign in
            </Button>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              {/* The name starts with the visible text (WCAG 2.5.3), so a speech user can say what they see. */}
              <Button
                ref={accountTrigger}
                variant="ghost"
                size="xs"
                aria-label={`${account?.name ?? config.appVersion} — Account and build details`}
                className="max-w-32 min-w-0 truncate max-sm:size-8 max-sm:px-0"
              >
                {/* The name is in the menu; below `sm` the bar has room for an icon only. */}
                <UserRound aria-hidden className="hidden max-sm:block" />
                <span className="max-sm:hidden">{account?.name ?? config.appVersion}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {phone && account && (
                <DropdownMenuLabel className="font-normal text-ink">
                  {account.name}
                </DropdownMenuLabel>
              )}
              <DropdownMenuLabel>Build {config.appVersion}</DropdownMenuLabel>
              {auth.mode === 'dev' && (
                <DropdownMenuLabel className="max-w-56 text-2xs font-normal whitespace-normal text-ink-muted">
                  Dev auth: requests are attributed to a shared principal, not to you.
                </DropdownMenuLabel>
              )}
              {account && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="font-normal text-ink">
                    {account.username}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onSelect={() =>
                      void auth.logout().catch((err: unknown) =>
                        useChatStore.getState().setBanner({
                          kind: 'error',
                          text: err instanceof Error ? err.message : 'Could not sign out.',
                        }),
                      )
                    }
                  >
                    Sign out
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              {/* Phone only: the bar has no room for these two. */}
              {phone && (
                <>
                  <DropdownMenuRadioGroup
                    value={theme}
                    onValueChange={(value) => setTheme(value as ThemeChoice)}
                  >
                    <DropdownMenuLabel>Theme</DropdownMenuLabel>
                    <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                  <DropdownMenuItem onSelect={() => setDraw(!draw)}>
                    {draw ? 'Stop drawing structures in answers' : 'Draw structures in answers'}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onSelect={() => setNotices('menu')}>
                <Bell />
                Notifications
              </DropdownMenuItem>
              {onShowShortcuts && (
                <DropdownMenuItem onSelect={onShowShortcuts}>
                  <Keyboard />
                  Keyboard shortcuts
                </DropdownMenuItem>
              )}
              <ConfirmDialog
                trigger={
                  <DropdownMenuItem tone="danger" onSelect={(e) => e.preventDefault()}>
                    Reset app…
                  </DropdownMenuItem>
                }
                title="Reset the app?"
                description="This clears every conversation stored in this browser and starts fresh. Notices held only in this browser — saved-query findings, check-ins and job completions — are discarded too. Close any other ChemClaw tab first: one left open keeps its copy and writes it back. Server-side sessions are not deleted, but this device will no longer have a link to them."
                confirmLabel="Reset everything"
                variant="destructive"
                // `forgetLocalHistory`, not `clearAll()` alone, or the stored notices would be
                // folded back to disk. This tab only: another open tab may write its copy back.
                onConfirm={forgetLocalHistory}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {notices && (
            <Suspense fallback={null}>
              <NotificationsPanel
                open
                onOpenChange={(open) => setNotices(open ? notices : null)}
                returnFocusTo={notices === 'menu' ? accountTrigger : undefined}
              />
            </Suspense>
          )}
        </div>
      </div>

      {failure && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-danger-soft px-4 py-2"
        >
          <p className="text-sm text-danger-ink">{failure}</p>
          <Button variant="outline-destructive" size="xs" onClick={() => void auth.login()}>
            Sign in again
          </Button>
        </div>
      )}

      {banner && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-danger-soft px-4 py-2"
        >
          <p className="text-sm text-danger-ink">{banner.text}</p>
          {banner.retryAfterSeconds !== undefined && (
            <Countdown seconds={banner.retryAfterSeconds} until={banner.retryUntil} />
          )}

          {banner.action === 'retry' && onRetry && (
            <Button variant="outline-destructive" size="xs" onClick={onRetry}>
              <RefreshCw />
              Retry
            </Button>
          )}
          {banner.action === 'reauth' && (
            <Button variant="outline-destructive" size="xs" onClick={() => void auth.login()}>
              Sign in again
            </Button>
          )}
          {banner.action === 'reset' && bannerOwner && (
            <Button
              variant="outline-destructive"
              size="xs"
              onClick={() => void resetSession(bannerOwner, auth)}
            >
              Start a fresh session
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            className="tap-target ml-auto"
            onClick={() => useChatStore.getState().setBanner(null, bannerOwner ?? undefined)}
          >
            <X />
          </Button>
        </div>
      )}
    </header>
  );
}

/**
 * The remaining `Retry-After` wait, ticking to zero. `aria-hidden`: the banner (`role="alert"`)
 * already announced the wait once.
 */
function Countdown({
  seconds,
  until,
}: {
  seconds: number;
  /** The deadline (epoch ms) when known, so a remount counts from what is left, not from `seconds`. */
  until?: number;
}): React.JSX.Element | null {
  const left = (): number =>
    until === undefined ? seconds : Math.max(0, Math.ceil((until - Date.now()) / 1_000));
  // Restart on a new wait via render-phase adjustment, so the previous number never paints.
  const [wait, setWait] = useState(seconds);
  const [remaining, setRemaining] = useState(left);
  if (wait !== seconds) {
    setWait(seconds);
    setRemaining(left());
  }

  useEffect(() => {
    if (seconds <= 0) return;
    // Left running at zero: the updater is idempotent and stops re-rendering on its own.
    const timer = setInterval(
      () =>
        setRemaining((rest) =>
          until === undefined
            ? Math.max(0, rest - 1)
            : Math.max(0, Math.ceil((until - Date.now()) / 1_000)),
        ),
      1_000,
    );
    return () => clearInterval(timer);
  }, [seconds, until]);

  if (remaining <= 0) return null;
  return (
    <span aria-hidden className="text-sm tabular-nums text-danger-ink">
      {remaining}s
    </span>
  );
}

/**
 * The health probe, local so it never acquires a token. Bounded by its own controller (cleared on
 * success); a timeout reads as unreachable.
 */
async function api_health(): Promise<boolean> {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${config.apiBase}/healthz`, {
      cache: 'no-store',
      signal: abort.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(deadline);
  }
}
