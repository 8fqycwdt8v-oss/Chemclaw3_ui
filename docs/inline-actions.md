# Deciding from the lists

A plan can be approved or declined, and a held-open question answered, from the places that list
what needs the person: the attention strip's popover, the sidebar's "Needs you" rows, and the
overview and activity boards. One card (`src/components/inline/`) serves all three; it is loaded
only when a row is first expanded.

## What the card shows

- The conversation's project and how long it has waited, and "Open conversation".
- A plan: the steps (five, then "Show all"), the tools approving authorises, and who proposed it,
  read from `GET /sessions/{id}/plan` when the card opens.
- A question: its subject, rationale, who asked and when, from `GET /pending` (which lists only
  what this person may answer), with a field for the answer.

A plan only someone else may decide shows "Waiting for <name>" and no buttons. A question the list
does not hold is not this person's to answer. A question the agent asks inside its answer, and a
failed answer, are handled in the conversation: they are messages.

## Undo, and what is sent

Choosing does not call the service. It starts a six-second window ("Approved, sending in 6 s,
Undo"); Undo, or Escape inside the card, takes it back and nothing has been sent. When the window
ends the request is sent and there is no undo ("Sent").

- Closing the popover or moving to another screen keeps the window running; a tray in the corner
  says "Approving plan in <title>" with Undo until it is sent, then shows the result.
- Hiding or reloading the page, signing out, or a timer that fires long after its window (the page
  was asleep) sends nothing: unsent means undone.
- One action per plan or question; a second click, or a second surface showing the same card, does
  nothing. A failed send is shown and can be chosen again; it is never re-sent on its own.

## Safety

- Approve is disabled until the plan's steps are on screen. Neither choice has focus when the card
  opens, no key approves on its own, and Enter in the answer field does not send.
- The decision carries the plan hash the card displayed. If the plan changed, the service refuses
  it (409); the card re-reads, shows the new steps and says so. If the re-read shows it decided,
  the card reads "Already decided elsewhere".
- 403 reads "You can't decide this"; 429 and server errors keep the card and offer Retry; being
  offline, or a spent budget, disables the choices with the reason.
- `PlanDecisionIn` has no reason field, so declining takes none.

After a send, the conversation's status and the lane counts refresh from `/activity`.
