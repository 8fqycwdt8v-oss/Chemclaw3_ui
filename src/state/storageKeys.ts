/**
 * Browser storage keys that belong to the signed-in person, named once so the code that writes one
 * and the sign-out that clears it cannot drift apart.
 */

/**
 * Which sidebar groups are folded. Stored per account (`<base>.<oid>`): a group key names a
 * project, which is the account's own, and a shared workstation must not carry one person's
 * layout to the next.
 */
export const SIDEBAR_COLLAPSED_KEY = 'chemclaw.sidebar.collapsed';

/** The key for one account (`'anon'` before sign-in). */
export const sidebarCollapsedKey = (account: string | null | undefined): string =>
  `${SIDEBAR_COLLAPSED_KEY}.${account || 'anon'}`;

/** Remove `base` and every per-account entry under it (`<base>.<account>`). */
export function forgetKeysUnder(base: string): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key === base || key.startsWith(`${base}.`)) localStorage.removeItem(key);
    }
  } catch {
    // Blocked storage holds nothing to forget.
  }
}

/** Remove every account's folded-groups entry, and the unscoped one an earlier build wrote. */
export const forgetSidebarCollapsed = (): void => forgetKeysUnder(SIDEBAR_COLLAPSED_KEY);

/**
 * Whether the attention strip's touch hint has been shown to this account (`<base>.<oid>`). Stored
 * per account so the next person on a shared device is told once as well.
 */
export const STRIP_HINT_KEY = 'chemclaw.strip.hint';

/** Remove every account's strip-hint flag. */
export const forgetStripHint = (): void => forgetKeysUnder(STRIP_HINT_KEY);

/**
 * Which conversations are open as tabs, in order. Per account for the reason the folded groups
 * are: the ids are this account's conversations, and a shared workstation must not carry one
 * person's tabs to the next.
 */
export const OPEN_TABS_KEY = 'chemclaw.tabs';

export const openTabsKey = (account: string | null | undefined): string =>
  `${OPEN_TABS_KEY}.${account || 'anon'}`;

/** Remove every account's open tabs, and any unscoped entry. */
export const forgetOpenTabs = (): void => forgetKeysUnder(OPEN_TABS_KEY);
