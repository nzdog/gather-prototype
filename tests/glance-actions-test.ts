/**
 * GTC-192 (J1, phase 4) — tap-for-actions, the second layer.
 *
 * §3: "Behind a tap: all actions (remind, reassign, take over a silence) — looking never
 * becomes operating." This file proves the three actions reach the EXISTING routes and
 * their existing guards, and that the surface cannot reach around any of them.
 *
 * ── WHAT IS UNDER TEST IS THE WIRING, NOT THE DELIVERY ────────────────────────
 *
 * [[GTC-247]]: no send path in this environment authenticates — not Twilio, not TNZ, not
 * Resend. A manual nudge from this surface therefore FAILS AT THE PROVIDER, and that
 * failure is asserted rather than stubbed away. What is under test is that the guards fire
 * BEFORE the provider is reached and that nothing is logged as sent when nothing was.
 *
 * FOUR LAYERS:
 *  1. Pure — the action layer's refusals, its request shapes, and its candidate filter.
 *     No network, no database.
 *  2. Fetch spy — the action layer driven with an injected fetch, so "the surface refused
 *     before the network" is a COUNT OF CALLS rather than a claim about intent.
 *  3. HTTP — the real routes over the real server, with a real host session cookie. The
 *     assign and nudge routes read `cookies()`, so they cannot be driven in process (the
 *     reason tests/child-assignment-eligibility-test.ts gives); a round trip is the only
 *     honest proof that the action lands.
 *  4. Structural — the surface's source: one definition of the same-team rule, one
 *     definition of the mark, no second send path, no new API route, and reds tappable
 *     while nothing else is.
 *
 * Ruling 1's behaviour fence is NOT duplicated here — it lives in
 * `tests/glance-read-test.ts`, which this phase extends to the two new sources.
 *
 * Run: npm run test:glance-actions   (requires `npm run dev` on localhost:3000)
 * Destructive to its own created rows only; cleans up in finally.
 */

import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { getHostNudgeMessage } from '../src/lib/sms/nudge-templates';
import { SAME_TEAM_ERROR } from '../src/lib/assignment/same-team';
import { HOST_NOT_ADDRESSABLE_MESSAGE } from '../src/lib/eligibility/host-exclusion';

const prisma = new PrismaClient();

const TAG = 'GTC192P4';
const BASE = process.env.GLANCE_TEST_BASE_URL ?? 'http://localhost:3000';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let passed = 0;
let failed = 0;
const redAssertions: string[] = [];

function assert(phase: string, label: string, condition: boolean) {
  if (condition) {
    console.log(`\x1b[32m✓\x1b[0m [${phase}] ${label}`);
    passed++;
  } else {
    console.error(`\x1b[31m✗\x1b[0m [${phase}] ${label}`);
    failed++;
    redAssertions.push(`[${phase}] ${label}`);
  }
}

function ok(fn: () => boolean): boolean {
  try {
    return fn() === true;
  } catch {
    return false;
  }
}

function raw(rel: string): string {
  try {
    return readFileSync(join(__dirname, '..', rel), 'utf8');
  } catch {
    return '';
  }
}

/** Source with comments stripped — prose about a rule must not satisfy an assertion. */
function code(rel: string): string {
  return raw(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** A spy standing in for `fetch`. Records every call; answers whatever it is told to. */
function spyFetch(reply: { status: number; body: unknown }) {
  const calls: { url: string; init: any }[] = [];
  const impl = async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    } as any;
  };
  return { calls, impl: impl as unknown as typeof fetch };
}

/** A glance item, as the payload shapes one. */
function item(over: Record<string, unknown> = {}): any {
  return {
    itemId: 'i1',
    assignmentId: 'a1',
    name: 'The pavlova',
    critical: true,
    state: 'RED',
    reason: 'DECIDE_BY_EXPIRED',
    decideByAt: null,
    kind: 'ITEM',
    teamId: 't-mains',
    ...over,
  };
}

/** A glance person, as the payload shapes one. */
function person(over: Record<string, unknown> = {}): any {
  return {
    personEventId: 'pe1',
    personId: 'p1',
    name: 'Amelia Turner',
    isHost: false,
    role: 'PARTICIPANT',
    teamId: 't-mains',
    householdRole: 'PRIMARY_CONTACT',
    nudgeMark: null,
    state: 'RED',
    reasons: ['DECIDE_BY_EXPIRED'],
    nextNudgeAt: null,
    items: [item()],
    ...over,
  };
}

const POOL = [
  { personId: 'p1', name: 'Amelia Turner', role: 'PARTICIPANT', teamId: 't-mains', state: 'RED' },
  {
    personId: 'p2',
    name: 'Charlotte Turner',
    role: 'PARTICIPANT',
    teamId: 't-mains',
    state: 'GREEN',
  },
  {
    personId: 'p3',
    name: 'Dessie Nguyen',
    role: 'PARTICIPANT',
    teamId: 't-desserts',
    state: 'AMBER',
  },
  { personId: 'host', name: 'Kate Whittaker', role: 'HOST', teamId: null, state: 'GREEN' },
];

/** Ruling 18's subject: on the item's own team, and out. */
const RAY_OUT = {
  personId: 'p-out',
  name: 'Ray Dalton',
  role: 'PARTICIPANT',
  teamId: 't-mains',
  state: 'OUT',
};
/** And the person Ruling 18 must NOT catch: the same team, marked, but still coming. */
const AOIFE_GREY = {
  personId: 'p-grey',
  name: 'Aoife OBrien',
  role: 'PARTICIPANT',
  teamId: 't-mains',
  state: 'NOT_CHASED',
};
const POOL_WITH_OUT = [...POOL, RAY_OUT, AOIFE_GREY];

const CTX = { eventName: 'Christmas', eventDate: 'Thursday 25 December' };

async function main() {
  const createdEventIds: string[] = [];
  const createdPersonIds: string[] = [];
  const createdUserIds: string[] = [];

  let A: any = null; // src/lib/glance/actions
  const modules: [string, () => Promise<unknown>, (m: unknown) => void][] = [
    ['src/lib/glance/actions', () => import('../src/lib/glance/actions'), (m) => (A = m)],
  ];
  for (const [name, load, set] of modules) {
    try {
      set(await load());
    } catch (e) {
      console.error(`  (module not loadable: ${name} — ${(e as Error).message})`);
    }
  }

  try {
    // ══ LAYER 1 — the action layer, pure ═════════════════════════════════
    //
    // RULING 14 AT THE ACTION LAYER. Greys are not tappable this phase, so a marked
    // person cannot reach these functions through the screen. The refusal is asserted
    // anyway because Ruling 14 is a rule about the system, not about one screen's
    // buttons: "the fix-it action a red would offer is the exact thing the mark forbids."
    assert(
      'Ruling 14',
      "a don't-chase person is REFUSED the remind — the mark forbids the fix-it action",
      ok(() => typeof A.remindRefusal(person({ nudgeMark: 'DONT_CHASE' })) === 'string')
    );
    assert(
      'Ruling 14',
      'and the refusal SAYS WHY — the host is told the mark, not given a dead button',
      ok(() => /don't-nudge/i.test(A.remindRefusal(person({ nudgeMark: 'DONT_CHASE' }))))
    );
    assert(
      'Ruling 14',
      'it keys on the MARK, not on the strip colour — a RED person carrying the mark is still refused',
      ok(() => A.remindRefusal(person({ state: 'RED', nudgeMark: 'DONT_CHASE' })) !== null)
    );
    assert(
      'Ruling 14',
      'GENTLE is a volume control, not an off-switch — it is NOT refused',
      ok(() => A.remindRefusal(person({ nudgeMark: 'GENTLE' })) === null)
    );
    assert(
      'Ruling 14',
      'and an unmarked person is not refused',
      ok(() => A.remindRefusal(person({ nudgeMark: null })) === null)
    );

    // The requests. Each names an EXISTING route — this phase wires doors.
    assert(
      'existing routes',
      'REMIND posts to the existing manual-nudge route, unchanged',
      ok(() => {
        const r = A.remindRequest('ev1', person(), CTX);
        return r.method === 'POST' && r.url === '/api/events/ev1/people/p1/nudge';
      })
    );
    assert(
      'existing routes',
      'and its body is the shape that route already validates — a valid variant plus a message',
      ok(() => {
        const b = A.remindRequest('ev1', person(), CTX).body;
        return (
          ['warm', 'casual', 'gentle', 'direct'].includes(b.template) &&
          typeof b.message === 'string' &&
          b.message.trim().length > 0
        );
      })
    );
    assert(
      'one definition',
      'the message IS the shared host-nudge template — the surface writes no copy of its own',
      ok(() => {
        const b = A.remindRequest('ev1', person(), CTX).body;
        return (
          b.message ===
          getHostNudgeMessage(b.template, {
            guestFirstName: 'Amelia',
            taskItem: 'The pavlova',
            eventName: CTX.eventName,
            eventDate: CTX.eventDate,
          })
        );
      })
    );
    assert(
      'existing routes',
      'REASSIGN posts to the existing item-assign route, with the new holder',
      ok(() => {
        const r = A.reassignRequest('ev1', item(), 'p2');
        return (
          r.method === 'POST' &&
          r.url === '/api/events/ev1/items/i1/assign' &&
          r.body.personId === 'p2'
        );
      })
    );
    assert(
      'Ruling 9',
      'TAKE OVER is a reassign to the host — the SAME request, not a second mechanism',
      ok(() => {
        const t = A.takeOverRequest('ev1', item(), 'host');
        const r = A.reassignRequest('ev1', item(), 'host');
        return JSON.stringify(t) === JSON.stringify(r);
      })
    );

    // The candidate filter, through the SHARED same-team rule.
    assert(
      'same-team',
      'a candidate on the item’s own team is offered',
      ok(() =>
        A.reassignCandidates(POOL, item(), 'HOST', 'host', []).some((p: any) => p.personId === 'p2')
      )
    );
    // ⚠ INVERTED 29 Nov 2026 BY [[GTC-492]], NOT DELETED. This read "a candidate on ANOTHER team is
    // not — GTC-171’s coordinator scoping, unchanged" with the HOST picking. The founder's rulings,
    // verbatim: "That's a bug we need to fix. Take the teams out of it all together", then "A"
    // (the fence only; it names the board's reassign picker). The coordinator scoping it named is
    // pinned by the companion below, unchanged (GTC-492 Q1).
    assert(
      'same-team',
      'GTC-492: a candidate on ANOTHER team is offered when the host is picking',
      ok(() =>
        A.reassignCandidates(POOL, item(), 'HOST', 'host', []).some((p: any) => p.personId === 'p3')
      )
    );
    assert(
      'same-team',
      'and NOT when a coordinator is picking — GTC-171’s coordinator scoping, unchanged',
      ok(
        () =>
          !A.reassignCandidates(POOL, item(), 'COORDINATOR', 'host', []).some(
            (p: any) => p.personId === 'p3'
          )
      )
    );
    assert(
      'same-team',
      'a TASK row admits everyone — the rule has no referent for a team nobody can join',
      ok(() => A.reassignCandidates(POOL, item({ kind: 'TASK' }), 'HOST', 'host', []).length === 4)
    );
    assert(
      'Ruling 9',
      'the host is eligible when SHE is picking — the self-pick exemption, not a widened rule',
      ok(() =>
        A.reassignCandidates(POOL, item(), 'HOST', 'host', []).some(
          (p: any) => p.personId === 'host'
        )
      )
    );
    assert(
      'Ruling 9',
      'and NOT when a coordinator is picking — the exemption is conditioned on the actor',
      ok(
        () =>
          !A.reassignCandidates(POOL, item(), 'COORDINATOR', 'host', []).some(
            (p: any) => p.personId === 'host'
          )
      )
    );
    assert(
      'same-team',
      'the exclusion list is presentation only — it removes names, it never widens the rule',
      ok(() => {
        const all = A.reassignCandidates(POOL, item(), 'HOST', 'host', []);
        const some = A.reassignCandidates(POOL, item(), 'HOST', 'host', ['p2']);
        return some.length === all.length - 1 && !some.some((p: any) => p.personId === 'p2');
      })
    );

    // ── RULING 31 (2026-09-10): a person who has answered NO is not offered a REMIND ──
    //
    // Verbatim: "Filter it at this surface only, following Ruling 18's precedent. Not
    // resolveManualNudgeRecipient — that changes V1, and Ruling 19 is the precedent that I make
    // that call, not that it gets made in passing… a door that tells her a person has pulled out
    // and offers to remind them is the screen contradicting itself inside one panel. She is not
    // being stopped from doing anything — the route is unchanged and every other path to it
    // remains — the glance simply stops offering it in the one place it has just said the
    // opposite."
    //
    // ⚠ THIS IS A SURFACE FILTER, IN RULING 18'S OWN WORDS, AND NOT A ROUTE CHANGE. The boundary
    // is asserted in BOTH directions, because a split looks like an inconsistency without them:
    // the surface declines to offer, and layer 3 below proves the ROUTE still accepts the remind
    // and fails only at the provider. `resolveManualNudgeRecipient` is untouched, so V1's
    // composer behaves exactly as it did.
    //
    // ⚠ IT KEYS ON `reasons`, NOT ON `state`, AND THAT IS RULING 23's OVERLAY MAKING ITSELF
    // USEFUL. The only way an OUT person has a door at all is slice 6d's sticky red, which sets
    // `state: 'RED'` and DELIBERATELY leaves `reasons` alone — so `reasons` is the un-overlaid
    // truth and is the one thing at this surface that still knows she answered no.
    // `derivePersonState` pairs `ATTENDANCE_NO` with OUT and with nothing else, so this fires
    // exactly on the overlaid reversal: the one place the panel has just said the opposite.
    const offeredBuilt = ok(() => typeof A.remindOffered === 'function');
    assert(
      'Ruling 31',
      'THE GATE — `remindOffered` is exported from the action layer (every Ruling 31 assertion below is anded with this)',
      offeredBuilt
    );
    assert(
      'Ruling 31',
      'A PERSON WHO HAS ANSWERED NO IS NOT OFFERED THE REMIND — the panel stops offering what it has just contradicted',
      offeredBuilt && ok(() => A.remindOffered(person({ reasons: ['ATTENDANCE_NO'] })) === false)
    );

    /*
     * ── GTC-189 SLICE 7a — THE BOUNCE DOOR REPLACES THE REMIND ────────────────────
     *
     * Founder ruling, 2026-09-19: **the bounce door REPLACES remind on both new reds, not beside
     * it.** Verbatim: *"Two ways to do nearly the same thing, one of which does not know the address
     * is dead and does not go through the dispatcher, is the board offering her a tap that wastes her
     * time and tells her nothing."*
     *
     * ⚠ THIS WAS A LIVE DEFECT THE NEW REDS WOULD HAVE CREATED, and it is worth naming as that
     * rather than as a refinement. `remindOffered` refused exactly ONE case, so without this a
     * NOT_DELIVERED person would be offered a remind that emails the address which just bounced, and
     * an UNREACHABLE person would be offered one with no address at all.
     */
    assert(
      'slice 7a',
      '⚠ A NOT_DELIVERED PERSON IS NOT OFFERED THE REMIND — it would email the address that just ' +
        'bounced, through the nudge route, without knowing it is dead',
      offeredBuilt && ok(() => A.remindOffered(person({ reasons: ['NOT_DELIVERED'] })) === false)
    );
    assert(
      'slice 7a',
      "⚠ AND NEITHER IS AN UNREACHABLE ONE — there is no address to send to, and ruling M's red means " +
        'Gather is out of moves. A tap that cannot work is worse than no tap',
      offeredBuilt && ok(() => A.remindOffered(person({ reasons: ['UNREACHABLE'] })) === false)
    );
    assert(
      'slice 7a',
      '⭐ AND THE WITHDRAWAL IS NARROW — a person carrying BOTH an expired maybe and a delivery ' +
        'failure is still not offered it, because the dead address is the binding fact; but the three ' +
        'older reds on their own are untouched. Without this pair the filter could be "offer nothing"',
      offeredBuilt &&
        ok(
          () =>
            A.remindOffered(person({ reasons: ['DECIDE_BY_EXPIRED', 'NOT_DELIVERED'] })) ===
              false &&
            A.remindOffered(person({ reasons: ['REVERSAL'] })) === true &&
            A.remindOffered(person({ reasons: ['DECIDE_BY_EXPIRED'] })) === true &&
            A.remindOffered(person({ reasons: ['EXHAUSTED_SILENCE'] })) === true
        )
    );
    // ⭐ THE DIFFERENTIAL. Without it, "not offered" is satisfiable by never offering at all.
    assert(
      'Ruling 31',
      '⭐ AND AN ORDINARY RED STILL IS — an expired maybe is offered the remind, so the filter catches the reversal and not the feature',
      offeredBuilt &&
        ok(
          () =>
            A.remindOffered(person({ reasons: ['DECIDE_BY_EXPIRED'] })) === true &&
            A.remindOffered(person({ reasons: ['EXHAUSTED_SILENCE'] })) === true
        )
    );
    assert(
      'Ruling 31',
      'IT CATCHES LEAVING AND NOT HANDING BACK — §8.6’s withdrawn claim is still offered a remind, because giving a row back is not pulling out',
      offeredBuilt && ok(() => A.remindOffered(person({ reasons: ['REVERSAL'] })) === true)
    );
    assert(
      'Ruling 31',
      'and it is NOT Ruling 14’s rule wearing a second hat — a don’t-chase person who is still coming is OFFERED the control and REFUSED it in words, which are two different facts',
      offeredBuilt &&
        ok(
          () =>
            A.remindOffered(person({ nudgeMark: 'DONT_CHASE' })) === true &&
            typeof A.remindRefusal(person({ nudgeMark: 'DONT_CHASE' })) === 'string'
        )
    );
    assert(
      'Ruling 31',
      'IT SAYS NOTHING — a boolean, not a message: there is nothing for her to change, and a paragraph explaining a non-problem is a lean-in Ruling 1 refuses',
      offeredBuilt &&
        ok(() => A.remindOffered(person({ reasons: ['ATTENDANCE_NO'] })) === false) &&
        !/not attending|has pulled out|cannot be reminded/i.test(code('src/lib/glance/actions.ts'))
    );

    // ── RULING 18 (2026-09-01): an OUT person is not offered ─────────────
    //
    // "Handing an item to someone who declined is a mistake the surface should not offer;
    // Ruling 7's absence-recedes argues the same way."
    //
    // ⚠ A SURFACE FILTER ON THIS PICKER, NOT A ROUTE CHANGE — the ruling says so in those
    // words, and the boundary is asserted in both directions: the picker refuses him here,
    // and the HTTP layer below proves the ROUTE still accepts him, because a host
    // reassigning to an out person deliberately (they are dropping it off anyway) stays
    // possible through the plan's own assignment UI.
    assert(
      'Ruling 18',
      'an OUT person on the item’s own team is NOT offered — the surface does not propose a mistake',
      ok(
        () =>
          !A.reassignCandidates(POOL_WITH_OUT, item(), 'HOST', 'host', []).some(
            (p: any) => p.personId === 'p-out'
          )
      )
    );
    assert(
      'Ruling 18',
      'and the filter is on OUT alone — a don’t-chase person on the team is STILL offered',
      ok(() =>
        A.reassignCandidates(POOL_WITH_OUT, item(), 'HOST', 'host', []).some(
          (p: any) => p.personId === 'p-grey'
        )
      )
    );
    assert(
      'Ruling 18',
      'the mark suppresses CHASING, never HOLDING — that distinction is the reason for the line above',
      ok(() => {
        const offered = A.reassignCandidates(POOL_WITH_OUT, item(), 'HOST', 'host', []).map(
          (p: any) => p.personId
        );
        return offered.includes('p-grey') && !offered.includes('p-out');
      })
    );
    assert(
      'Ruling 18',
      'and OUT is filtered on a TASK row too — the same-team exception does not reopen the door',
      ok(
        () =>
          !A.reassignCandidates(POOL_WITH_OUT, item({ kind: 'TASK' }), 'HOST', 'host', []).some(
            (p: any) => p.personId === 'p-out'
          )
      )
    );

    // ══ LAYER 2 — the spy: refusals happen BEFORE the network ════════════
    //
    // DIFFERENTIAL, NOT ABSOLUTE. "No request was issued" is trivially true of a module
    // that does not exist, so the marked person is asserted AGAINST the unmarked one: the
    // same function, the same spy shape, one call and zero calls.
    const refused = spyFetch({ status: 200, body: { success: true } });
    const refusedOutcome = A
      ? await A.remind('ev1', person({ nudgeMark: 'DONT_CHASE' }), CTX, { fetchImpl: refused.impl })
      : null;

    const sent = spyFetch({ status: 200, body: { success: true, contactMethod: 'sms' } });
    const sentOutcome = A ? await A.remind('ev1', person(), CTX, { fetchImpl: sent.impl }) : null;

    assert(
      'Ruling 14',
      'the refusal happens AT THE SURFACE — the marked person issues NO request, the unmarked one does',
      ok(() => refused.calls.length === 0 && sent.calls.length === 1)
    );
    assert(
      'Ruling 14',
      'and the outcome says so — refusedAtSurface, so a caller cannot mistake it for a 4xx',
      ok(() => refusedOutcome.ok === false && refusedOutcome.refusedAtSurface === true)
    );
    assert(
      'existing routes',
      'a chaseable person issues EXACTLY ONE request, to the existing nudge route',
      ok(() => sent.calls.length === 1 && sent.calls[0].url === '/api/events/ev1/people/p1/nudge')
    );
    // ⚠ PHASE 4's "reload" TRIO IS RETIRED HERE, IN 6e, WITH THE SUCCESSOR THE TICKET NAMED
    // BEFORE THE SLICE STARTED — Ruling 25, recorded at GTC-192 so "6e cannot delete the guard
    // quietly". This is the treatment phase 3 set and 6b and 6c both followed.
    //
    //   was:  the word "reload" is PRESENT on the two actions that move the board (REASSIGN,
    //         TAKE OVER) and ABSENT on the one that does not (REMIND)
    //   now:  an action that MOVES THE BOARD triggers an immediate refresh, and a REMIND still
    //         triggers none — the same differential, against the refresh rather than the word
    //   and:  these are NOT held-back guards and no slice retires them. The old pair held a
    //         line until polling arrived; this pair encodes Ruling 25 itself.
    //
    // ⚠ AND THE THIRD OF THE THREE IS THE REASON ALL THREE MOVE TOGETHER. The REMIND assertion
    // would not have gone RED — it would have gone VACUOUSLY GREEN, because once "reload" is
    // out of the vocabulary entirely, "the note does not say reload" is true of every string in
    // the file. A guard that cannot fail is worse than one that does.
    //
    // The successor is asserted on `movedBoard`, which is a FACT ON THE OUTCOME rather than a
    // side effect, so the differential is provable here with no DOM and no browser — and the
    // wiring from that fact to the actual refresh is asserted in `test:glance-replay`'s layer
    // 4e, on the surface that dispatches it and the island that listens.
    assert(
      'Ruling 25',
      'a REMIND MOVES NOTHING, so it triggers NO refresh — a nudge changes no state, and a board that repainted for it would be repainting nothing',
      ok(() => sentOutcome.ok === true && sentOutcome.movedBoard === false)
    );
    assert(
      'Ruling 25',
      'and it makes no staleness claim of any kind — the strip stays exactly as red as it was until they reply',
      ok(
        () =>
          sentOutcome.ok === true &&
          sentOutcome.note === 'Nudged. Nothing here changes until they reply.'
      )
    );

    const moved = spyFetch({ status: 200, body: { assignment: { id: 'a2' } } });
    const movedOutcome = A
      ? await A.reassign('ev1', item(), 'p2', 'Charlotte Turner', { fetchImpl: moved.impl })
      : null;
    assert(
      'existing routes',
      'REASSIGN issues exactly one request, to the existing assign route',
      ok(() => moved.calls.length === 1 && moved.calls[0].url === '/api/events/ev1/items/i1/assign')
    );
    assert(
      'Ruling 25',
      'REASSIGN MOVES THE BOARD, so it triggers an IMMEDIATE refresh — she does not wait up to 20s for the next poll to see what she just did',
      ok(() => movedOutcome.ok === true && movedOutcome.movedBoard === true)
    );

    const took = spyFetch({ status: 200, body: { assignment: { id: 'a3' } } });
    const tookOutcome = A
      ? await A.takeOver('ev1', item(), 'host', { fetchImpl: took.impl })
      : null;
    assert(
      'existing routes',
      'TAKE OVER issues exactly one request, to the same existing assign route',
      ok(() => took.calls.length === 1 && took.calls[0].url === '/api/events/ev1/items/i1/assign')
    );
    assert(
      'Ruling 25',
      'and TAKE OVER too — the third of the trio, so the differential is two-moves-one-does-not rather than a single case',
      ok(() => tookOutcome.ok === true && tookOutcome.movedBoard === true)
    );
    // THE DIFFERENTIAL, IN ONE EXPRESSION. Read separately, "remind is false" could be
    // satisfied by a field that is false everywhere. Read against the two that are true, it
    // cannot.
    assert(
      'Ruling 25',
      'THE DIFFERENTIAL — exactly two of the three actions move the board, and the one that does not is the one that changes no state',
      ok(
        () =>
          [movedOutcome, tookOutcome, sentOutcome].filter(
            (o: any) => o.ok === true && o.movedBoard === true
          ).length === 2 && sentOutcome.movedBoard === false
      )
    );
    assert(
      'Ruling 25',
      'and NO ACTION SAYS "reload" ANY MORE — the copy is not replaced with weaker copy, it is replaced with the board being right',
      ok(
        () =>
          ![movedOutcome, tookOutcome, sentOutcome].some(
            (o: any) => o.ok === true && /reload/i.test(o.note)
          ) && !/reload/i.test(code('src/lib/glance/actions.ts'))
      )
    );

    const refusedByRoute = spyFetch({ status: 403, body: { error: 'nope' } });
    const routeOutcome = A
      ? await A.remind('ev1', person(), CTX, { fetchImpl: refusedByRoute.impl })
      : null;
    assert(
      'guards',
      'a route refusal is surfaced as the ROUTE’s refusal — not swallowed, not relabelled',
      ok(
        () =>
          routeOutcome.ok === false &&
          routeOutcome.refusedAtSurface === false &&
          routeOutcome.status === 403 &&
          routeOutcome.error === 'nope'
      )
    );

    assert(
      'no new surface',
      'no action ever posts to a glance path — the surface owns no endpoint of its own',
      ok(() => {
        const calls = [...refused.calls, ...sent.calls, ...moved.calls, ...took.calls];
        return calls.length === 3 && calls.every((c) => !/glance/.test(c.url));
      })
    );

    // ══ LAYER 3 — the real routes, over HTTP ═════════════════════════════
    //
    // `requireEventRole` reads a session cookie, so these cannot be driven in process.
    //
    // The probe is the GLANCE ROUTE ITSELF, unauthenticated: 401 proves the app is serving
    // routes AND that the guard is live. A 500 from a stale `.next` would answer too, which
    // is why "did it answer" is not the question asked.
    let probeStatus = 0;
    try {
      probeStatus = (await fetch(`${BASE}/api/events/none/glance`)).status;
    } catch {
      probeStatus = 0;
    }
    assert(
      'http',
      `the dev server is healthy on ${BASE} — the glance route answers 401, not 500`,
      probeStatus === 401
    );

    const now = new Date();
    const user = await prisma.user.create({ data: { email: `${TAG}-${Date.now()}@example.com` } });
    createdUserIds.push(user.id);
    const token = randomBytes(24).toString('hex');
    await prisma.session.create({
      data: { userId: user.id, token, expiresAt: new Date(now.getTime() + DAY) },
    });
    const COOKIE = { Cookie: `session=${token}`, 'Content-Type': 'application/json' };

    const hostPerson = await prisma.person.create({
      data: {
        name: `${TAG} Kate`,
        email: `${TAG}-kate-${Date.now()}@example.com`,
        userId: user.id,
      },
    });
    createdPersonIds.push(hostPerson.id);

    const event = await prisma.event.create({
      data: {
        name: `${TAG} phase 4`,
        startDate: new Date(now.getTime() + 100 * HOUR),
        endDate: new Date(now.getTime() + 130 * HOUR),
        hostId: hostPerson.id,
        status: 'CONFIRMING',
        sentAt: new Date(now.getTime() - 10 * DAY),
      },
    });
    createdEventIds.push(event.id);
    await prisma.eventRole.create({
      data: { userId: user.id, eventId: event.id, role: 'HOST' },
    });

    const mains = await prisma.team.create({ data: { eventId: event.id, name: `${TAG} Mains` } });
    const desserts = await prisma.team.create({
      data: { eventId: event.id, name: `${TAG} Desserts` },
    });

    await prisma.personEvent.create({
      data: {
        personId: hostPerson.id,
        eventId: event.id,
        role: 'HOST',
        householdRole: 'PRIMARY_CONTACT',
        sentAt: new Date(now.getTime() - 10 * DAY),
      },
    });

    async function guest(name: string, teamId: string | null, over: Record<string, unknown> = {}) {
      const p = await prisma.person.create({
        data: {
          name: `${TAG} ${name}`,
          email: `${TAG}-${name}-${Date.now()}@example.com`,
          phoneNumber: '+64211234567',
        },
      });
      createdPersonIds.push(p.id);
      await prisma.personEvent.create({
        data: {
          personId: p.id,
          eventId: event.id,
          role: 'PARTICIPANT',
          teamId,
          householdRole: 'GUEST',
          sentAt: new Date(now.getTime() - 10 * DAY),
          ...over,
        },
      });
      return p;
    }

    const amelia = await guest('Amelia', mains.id);
    const charlotte = await guest('Charlotte', mains.id);
    const dessie = await guest('Dessie', desserts.id);
    const kid = await guest('Kid', mains.id, { householdRole: 'CHILD' });

    const pavlova = await prisma.item.create({
      data: { teamId: mains.id, name: `${TAG} pavlova`, kind: 'ITEM', critical: true },
    });
    await prisma.assignment.create({
      data: { itemId: pavlova.id, personId: amelia.id, response: 'PENDING' },
    });

    async function post(path: string, body: unknown, headers: Record<string, string>) {
      const res = await fetch(`${BASE}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      let json: any = null;
      try {
        json = await res.json();
      } catch {
        /* some responses have no body */
      }
      return { status: res.status, json };
    }

    const ASSIGN = `/api/events/${event.id}/items/${pavlova.id}/assign`;
    const NUDGE = (personId: string) => `/api/events/${event.id}/people/${personId}/nudge`;

    // ── The auth gate ─────────────────────────────────────────────────────
    const anonAssign = await post(ASSIGN, { personId: charlotte.id }, JSON_ONLY());
    assert(
      'auth gate',
      'the assign route refuses an unauthenticated caller — 401, before anything moves',
      anonAssign.status === 401
    );
    const anonNudge = await post(
      NUDGE(amelia.id),
      { template: 'warm', message: 'hi' },
      JSON_ONLY()
    );
    assert(
      'auth gate',
      'and so does the nudge route — 401, before any provider is reached',
      anonNudge.status === 401
    );
    const afterAnon = await prisma.assignment.findFirst({ where: { itemId: pavlova.id } });
    assert(
      'auth gate',
      'and nothing moved: the pavlova is still with the person who held it',
      anonAssign.status === 401 && anonNudge.status === 401 && afterAnon!.personId === amelia.id
    );

    // ── REASSIGN, round-tripped ───────────────────────────────────────────
    const reassigned = await post(ASSIGN, { personId: charlotte.id }, COOKIE);
    assert(
      'round trip',
      'REASSIGN lands through the existing route, with NO reason — a gap never blocks (GTC-196)',
      reassigned.status === 200
    );
    assert(
      'round trip',
      'and the row actually moved in the database',
      (await prisma.assignment.findFirst({ where: { itemId: pavlova.id } }))!.personId ===
        charlotte.id
    );

    // ── The same-team rule, reached through the door ─────────────────────
    //
    // ⚠ INVERTED 29 Nov 2026 BY [[GTC-492]], NOT DELETED. These two read "a person on another team
    // is REFUSED — GTC-171’s rule, reached through the door" (400 and `SAME_TEAM_ERROR`) and "and
    // the refusal changed nothing — the row is still where it was" (still Charlotte's), with the
    // HOST's cookie. The founder's rulings, verbatim: "That's a bug we need to fix. Take the teams
    // out of it all together", then "A" (a guest's team never stops a host or co-host giving them
    // a dish). The refusal a coordinator still meets is pinned in test:team-fence (D1, D4) and by
    // the pure companion above.
    const wrongTeam = await post(ASSIGN, { personId: dessie.id }, COOKIE);
    assert(
      'guards',
      'GTC-492: a person on another team is ACCEPTED when the host gives the row — the rule, reached through the door',
      wrongTeam.status === 200 && wrongTeam.json?.error !== SAME_TEAM_ERROR
    );
    assert(
      'guards',
      'and the row really moved — it is now with the person on the other team',
      (await prisma.assignment.findFirst({ where: { itemId: pavlova.id } }))!.personId === dessie.id
    );

    // ── TAKE OVER — Ruling 9's self-pick, already exempted ────────────────
    const takenOver = await post(ASSIGN, { personId: hostPerson.id }, COOKIE);
    assert(
      'Ruling 9',
      'TAKE OVER lands — the host holds the row, through the exemption already in the rule',
      takenOver.status === 200
    );
    assert(
      'Ruling 9',
      'and the database agrees — she holds it, and she is still on no team',
      (await prisma.assignment.findFirst({ where: { itemId: pavlova.id } }))!.personId ===
        hostPerson.id &&
        (await prisma.personEvent.findUnique({
          where: { personId_eventId: { personId: hostPerson.id, eventId: event.id } },
        }))!.teamId === null
    );

    // ── RULING 18's BOUNDARY — the ROUTE stays permissive ────────────────
    //
    // The picker will not offer Ray, and the route will still take him. That split is the
    // ruling's own instruction, and it is worth an assertion precisely because it looks
    // like an inconsistency: a host who genuinely wants to hand a row to someone who
    // declined (they are dropping it off anyway) does it through the plan's assignment
    // UI, and nothing in this phase closes that door. "If that split ever feels wrong in
    // practice, it gets its own ruling."
    const rayOut = await guest('RayOut', mains.id, { attendanceAnswer: 'NO' });
    const outAssign = await post(ASSIGN, { personId: rayOut.id }, COOKIE);
    assert(
      'Ruling 18 boundary',
      'the ROUTE still assigns to an OUT person — the filter is the surface’s, not the rule’s',
      outAssign.status === 200
    );
    assert(
      'Ruling 18 boundary',
      'and the row really moved to him — attendance gates no assignment anywhere in the tree',
      (await prisma.assignment.findFirst({ where: { itemId: pavlova.id } }))!.personId === rayOut.id
    );

    // ── REMIND — the guards fire BEFORE the provider ──────────────────────
    const childNudge = await post(NUDGE(kid.id), { template: 'warm', message: 'hi' }, COOKIE);
    assert(
      'guards',
      'the CHILD rule refuses the remind — §10.6 is absolute, and a host press is no exemption',
      childNudge.status === 403 && /child/i.test(childNudge.json?.error ?? '')
    );
    assert(
      'before the provider',
      'and NOTHING was logged as sent to the child — the guard fired before any send',
      childNudge.status === 403 &&
        (await prisma.inviteEvent.count({
          where: { eventId: event.id, personId: kid.id },
        })) === 0
    );

    const hostNudge = await post(NUDGE(hostPerson.id), { template: 'warm', message: 'hi' }, COOKIE);
    assert(
      'guards',
      'the HOST cannot be reminded, including by herself — GTC-256 Ruling 5',
      hostNudge.status === 403 && hostNudge.json?.error === HOST_NOT_ADDRESSABLE_MESSAGE
    );
    assert(
      'before the provider',
      'and nothing was logged as sent to her either',
      hostNudge.status === 403 &&
        (await prisma.inviteEvent.count({
          where: { eventId: event.id, personId: hostPerson.id },
        })) === 0
    );

    // ── RULING 19 (2026-09-01) — the ROUTE now refuses the mark too ──────
    //
    // Until this ruling the surface's refusal was the ONLY one: the route had never gated
    // a host's own press. It does now, and this asserts it through the same HTTP door the
    // glance uses — so the surface's own `remindRefusal` becomes belt-and-braces (the
    // treatment the child rule already gets) rather than the single point of failure.
    const marked = await guest('Marked', mains.id, { nudgeMark: 'DONT_CHASE' });
    const markedNudge = await post(NUDGE(marked.id), { template: 'warm', message: 'hi' }, COOKIE);
    assert(
      'Ruling 19',
      'the ROUTE refuses a marked person — 403, whichever surface pressed the button',
      markedNudge.status === 403 && /don't-nudge/i.test(markedNudge.json?.error ?? '')
    );
    assert(
      'before the provider',
      'and nothing was logged as sent to them — the gate fires before any send',
      markedNudge.status === 403 &&
        (await prisma.inviteEvent.count({
          where: { eventId: event.id, personId: marked.id },
        })) === 0
    );

    // ── RULING 31's BOUNDARY — the ROUTE stays permissive ────────────────
    //
    // The mirror of Ruling 18's boundary, and it exists for the same reason: the ruling says
    // "she is not being stopped from doing anything — the route is unchanged and every other
    // path to it remains." So the route must NOT have grown an attendance gate, and the way to
    // prove it is to drive a remind at a guest who has answered NO and show the refusal is the
    // PROVIDER's (502, [[GTC-247]]) rather than a 403 about attendance.
    const goneOut = await guest('GoneOut', mains.id, { attendanceAnswer: 'NO' });
    const outNudge = await post(NUDGE(goneOut.id), { template: 'warm', message: 'hi' }, COOKIE);
    assert(
      'Ruling 31 boundary',
      'the ROUTE still accepts a remind for a guest who answered NO — it reaches the provider and fails THERE, so the filter is the surface’s and not the rule’s',
      outNudge.status === 502
    );
    assert(
      'Ruling 31 boundary',
      'and it is NOT refused on attendance grounds — no 403, and nothing in the refusal is about coming or not coming',
      outNudge.status !== 403 && !/attend|coming|pulled out/i.test(outNudge.json?.error ?? '')
    );

    // ── REMIND — the honest provider failure ([[GTC-247]]) ────────────────
    const realNudge = await post(
      NUDGE(amelia.id),
      A ? A.remindRequest(event.id, person({ personId: amelia.id }), CTX).body : {},
      COOKIE
    );
    assert(
      'GTC-247',
      'a real remind reaches the provider and FAILS there — 502, not a stubbed success',
      realNudge.status === 502
    );
    assert(
      'GTC-247',
      'and the route never claims it sent — no NUDGE_SENT_HOST is logged for a failed send',
      realNudge.status === 502 &&
        (await prisma.inviteEvent.count({
          where: { eventId: event.id, personId: amelia.id, type: 'NUDGE_SENT_HOST' },
        })) === 0
    );

    // ── [[GTC-274]] — THE EMAIL LEG, ASSERTED RATHER THAN AVOIDED ─────────
    //
    // Every guest above has a +64 number, so the route's chooser picks SMS and this suite never
    // reached the email sender. That containment was two coincidences (the fixtures' phones and
    // an absent TNZ token), and GTC-274 recorded that one email-only guest would have sent a real
    // email from this server. So here is that guest. The server is never live, so the email stops
    // inside it; the assertions are what hold that, not the fixtures.
    const mailOnly = await prisma.person.create({
      data: {
        name: `${TAG} MailOnly`,
        email: `${TAG}-MailOnly-${Date.now()}@example.com`,
        phoneNumber: null,
      },
    });
    createdPersonIds.push(mailOnly.id);
    await prisma.personEvent.create({
      data: {
        personId: mailOnly.id,
        eventId: event.id,
        role: 'PARTICIPANT',
        teamId: mains.id,
        householdRole: 'GUEST',
        sentAt: new Date(now.getTime() - 10 * DAY),
      },
    });
    const mailNudge = await post(
      NUDGE(mailOnly.id),
      { template: 'warm', message: 'an email that must not leave' },
      COOKIE
    );
    assert(
      'GTC-274',
      "an EMAIL-ONLY guest's remind reaches the email sender and is refused there — 502, never sent",
      mailNudge.status === 502
    );
    assert(
      'GTC-274',
      'and nothing claims it sent — no NUDGE_SENT_HOST is logged for the email-only guest',
      (await prisma.inviteEvent.count({
        where: { eventId: event.id, personId: mailOnly.id, type: 'NUDGE_SENT_HOST' },
      })) === 0
    );

    // ══ LAYER 4 — the structural fences ══════════════════════════════════
    let remindScope = '';
    const actionsSrc = code('src/lib/glance/actions.ts');
    const surfaceSrc = code('src/components/glance/PersonSurface.tsx');
    const boardSrc = code('src/components/glance/GlanceBoard.tsx');
    const nudgeRouteSrc = code('src/app/api/events/[id]/people/[personId]/nudge/route.ts');
    const assignRouteSrc = code('src/app/api/events/[id]/items/[itemId]/assign/route.ts');
    const sourcesExist = [actionsSrc, surfaceSrc, boardSrc].every((s) => s.length > 0);

    assert('phase 4 source', 'the action layer and the surface both exist', sourcesExist);
    assert(
      'one definition',
      'the action layer reads the same-team rule from src/lib/assignment/same-team.ts',
      sourcesExist && /from '@\/lib\/assignment\/same-team'/.test(actionsSrc)
    );
    assert(
      'one definition',
      'and writes no team comparison of its own — no second copy of GTC-171’s rule',
      sourcesExist && !/teamId\s*===|teamId\s*!==/.test(actionsSrc)
    );
    assert(
      'one definition',
      'it reads the mark through isChaseable — the predicate the auto-sweeps already use',
      sourcesExist && /isChaseable/.test(actionsSrc)
    );
    // The QUOTED literal, not the bare word — see the same note in
    // tests/nudge-cadence-controls-test.ts. Ruling 19 gave the refusal a shared message
    // constant whose name contains the mark, and importing it is the opposite of copying it.
    assert(
      'one definition',
      "and never spells 'DONT_CHASE' as a literal — that would be a second definition",
      sourcesExist && !/['\"`]DONT_CHASE['\"`]/.test(actionsSrc)
    );
    assert(
      'one definition',
      'the message comes from the shared template module, not from copy written here',
      sourcesExist &&
        /getHostNudgeMessage/.test(actionsSrc) &&
        !/just checking in|Quick one|gentle reminder|confirming you/i.test(actionsSrc)
    );
    /*
     * ⚠ THE ANCHOR MOVED AT GTC-189 SLICE 7b, AND IT MOVED TO BE STRICTER RATHER THAN TO LET
     * SOMETHING THROUGH. Until then this matched the bare word `resend`, which is the EMAIL
     * PROVIDER'S BRAND NAME — and ruling U's door calls its own actions "resend", so the fence
     * was about to fail for the wrong reason on the day its subject changed. That is 5f's own
     * finding about controls, arriving at a fence: *"a control's anchor should outlive the slice
     * it was written in."*
     *
     * So it now reads the IMPORT SPECIFIERS instead of the prose. That catches strictly more:
     * the provider SDK by module name, Prisma, and the whole of `@/lib/sms` and `@/lib/email`
     * rather than the two sender functions that were spelled out. A module these two files may
     * not reach cannot be reached by any name, including one nobody has thought of.
     */
    const clientImports = [...(actionsSrc + surfaceSrc).matchAll(/from\s+'([^']+)'/g)].map(
      (m) => m[1]
    );
    assert(
      'no second send path',
      'the surface reaches no provider and no database — it can only ask the routes',
      sourcesExist &&
        clientImports.length > 0 &&
        !clientImports.some((spec) =>
          /^resend$|^twilio$|^@prisma\/client$|@\/lib\/prisma|@\/lib\/email|@\/lib\/sms\/(?!nudge-templates)/.test(
            spec
          )
        ) &&
        !/PrismaClient/.test(actionsSrc + surfaceSrc)
    );
    assert(
      'no second send path',
      'CONTROL: the import reader really read — it found the same-team rule and the mark, both ' +
        'of which these files DO import, so the absences above are absences rather than an ' +
        'empty list',
      clientImports.includes('@/lib/assignment/same-team') &&
        clientImports.includes('@/lib/eligibility/nudge-mark')
    );
    /*
     * ⚠ MARKER INVERTED ON SCHEDULE AT GTC-189 SLICE 7b, AND IT NAMED THIS COMMIT BEFORE IT
     * EXISTED: ruling U's door is the third endpoint this surface may reach. The INVARIANT is
     * unchanged — how many endpoints, and which — which is why the count moves rather than the
     * assertion being deleted.
     *
     * ⚠ 3 → 4 AT [[GTC-251]] slice 251c (founder ruling Q3; the route approved 2026-09-30): the
     * hand-back from "gone quiet". Same invariant, one more endpoint, named.
     */
    assert(
      'no new surface',
      'the only endpoints the action layer names are the two existing routes, ruling U’s door and the hand-back (GTC-251 251c)',
      ok(() => {
        const paths = [...actionsSrc.matchAll(/`\/api\/[^`]*`/g)].map((m) => m[0]);
        return (
          paths.length === 4 &&
          paths.some((p) => /people\/\$\{[^}]+\}\/nudge/.test(p)) &&
          paths.some((p) => /items\/\$\{[^}]+\}\/assign/.test(p)) &&
          paths.some((p) => /people\/\$\{[^}]+\}\/resend/.test(p)) &&
          paths.some((p) => /people\/\$\{[^}]+\}\/hand-back/.test(p))
        );
      })
    );
    // The phase 4 guard "the manual-nudge route enforces NO mark of its own — the surface
    // is the only refuser" is RETIRED by Ruling 19 rather than deleted quietly. It
    // recorded a boundary that the founder has now moved: the refusal lives at the route,
    // and what replaces it is the pair of assertions below.
    assert(
      'Ruling 19',
      'the route reaches the mark through resolveManualNudgeRecipient, not a copy of its own',
      nudgeRouteSrc.length > 0 &&
        /resolveManualNudgeRecipient/.test(nudgeRouteSrc) &&
        !/isChaseable|nudgeMark/.test(nudgeRouteSrc)
    );
    assert(
      'the boundary',
      'and the assign route still holds the same-team rule itself, not by the surface’s courtesy',
      assignRouteSrc.length > 0 && /mayHoldRow\(/.test(assignRouteSrc)
    );
    assert(
      'Ruling 18 boundary',
      'no attendance gate was added to the assignment path — Ruling 18 is a picker filter',
      assignRouteSrc.length > 0 &&
        !/attendanceAnswer|deriveAttendance/.test(
          assignRouteSrc + code('src/lib/assignment/same-team.ts')
        )
    );
    // ── RULING 31, STRUCTURALLY: ONE DEFINITION, ONE CALL SITE, NO ROUTE CHANGE ──
    assert(
      'Ruling 31',
      'THE FILTER LIVES IN THE ACTION LAYER AND NOWHERE ELSE — one `export function remindOffered`, beside Ruling 18’s own filter',
      sourcesExist && (actionsSrc.match(/export function remindOffered/g) ?? []).length === 1
    );
    // ⚠ THE MECHANISM, NOT A CALL COUNT — AND THE REASON IS A MUTATION THAT SURVIVED.
    // As first written this asserted "exactly one `remindOffered(` call site", which proves the
    // function is CALLED and not that its answer GATES anything: the mutation replacing
    // `{offered ? … : null}` with `{true ? … : null}` left the call standing and rendered the
    // control for a person who had pulled out, with the whole suite green. So the guard is now
    // the FIRST STATEMENT of the only function that renders the control, asserted as its own
    // literal, and the label and the action call are asserted to live nowhere but inside that
    // function's body — a syntactic scope, which is what "behind the guard" actually means.
    const remindBody = ok(() => {
      const at = surfaceSrc.indexOf('function remindSection()');
      if (at < 0) return false;
      let i = surfaceSrc.indexOf('{', at);
      let depth = 0;
      for (; i < surfaceSrc.length; i++) {
        if (surfaceSrc[i] === '{') depth++;
        else if (surfaceSrc[i] === '}' && --depth === 0) break;
      }
      remindScope = surfaceSrc.slice(at, i + 1);
      return remindScope.length > 0;
    });
    assert(
      'Ruling 31',
      'THE GUARD IS THE FIRST STATEMENT OF THE ONLY FUNCTION THAT RENDERS THE CONTROL — `if (!remindOffered(person)) return null;`, not a condition standing beside it',
      sourcesExist &&
        remindBody &&
        /^function remindSection\(\)\s*\{\s*if \(!remindOffered\(person\)\) return null;/.test(
          remindScope
        )
    );
    assert(
      'Ruling 31',
      'THE SURFACE ASKS IT ONCE — one `remindOffered(` call in the whole file, and it is that guard',
      sourcesExist && (surfaceSrc.match(/remindOffered\(/g) ?? []).length === 1
    );
    assert(
      'Ruling 31',
      'AND THE LABEL AND THE ACTION LIVE NOWHERE BUT BEHIND IT — "Nudge them" and the `remind(` call each appear exactly once in the file, and both inside that function’s body',
      sourcesExist &&
        remindBody &&
        (surfaceSrc.match(/Nudge them/g) ?? []).length === 1 &&
        (surfaceSrc.match(/\bremind\(eventId/g) ?? []).length === 1 &&
        (remindScope.match(/Nudge them/g) ?? []).length === 1 &&
        (remindScope.match(/\bremind\(eventId/g) ?? []).length === 1
    );
    assert(
      'Ruling 31',
      'the surface writes NO attendance rule of its own — it names neither the reason literal nor D1’s predicate; the decision is the action layer’s',
      // Gated on the surface actually asking: a surface with no rule at all trivially contains
      // no second copy of one, which is what this was at RED.
      /remindOffered\(/.test(surfaceSrc) &&
        sourcesExist &&
        !/['"`]ATTENDANCE_NO['"`]/.test(surfaceSrc) &&
        !/deriveAttendance|attendanceAnswer/.test(surfaceSrc)
    );
    // ⚠ THE BOUNDARY, STRUCTURALLY. Ruling 31: "Not resolveManualNudgeRecipient — that changes
    // V1, and Ruling 19 is the precedent that I make that call, not that it gets made in
    // passing." So the send path must be free of any attendance term, and this is what a later
    // slice that quietly pushes the filter down will fail.
    assert(
      'Ruling 31 boundary',
      'NO ATTENDANCE GATE WAS ADDED TO THE NUDGE PATH — neither the route nor `resolveManualNudgeRecipient` names attendance at all, so V1’s composer is unchanged',
      nudgeRouteSrc.length > 0 &&
        !/deriveAttendance|attendanceAnswer|['"`]ATTENDANCE_NO['"`]/.test(
          nudgeRouteSrc + code('src/lib/sms/manual-nudge-recipient.ts')
        )
    );

    assert(
      'Ruling 19',
      'the manual-nudge route now enforces the mark, through the SHARED predicate',
      ok(() => {
        const src = code('src/lib/sms/manual-nudge-recipient.ts');
        return src.length > 0 && /isChaseable/.test(src) && !/['"`]DONT_CHASE['"`]/.test(src);
      })
    );
  } finally {
    for (const eventId of createdEventIds) {
      await prisma.inviteEvent.deleteMany({ where: { eventId } });
      await prisma.auditEntry.deleteMany({ where: { eventId } }).catch(() => {});
      await prisma.assignment.deleteMany({ where: { item: { team: { eventId } } } });
      await prisma.item.deleteMany({ where: { team: { eventId } } });
      await prisma.team.deleteMany({ where: { eventId } });
      await prisma.accessToken.deleteMany({ where: { eventId } });
      await prisma.personEvent.deleteMany({ where: { eventId } });
      await prisma.household.deleteMany({ where: { eventId } });
      await prisma.eventRole.deleteMany({ where: { eventId } });
      await prisma.event.delete({ where: { id: eventId } }).catch(() => {});
    }
    if (createdPersonIds.length) {
      await prisma.person.deleteMany({ where: { id: { in: createdPersonIds } } });
    }
    if (createdUserIds.length) {
      await prisma.session.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  }

  console.log(`\n  ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error(`\n\x1b[31mRED — ${failed} assertion(s) failed:\x1b[0m`);
    for (const r of redAssertions) console.error(`  ✗ ${r}`);
    process.exit(1);
  }
  console.log('\x1b[32mGREEN — a red opens, actions round-trip, the guards refuse.\x1b[0m');
}

function JSON_ONLY(): Record<string, string> {
  return { 'Content-Type': 'application/json' };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
