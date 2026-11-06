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

/** Remove every account's folded-groups entry, and the unscoped one an earlier build wrote. */
export function forgetSidebarCollapsed(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key === SIDEBAR_COLLAPSED_KEY || key.startsWith(`${SIDEBAR_COLLAPSED_KEY}.`)) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Blocked storage holds nothing to forget.
  }
}
