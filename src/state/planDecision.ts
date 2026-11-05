/**
 * Who may decide a plan (the service's `plan_gate.may_decide`, restated only to decide what to
 * offer). `author`: a string is that person only; `null` means the session owner; `undefined` means
 * the plan streamed into this browser's own turn. Returns the refusal sentence, or `null`. An
 * unknown reader identity is let through; the service is the gate.
 */
export function planDecisionLock(
  author: string | null | undefined,
  me: string | null,
  member: { owner: string | null } | undefined,
): string | null {
  if (author === undefined || me === null) return null;
  if (author !== null) {
    return author === me
      ? null
      : `Only ${author} can approve or decline this plan — it was proposed in answer to their message, and in a shared conversation a plan is its author's alone to decide.`;
  }
  if (!member) return null;
  return member.owner
    ? `Only this conversation's owner, ${member.owner}, can decide on this plan.`
    : "Only this conversation's owner can decide on this plan.";
}
