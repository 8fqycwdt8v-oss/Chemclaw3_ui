/**
 * Words handed back to a composer that already holds a newer draft keep both: the returned words
 * first, the draft under them. Identical text is kept once, so a retry never doubles a message.
 */
export const mergeReturned = (returned: string, typed: string | undefined): string =>
  !typed || typed === returned ? returned : `${returned}\n\n${typed}`;
