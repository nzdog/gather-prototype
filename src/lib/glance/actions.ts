/**
 * GTC-192 (J1, phase 4) — tap-for-actions, the door and nothing behind it.
 *
 * §3: "Behind a tap: all actions (remind, reassign, take over a silence) — looking never
 * becomes operating."
 *
 * ── THIS MODULE WIRES DOORS. IT BUILDS NO MECHANISM. ──────────────────────────
 *
 * Every action below is a request to a route that ALREADY EXISTS and already carries its
 * own guards. Nothing here re-implements one:
 *
 *   REMIND     POST /api/events/[id]/people/[personId]/nudge
 *              HOST-only; the child rule (§10.6, GTC-172), the host exclusion (GTC-256
 *              Ruling 5), the 24-hour cooldown, `smsOptedOut` (Do-Not-Touch Zone 7) and
 *              the channel choice all live in that route and in
 *              `src/lib/sms/manual-nudge-recipient.ts`.
 *   REASSIGN   POST /api/events/[id]/items/[itemId]/assign
 *              HOST/COHOST/COORDINATOR; the same-team rule (GTC-171 B2) and its two
 *              exceptions live in `src/lib/assignment/same-team.ts`; the ledger, the
 *              transaction and the release notification live in the route.
 *   TAKE OVER  the SAME route, with the host as the assignee. GTC-256 Ruling 9's
 *              self-pick is ALREADY the second exception in `mayHoldRow` — it is not
 *              re-stated here, it is reached.
 *
 * ⚠ NO PROVIDER, NO DATABASE, NO SESSION. This module cannot send anything and cannot
 * write anything; the most it can do is ask a route, which then decides. That is what
 * makes "the surface cannot reach around the guards" a property of the code rather than a
 * promise — `tests/glance-actions-test.ts` asserts on this source that no send path and
 * no Prisma handle is reachable from it, and that the only two `/api/` paths it names are
 * the two above.
 *
 * ── THE ONE THING THE SURFACE REFUSES BY ITSELF ───────────────────────────────
 *
 * RULING 14 (2026-08-31): "Kate marked her mother don't-chase because Kate is handling
 * her personally... the fix-it action a red would offer is the exact thing the mark
 * forbids." A remind IS that fix-it action.
 *
 * ⚠ RULING 19 (2026-09-01) MOVED THIS BOUNDARY, AND THE REFUSAL BELOW SURVIVED IT. Phase 4
 * shipped with the mark enforced ONLY here, because the manual-nudge route had never gated
 * a host's own press and widening a V1 control on the strength of a Moment 4 colour ruling
 * was a founder decision. The founder took it: `resolveManualNudgeRecipient` now refuses a
 * marked person beside the child and host gates, and V1's composer refuses with it.
 *
 * So this is no longer the only refusal — it is the near half of a pair, and it earns its
 * place by refusing BEFORE any request is made rather than after one. Same belt-and-braces
 * the child rule gets, where the SQL excludes and the JS re-checks; if the two ever
 * disagree they fail in the safe direction. Both ask `isChaseable` and both show
 * `DONT_CHASE_NOT_ADDRESSABLE_MESSAGE`, so there is one predicate and one sentence.
 *
 * ⚠ THE REFUSAL KEYS ON THE MARK, NOT ON THE STRIP COLOUR. The don't-chase grey is sealed
 * (the greys [[GTC-305]] opens go to the READING room, which has no controls), so a marked
 * person cannot reach these functions through the screen at all — and
 * the assertion is written anyway, because Ruling 14 is a rule about the system rather
 * than about one screen's buttons. Colour would be the wrong key regardless: Ruling 14
 * greys only a person whose worst row is not green, so a SETTLED marked person reads GREEN
 * and the mark would be invisible to a check that read the tint.
 *
 * ⚠ AND IT ASKS `isChaseable`, THE PREDICATE THE SWEEPS ALREADY ASK. The string
 * 'DONT_CHASE' does not appear in this file; a literal here would be a second definition
 * of §10.3's off-switch, free to drift from the one in
 * `src/lib/eligibility/nudge-mark.ts`. The test asserts the absence.
 *
 * ⚠ THE SURFACE MAY ONLY EVER BE STRICTER THAN THE ROUTES, NEVER LOOSER. Everything else
 * — the child, the host, the cooldown, the opt-out, the same team — is left to the route
 * to answer and its refusal is shown as its own. One refusal lives here, and it adds a
 * "no" that no route would have said.
 *
 * ── CLIENT-SAFE ───────────────────────────────────────────────────────────────
 *
 * Imported by a `'use client'` component, so: no database handle and no server-only
 * import. `fetch` is injectable for exactly the reason the tests need it — "no request was
 * issued" has to be a count of calls, not a claim about intent.
 */

import { mayHoldRow, type AssignActorRole } from '@/lib/assignment/same-team';
import { isChaseable, DONT_CHASE_NOT_ADDRESSABLE_MESSAGE } from '@/lib/eligibility/nudge-mark';
// [[GTC-336]] — the "is this a child" FACT, imported for the door alone. GTC-207's fence in that
// module forbids using it to decide who may hold a row, and reassign here must never come to.
import { isChildMembership } from '@/lib/eligibility/child-exclusion';
import { getHostNudgeMessage, type HostNudgeVariant } from '@/lib/sms/nudge-templates';
/*
 * GTC-189 slice 7b. `resend-door.ts` is the CLIENT-SAFE half of ruling U's door — words, a pure
 * offer rule and two types — and it holds no database handle and no provider, the same fence
 * `press-words.ts` carries for the pre-flight. The mechanism is `@/lib/press/resend.ts` and this
 * file must never reach it.
 */
import { RESEND_NOTES, type DoorView, type ResendAction } from '@/lib/press/resend-door';
import { boxRefusalLine, CONTACT_BOX_WORDS } from '@/lib/contact/contact-box';
import type { GlanceItem, GlancePerson, PersonState } from './state';

/** One request to one existing route. Built purely, so it can be asserted without a network. */
export interface GlanceActionRequest {
  url: string;
  /** [[GTC-495]] adds PATCH (her yes) and DELETE (Take me off it), both on the assign address. */
  method: 'POST' | 'PATCH' | 'DELETE';
  body: Record<string, unknown>;
}

/**
 * What happened.
 *
 * `refusedAtSurface` separates THIS module's one refusal from a route's. A caller that
 * could not tell them apart would show the host "Gather said no" for two different
 * reasons, one of which is a rule she set herself.
 */
export type GlanceActionOutcome =
  | {
      ok: true;
      note: string;
      /**
       * RULING 25 (slice 6e): did this action change what the board shows?
       *
       * A FACT ON THE OUTCOME, NOT A SIDE EFFECT, and that is the whole reason it is here
       * rather than a `window.dispatchEvent` inside this module. This file has no provider, no
       * Prisma handle, no session and — deliberately — no browser: "the most it can do is ask
       * a route, which then decides." A module that reached for `window` would be a module the
       * tests could no longer drive in process, and the differential Ruling 25 names would
       * become a browser claim instead of an assertion.
       *
       * So the action states the fact and the surface acts on it. `tests/glance-actions-test.ts`
       * proves the differential here — REASSIGN and TAKE OVER move the board, REMIND does not
       * — and `test:glance-replay` proves the wiring from the fact to the refresh.
       */
      movedBoard: boolean;
    }
  | { ok: false; refusedAtSurface: boolean; status: number | null; error: string };

/** Injectable for the tests. Nothing else is ever passed. */
export interface GlanceActionDeps {
  fetchImpl?: typeof fetch;
}

/** A candidate holder, as `SameTeamSubject` needs one plus a name to show. */
export interface GlanceAssignable {
  personId: string;
  name: string;
  role: string;
  teamId: string | null;
  /** Ruling 18's subject. The only thing the picker reads it for is OUT. */
  state: PersonState;
}

/**
 * The tone this surface reminds in.
 *
 * WARM, AND NOT A PICKER. §3 refuses messaging on this screen, and Ruling 1's general test
 * refuses anything that makes the host lean in; a four-variant tone picker and an editable
 * textarea is the V1 composer (`src/components/plan/NudgeComposer.tsx`), which is where a
 * host who wants to write her own words already goes. The glance presses once.
 */
export const GLANCE_NUDGE_VARIANT: HostNudgeVariant = 'warm';

/**
 * Said on every action that changes what the board shows.
 *
 * ⚠ PHASE 4's `STALE_NOTE` IS RETIRED HERE, AND ITS SUCCESSOR IS THIS — Ruling 25, recorded
 * on the ticket before this slice began. Phase 4 said, honestly for phase 4:
 *
 *     "This board still shows the state from before — reload to see it."
 *
 * Ruling 25: *"Change the copy, not the polling... The copy is not replaced with weaker copy;
 * it is replaced with the board being right."* Once polling lands that sentence is false, and
 * an assertion that pinned the word "reload" would have been pinning a lie. So two things
 * changed together, and the second is what earns the first: the sentence, AND the immediate
 * refresh (`movedBoard`, above) that makes the board catch up rather than wait up to twenty
 * seconds for the next tick.
 *
 * The note is present tense and makes no request of her. It describes what is already
 * happening; it does not ask her to do anything, which is the point — Ruling 1's general test
 * refuses anything that makes the host lean in, and an instruction is a lean-in.
 */
export const CATCH_UP_NOTE = 'The board is catching up.';

/**
 * Ruling 14, at the action layer. Returns the reason to refuse, or null to proceed.
 *
 * The wording names the mark rather than saying "not allowed", because the host set it and
 * the only way out is to change it.
 */
export function remindRefusal(person: Pick<GlancePerson, 'nudgeMark'>): string | null {
  if (isChaseable(person.nudgeMark)) return null;
  return DONT_CHASE_NOT_ADDRESSABLE_MESSAGE;
}

/**
 * RULING 31 (2026-09-10) — a person who has answered NO is not OFFERED a remind, HERE.
 *
 * Verbatim:
 *
 *   "Filter it at this surface only, following Ruling 18's precedent. Not
 *    resolveManualNudgeRecipient — that changes V1, and Ruling 19 is the precedent that I make
 *    that call, not that it gets made in passing.
 *    a door that tells her a person has pulled out and offers to remind them is the screen
 *    contradicting itself inside one panel. She is not being stopped from doing anything — the
 *    route is unchanged and every other path to it remains — the glance simply stops offering it
 *    in the one place it has just said the opposite."
 *
 * ── A SURFACE FILTER, IN RULING 18'S OWN WORDS, AND NOT A ROUTE CHANGE ───────────────────
 *
 * `resolveManualNudgeRecipient` is UNTOUCHED and the manual-nudge route still accepts a remind
 * for a guest who has answered no — it reaches the provider and fails there, which
 * `tests/glance-actions-test.ts` proves over HTTP as the other half of this boundary. V1's
 * composer behaves exactly as it did. **A later slice that pushes this down into the send path
 * is asking for a ruling, not making a tidy-up**, and the structural assertion at that site is
 * where it has to argue for it.
 *
 * ── IT SAYS NOTHING, AND THAT IS THE DIFFERENCE FROM RULING 14 ───────────────────────────
 *
 * `remindRefusal` above returns WORDS, because the mark is a thing Kate set and the way out is
 * to change it. Here there is nothing for her to change — the guest answered — so a paragraph
 * explaining a non-problem would be a lean-in Ruling 1's general test refuses, and Ruling 8's
 * absent strip is the same instinct: no banner where there is nothing to say. Ruling 18 drops a
 * name from a picker without annotating the gap, and this drops a control the same way.
 *
 * ── IT KEYS ON `reasons`, NOT ON `state`, AND THE REASON IS RULING 23's OVERLAY ──────────
 *
 * The only way an OUT person has a door at all is slice 6d's sticky red, which sets
 * `state: 'RED'` and deliberately leaves `reasons` alone. So by the time a person reaches this
 * surface `state` may have been overlaid and `reasons` has NOT — `reasons` is the un-overlaid
 * truth, and it is the one thing here that still knows she answered no.
 * `derivePersonState` pairs `ATTENDANCE_NO` with OUT and with nothing else, so this fires on
 * exactly one case: the overlaid reversal, which is the one panel that has just said the
 * opposite.
 *
 * IT CATCHES LEAVING AND NOT HANDING BACK. §8.6's withdrawn claim — a `DECLINED` row reading
 * RED with "handed it back" — is still offered the remind, because giving a row back is not
 * pulling out and she is still coming.
 */
/**
 * ⚠ AND SINCE GTC-189 SLICE 7a IT CATCHES TWO MORE: THE BOUNCE DOOR REPLACES THE REMIND.
 *
 * Founder ruling, 2026-09-19 — *"not beside it"*:
 *
 * > Two ways to do nearly the same thing, one of which does not know the address is dead and does not
 * > go through the dispatcher, is the board offering her a tap that wastes her time and tells her
 * > nothing.
 *
 * **This was a live defect the two new reds would have created rather than a refinement.** The filter
 * refused exactly ONE case, so a `NOT_DELIVERED` person would have been offered a remind that emails
 * the address which has just bounced — through the nudge route, not the dispatcher, and knowing
 * nothing about the failure — and an `UNREACHABLE` person would have been offered one with no address
 * to send to at all.
 *
 * ⚠ SO ON THESE TWO REDS THE PANEL OFFERS NOTHING UNTIL SLICE 7b BUILDS THE DOOR, AND THAT IS THE
 * ORDER THE FOUNDER CHOSE: *"I would rather ship 7a with remind withdrawn and no door for one commit
 * than ship it with a remind that emails a dead address."* For `UNREACHABLE` it is not even a gap —
 * ruling M's red MEANS Gather is out of moves, so an action-less red is the truth about that case.
 */
export function remindOffered(person: Pick<GlancePerson, 'reasons'>): boolean {
  return !REMIND_WITHDRAWN.some((reason) => person.reasons.includes(reason));
}

/**
 * ⚠ THE REDS THIS DOOR IS FOR — GTC-189 slice 7b, ruling U.
 *
 * Slice 7a wrote `REMIND_WITHDRAWN` as a named list *"so slice 7b's door has one place to read
 * when it asks which reds am I the door for"*. This is that read, and the relationship is
 * STRUCTURAL rather than asserted: the withdrawn list is spread FROM this one, so the door's
 * reasons cannot drift out of the set the remind was taken off. A fourth withdrawn reason that
 * is not a door reason stays a visible decision — `ATTENDANCE_NO` is exactly that, and it is
 * not this door's business: a guest who pulled out got their message.
 */
export const DOOR_REASONS = ['NOT_DELIVERED', 'UNREACHABLE'] as const;

/**
 * The reasons that withdraw the remind.
 *
 * A named list rather than three `includes` calls, so slice 7b's door has one place to read when it
 * asks *"which reds am I the door for"* — and so a fourth entry is a visible decision.
 */
const REMIND_WITHDRAWN = [
  'ATTENDANCE_NO',
  ...DOOR_REASONS,
  /*
   * [[GTC-251]] Q5 — the fifth, and a visible decision in this list's own terms: withdrawn for
   * `UNREACHABLE`'s reason (there is nothing to send a reminder to), and NOT a door reason, because
   * the ask arrived and the resend door would answer `NOTHING_FAILED` ([[GTC-336]]'s defect).
   */
  'CHASE_UNREACHABLE',
] as const;

/**
 * ⚠ AND SINCE SLICE 7b THE TWO NEW REDS HAVE AN ACTION AGAIN. Between 7a and this commit a
 * `NOT_DELIVERED` person had a red with no action at all — the founder's chosen order, and the
 * gap this closes.
 *
 * It keys on `reasons` for Ruling 23's reason, the same one `remindOffered` gives: slice 6d's
 * sticky red overlays `state` and deliberately leaves `reasons` alone, so `reasons` is the
 * un-overlaid truth.
 */
/*
 * ⚠ [[GTC-336]] Q1 (founder, 2026-09-30) — NEVER ON A CHILD'S CARD: *"The child's card stays red but
 * offers no door. It says whose message carried their ask, and you fix it from that person's card,
 * where the door already works."* A child is never a recipient, so the door has no row of theirs to
 * act on — on either reason. `householdRole` is required in the `Pick`, because an omitted field
 * would read as an adult and offer the door. The card's sentence is `carrierNote`.
 */
export function doorOffered(person: Pick<GlancePerson, 'reasons' | 'householdRole'>): boolean {
  if (isChildMembership(person.householdRole)) return false;
  return DOOR_REASONS.some((reason) => person.reasons.includes(reason));
}

/**
 * What a remind is about, in the words the template wants.
 *
 * THE UNSETTLED ROWS, NOT ALL OF THEM. A green row is one she has already agreed to;
 * naming it back at her is the wrong ask. With no unsettled row the phrase falls back to
 * the generic one V1's composer already uses, because an itemless person can still be
 * amber (Ruling 16) and the ask is still real.
 */
export function remindItemPhrase(items: readonly GlanceItem[]): string {
  const open = items.filter((i) => i.state !== 'GREEN').map((i) => i.name);
  if (open.length === 0) return 'your assigned items';
  if (open.length === 1) return open[0];
  return open.slice(0, 2).join(' and ');
}

/** The context the shared template needs and the payload does not carry. */
export interface GlanceRemindContext {
  eventName: string;
  eventDate: string;
}

/**
 * REMIND — the existing manual-nudge route, with the existing template.
 *
 * The body is exactly what that route already validates: one of its four variants, and a
 * non-empty message. The message is `getHostNudgeMessage`'s, so the words the glance sends
 * and the words V1 sends come from one place.
 */
export function remindRequest(
  eventId: string,
  person: Pick<GlancePerson, 'personId' | 'name' | 'items'>,
  context: GlanceRemindContext
): GlanceActionRequest {
  return {
    url: `/api/events/${eventId}/people/${person.personId}/nudge`,
    method: 'POST',
    body: {
      template: GLANCE_NUDGE_VARIANT,
      message: getHostNudgeMessage(GLANCE_NUDGE_VARIANT, {
        guestFirstName: person.name.split(' ')[0] || person.name,
        taskItem: remindItemPhrase(person.items),
        eventName: context.eventName,
        eventDate: context.eventDate,
      }),
    },
  };
}

/**
 * REASSIGN — the existing assign route.
 *
 * NO `reason` IS SENT. GTC-196 makes the why optional on this route and states that its
 * absence "is recorded as a gap in the history, not rejected". A reason box on the glance
 * would be a second thing to do before the action lands, and a fabricated constant would
 * be worse than the recorded gap — it would put words in her mouth in the ledger.
 */
export function reassignRequest(
  eventId: string,
  item: Pick<GlanceItem, 'itemId'>,
  toPersonId: string
): GlanceActionRequest {
  return { url: assignPath(eventId, item.itemId), method: 'POST', body: { personId: toPersonId } };
}

/**
 * [[GTC-495]] — THE ONE ASSIGN ADDRESS, written once. A reassign, a take-over, her yes and "Take me
 * off it" all reach this one route, so `tests/glance-actions-test.ts` still counts four `/api/`
 * addresses on this surface: the count is the invariant, and these are not new endpoints.
 */
function assignPath(eventId: string, itemId: string): string {
  return `/api/events/${eventId}/items/${itemId}/assign`;
}

/**
 * [[GTC-495]] — HER YES TO HER OWN ITEM: the assign route's PATCH (R8). The route decides: the host
 * only, her own item only, after the send only, a yes only.
 */
export function ownYesRequest(
  eventId: string,
  item: Pick<GlanceItem, 'itemId'>
): GlanceActionRequest {
  return { url: assignPath(eventId, item.itemId), method: 'PATCH', body: { response: 'ACCEPTED' } };
}

/**
 * [[GTC-495]] — "TAKE ME OFF IT": the assign route's existing DELETE, with no reason (R7: no "why"
 * box and no "are you sure"; she is the person being taken off). The item goes back unassigned.
 */
export function takeMeOffRequest(
  eventId: string,
  item: Pick<GlanceItem, 'itemId'>
): GlanceActionRequest {
  return { url: assignPath(eventId, item.itemId), method: 'DELETE', body: {} };
}

/**
 * TAKE OVER — a reassign to the host. The SAME request, deliberately.
 *
 * GTC-256 Ruling 9's self-pick is already the second exception in `mayHoldRow`, and the
 * route already applies it. "Take over" is a name for a destination, not a second
 * mechanism; `tests/glance-actions-test.ts` asserts the two requests are byte-identical so
 * that a future divergence has to be deliberate.
 */
export function takeOverRequest(
  eventId: string,
  item: Pick<GlanceItem, 'itemId'>,
  hostPersonId: string
): GlanceActionRequest {
  return reassignRequest(eventId, item, hostPersonId);
}

/**
 * Who may be offered this row, asked of the SHARED rule.
 *
 * `mayHoldRow` is GTC-171's rule and GTC-256's exemption in one function, and it is the
 * same function the route gates on — so the picker cannot offer a name the route will
 * refuse, and cannot hide one it would accept. No team comparison is written here; the
 * test asserts this file contains none.
 *
 * `exclude` is PRESENTATION ONLY — it drops names that already have their own control (the
 * host has the take-over button) or would be a no-op (the person who holds the row today).
 * It can only ever remove; it never widens what the rule allows.
 *
 * ⚠ AN `OUT` PERSON IS NOT OFFERED — RULING 18 (2026-09-01). "Handing an item to someone
 * who declined is a mistake the surface should not offer; Ruling 7's absence-recedes argues
 * the same way." Phase 4 shipped him in the picker as an unruled proposal; the founder ruled
 * him out.
 *
 * ⚠ AND IT IS A SURFACE FILTER ON THIS PICKER, NOT A ROUTE CHANGE — the ruling says so in
 * those words. Attendance gates no assignment anywhere in the tree and nothing was added to
 * make it one: a host who genuinely wants to hand a row to someone who declined (they are
 * dropping it off anyway) still does it through the plan's own assignment UI, and the route
 * still takes it. `tests/glance-actions-test.ts` asserts BOTH halves — the picker refuses
 * him, and the route accepts him — because the split is the point and looks like an
 * inconsistency without them. "If that split ever feels wrong in practice, it gets its own
 * ruling."
 *
 * ⚠ IT CATCHES OUT AND NOTHING ELSE. A don't-chase person is still offered: the mark
 * suppresses CHASING, never HOLDING, and Ruling 14's grey says nothing about whether someone
 * can be given a job.
 */
export function reassignCandidates(
  pool: readonly GlanceAssignable[],
  item: Pick<GlanceItem, 'kind' | 'teamId'>,
  actorRole: AssignActorRole,
  hostPersonId: string,
  exclude: readonly string[] = []
): GlanceAssignable[] {
  return pool.filter(
    (candidate) =>
      !exclude.includes(candidate.personId) &&
      // Ruling 18. Above `mayHoldRow` rather than inside it: that module is the ASSIGNMENT
      // rule and answers "may this person hold this row" for every caller in the tree, which
      // an out person still may. This is one picker declining to propose it.
      candidate.state !== 'OUT' &&
      mayHoldRow(
        { personId: candidate.personId, role: candidate.role, teamId: candidate.teamId },
        { kind: item.kind, teamId: item.teamId },
        actorRole,
        hostPersonId
      )
  );
}

/**
 * Ask a route, and report what it said.
 *
 * A ROUTE'S REFUSAL IS SHOWN AS THE ROUTE'S. The error text is passed through rather than
 * rewritten: the routes already word their refusals for a host ("This person is recorded
 * as a child and cannot be messaged directly"), and a second wording here would be a
 * second place to keep them true.
 */
async function ask(
  request: GlanceActionRequest,
  note: string,
  movedBoard: boolean,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  const call = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await call(request.url, {
      method: request.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
    });
  } catch {
    return {
      ok: false,
      refusedAtSurface: false,
      status: null,
      error: 'Could not reach Gather. Nothing was sent.',
    };
  }

  if (response.ok) return { ok: true, note, movedBoard };

  let error = 'Something went wrong.';
  try {
    const body = (await response.json()) as { error?: string };
    if (typeof body?.error === 'string' && body.error.length > 0) error = body.error;
  } catch {
    /* some refusals have no body */
  }
  return { ok: false, refusedAtSurface: false, status: response.status, error };
}

/**
 * REMIND.
 *
 * The refusal is checked BEFORE the request is built, so a marked person produces no
 * network call at all — which is the form Ruling 14 has to take if it is a rule about the
 * system rather than a disabled button.
 *
 * ⚠ AND IT DOES NOT CLAIM THE BOARD WILL MOVE. A nudge changes no state; the strip stays
 * exactly as red as it was until the person answers. `CATCH_UP_NOTE` is deliberately absent
 * here, and `movedBoard` is false — a board that repainted for a remind would be repainting
 * nothing, and saying it was catching up would promise a change that has not happened.
 *
 * ⚠ SUPERSEDED, NOT DELETED: until slice 6e this said `STALE_NOTE` was absent because "reload
 * to see it" would promise a change that had not happened. The reasoning survives the rename
 * exactly; only the sentence it applies to has moved.
 */
export async function remind(
  eventId: string,
  person: Pick<GlancePerson, 'personId' | 'name' | 'items' | 'nudgeMark'>,
  context: GlanceRemindContext,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  const refusal = remindRefusal(person);
  if (refusal !== null) {
    return { ok: false, refusedAtSurface: true, status: null, error: refusal };
  }
  return ask(
    remindRequest(eventId, person, context),
    'Nudged. Nothing here changes until they reply.',
    // A nudge changes no state, so there is nothing for the board to catch up to. Refreshing
    // for it would repaint an identical board — and would say, wrongly, that something moved.
    false,
    deps
  );
}

/*
 * ── [[GTC-251]] SLICE 251c — THE HAND-BACK, FROM "GONE QUIET" ──────────────────────────────
 *
 * Founder ruling Q3: from the red, the host hands a guest back to Gather with one, two or three more
 * reminders. W2, ruled 2026-09-30, is below. Ruling 1's test (4.6): the panel shows no count and no
 * date for it — only the line, the three choices, and what happened.
 */
export const HAND_BACK_LEAD = 'Want me to keep trying?';
export const HAND_BACK_CHOICES: readonly { reminders: number; label: string }[] = [
  { reminders: 1, label: '1 more nudge' },
  { reminders: 2, label: '2 more nudges' },
  { reminders: 3, label: '3 more nudges' },
];
export const HAND_BACK_DONE = "Handed back. I'll send the next one soon.";

/**
 * [[GTC-350]] plan ruling Q-D (2026-10-02): *"for a guest who replied, the lead reads "Want me to
 * carry on reminding them?". "Gone quiet" keeps "Want me to keep trying?". The choices and "Handed
 * back. I'll send the next one soon." stay W2's."*
 */
export const HAND_BACK_LEAD_REPLIED = 'Want me to carry on nudging them?';

/**
 * The reds a hand-back is for: "gone quiet" ([[GTC-251]] Q3) and a text reply ([[GTC-350]] Q1). One
 * list, read by this surface and by the route (`handBackPerson`), so the two cannot disagree.
 */
export const HAND_BACK_REASONS = ['EXHAUSTED_SILENCE', 'REPLIED'] as const;

type HandBackSubject = Pick<GlancePerson, 'state' | 'reasons'> & {
  handBackChoices?: readonly number[];
};

/**
 * Only "gone quiet" and a reply are handed back. Keyed on `reasons`, Ruling 23's pattern: the other
 * reds are a cause Gather cannot remind its way past (nothing arrived, nowhere to send, a guest's
 * no, a row given back, a maybe run out), and the route re-derives the person before it writes.
 *
 * ⚠ [[GTC-350]] fix 1 — AND ONLY WHERE IT WOULD STILL SEND SOMETHING. The board's `handBackChoices`
 * is the door; empty means none (reminders off with nothing left to come, or a spent follow-up).
 */
export function handBackOffered(person: HandBackSubject): boolean {
  if (person.state !== 'RED') return false;
  if (!HAND_BACK_REASONS.some((r) => person.reasons.includes(r))) return false;
  return person.handBackChoices === undefined || person.handBackChoices.length > 0;
}

/** The choices this door offers: the board's, or all three where nothing narrowed them. */
export function handBackChoicesOf(person: HandBackSubject): readonly number[] {
  return person.handBackChoices ?? [1, 2, 3];
}

/** The lead line: the replied one for a reply, W2's for "gone quiet" (plan ruling Q-D). */
export function handBackLeadFor(person: Pick<GlancePerson, 'reasons'>): string {
  return person.reasons.includes('REPLIED') ? HAND_BACK_LEAD_REPLIED : HAND_BACK_LEAD;
}

/** HAND BACK. It moves the board: the red turns amber on the refresh, because Gather has a move. */
export async function handBack(
  eventId: string,
  person: Pick<GlancePerson, 'personId'>,
  reminders: number,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(
    {
      url: `/api/events/${eventId}/people/${person.personId}/hand-back`,
      method: 'POST',
      body: { reminders },
    },
    HAND_BACK_DONE,
    true,
    deps
  );
}

/** REASSIGN. */
export async function reassign(
  eventId: string,
  item: Pick<GlanceItem, 'itemId' | 'name'>,
  toPersonId: string,
  toName: string,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(
    reassignRequest(eventId, item, toPersonId),
    `Moved to ${toName}. ${CATCH_UP_NOTE}`,
    true,
    deps
  );
}

/**
 * RULING U'S DOOR — one endpoint, GET for the look and POST for the press.
 *
 * ⚠ ONE TEMPLATE LITERAL, DELIBERATELY. `tests/glance-actions-test.ts` counts the `/api/` paths
 * this file names, and the count is the invariant: how many endpoints this surface can reach.
 * Writing the path twice would read as two endpoints and would let the panel read one door and
 * press another.
 */
function doorPath(eventId: string, personId: string): string {
  return `/api/events/${eventId}/people/${personId}/resend`;
}

/**
 * THE LAST LOOK, FETCHED WHEN THE DOOR OPENS — founder answer 6, 2026-09-19:
 *
 * > Not on the board's payload. §3 fixed that wire's shape and a guest's contact details have
 * > never been on it; one panel wanting one field is not a reason to widen it.
 *
 * So `GlancePerson` still carries no address and no number, the board is still one server-
 * rendered paint, and the one panel that needs the field asks for it at the moment it is opened.
 */
export async function readDoorView(
  eventId: string,
  personId: string,
  deps: GlanceActionDeps = {}
): Promise<{ ok: true; view: DoorView } | { ok: false; error: string }> {
  const call = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await call(doorPath(eventId, personId), { method: 'GET' });
  } catch {
    return { ok: false, error: 'Could not reach Gather.' };
  }
  if (!response.ok) {
    let error = 'Something went wrong.';
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body?.error === 'string' && body.error.length > 0) error = body.error;
    } catch {
      /* some refusals have no body */
    }
    return { ok: false, error };
  }
  return { ok: true, view: (await response.json()) as DoorView };
}

/**
 * THE PRESS, PER PERSON. Ruling U's three actions are one request with three shapes, because
 * they are one mechanism: each writes a new `OutboundMessage` row and the dispatcher does the
 * rest. Three functions here would be three names for one call, which is what `takeOverRequest`
 * refused next door — *"a name for a destination, not a second mechanism"*.
 *
 * ⚠ `movedBoard` IS TRUE, AND THE BOARD REALLY DOES MOVE — which is not the case for a remind.
 * The new row is immediately the latest, it carries no end state, so the red clears to amber on
 * the refresh this dispatches. Honest by amber's own definition: Gather has a next move and the
 * row is waiting for the cron. `RESEND_NOTES` says "sending", never "sent", for the other half
 * of the same honesty.
 */
export async function resendAsk(
  eventId: string,
  personId: string,
  action: ResendAction,
  email: string | null = null,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(
    {
      url: doorPath(eventId, personId),
      method: 'POST',
      body: { action, email },
    },
    `${RESEND_NOTES[action]} ${CATCH_UP_NOTE}`,
    true,
    deps
  );
}

/** [[GTC-387]] W7's first sentence: a contact-box save that queued their invitation. */
export const SAVED_AND_SENDING = 'Saved, and sending their invitation.';

/**
 * [[GTC-387]] — THE CONTACT BOX ON RULING M'S RED: the door's EDIT, carrying an email and a
 * mobile. The same endpoint as the look and the other presses (`doorPath`), so the surface still
 * reaches one door.
 *
 * Its own call rather than `ask`, because the answer decides the words: the route says whether
 * an invitation was queued (Q2 b). Queued, W7 and the board moves; a mobile saved with texting off,
 * W33 and nothing moves (Ruling 25: only an action that moved the board asks for the refresh). A
 * refusal is the route's sentence, then "Nothing was saved." unless nothing was typed (Q3).
 */
export async function saveContact(
  eventId: string,
  personId: string,
  contact: { email: string; mobile: string },
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  const call = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await call(doorPath(eventId, personId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'EDIT', email: contact.email, mobile: contact.mobile }),
    });
  } catch {
    return {
      ok: false,
      refusedAtSurface: false,
      status: null,
      error: `Could not reach Gather. ${CONTACT_BOX_WORDS.nothingSaved}`,
    };
  }
  let body: { error?: string; code?: string; queued?: boolean } = {};
  try {
    body = await response.json();
  } catch {
    /* some refusals have no body */
  }
  if (!response.ok) {
    const words =
      typeof body.error === 'string' && body.error.length > 0
        ? body.error
        : 'Something went wrong.';
    return {
      ok: false,
      refusedAtSurface: false,
      status: response.status,
      error: boxRefusalLine(body.code, words),
    };
  }
  const queued = body.queued !== false;
  return {
    ok: true,
    note: queued ? `${SAVED_AND_SENDING} ${CATCH_UP_NOTE}` : CONTACT_BOX_WORDS.savedNoText,
    movedBoard: queued,
  };
}

/** [[GTC-495]] W6 — her yes, saved. The board catches up (R9). */
export async function answerOwnItem(
  eventId: string,
  item: Pick<GlanceItem, 'itemId' | 'name'>,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(ownYesRequest(eventId, item), `Saved. ${CATCH_UP_NOTE}`, true, deps);
}

/** [[GTC-495]] W7 — taken off her item, which is unassigned now. The board catches up (R9). */
export async function takeMeOff(
  eventId: string,
  item: Pick<GlanceItem, 'itemId' | 'name'>,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(takeMeOffRequest(eventId, item), `It’s unassigned now. ${CATCH_UP_NOTE}`, true, deps);
}

/** TAKE OVER — the same route, the host as the assignee. */
export async function takeOver(
  eventId: string,
  item: Pick<GlanceItem, 'itemId' | 'name'>,
  hostPersonId: string,
  deps: GlanceActionDeps = {}
): Promise<GlanceActionOutcome> {
  return ask(
    takeOverRequest(eventId, item, hostPersonId),
    `Yours now. ${CATCH_UP_NOTE}`,
    true,
    deps
  );
}
