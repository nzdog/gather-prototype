/**
 * Security Validation Test Suite
 *
 * The security contract for the API surface. Preflight gate: `npm run test:security`.
 *
 * REWRITTEN BY GTC-169 (A3a) UNDER EXPLICIT ZONE-6 APPROVAL (Nigel, 2026-08-03):
 * "APPROVED to rewrite — replace, never delete. The new assertions must hold the
 * send-lock contract at equal strength."
 *
 * What changed and why: the send-lock model (GTC-167) removes FROZEN as a mutation
 * gate. The old suite asserted that FROZEN BLOCKS mutations — a contract the specs
 * superseded (Moment 4 §7: "the fact is welcome; the challenge is forbidden"). Those
 * assertions are not wrong; they are obsolete. Every one is REPLACED by an assertion
 * of the new contract, and the replacements are stronger than what they replace:
 *
 *   OLD: six fs.readFileSync + substring checks — "does the string requireNotFrozen
 *        appear in this file?" Structural, and blind to whether the route works.
 *   NEW: real route handlers invoked in-process against real fixtures, asserting
 *        actual HTTP status codes. Behavioural.
 *
 * Auth and token-scope validation is untouched at full strength and, where it was
 * previously only grepped for, is now exercised behaviourally as well.
 *
 * Run with: npx tsx tests/security-validation.ts
 */

// [[GTC-478]] FIRST, before anything that loads next/headers: Suite 21's in-process half calls the
// session routes as a signed-in user. It hands back the real cookie reader to every other call.
import { actAs, actAsNobody, standDown } from './helpers/session-stand-in';
import { prisma } from '../src/lib/prisma';
import { requireEventRole, requireTokenScope } from '../src/lib/auth/guards';
import { isSent, isComplete, getEventPhase, SENT_AND_LIVE } from '../src/lib/lifecycle';
import { createRevision, restoreFromRevision } from '../src/lib/workflow';
import { findNudgeCandidates } from '../src/lib/sms/nudge-eligibility';
import { cleanup, generateFixtures, type Fixtures } from './security-fixtures';
import { NextRequest } from 'next/server';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';

let testsRun = 0;
let testsPassed = 0;
let testsFailed = 0;

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

function logTest(name: string, passed: boolean, message?: string) {
  testsRun++;
  if (passed) {
    testsPassed++;
    console.log(`${GREEN}✓${RESET} ${name}`);
  } else {
    testsFailed++;
    console.log(`${RED}✗${RESET} ${name}`);
    if (message) console.log(`  ${RED}Error: ${message}${RESET}`);
  }
}

function logSection(title: string) {
  console.log(`\n${BOLD}${YELLOW}${title}${RESET}`);
}

function isErrorResponse(result: any): boolean {
  return result && typeof result === 'object' && 'status' in result;
}

function readRoute(rel: string): string {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

/**
 * Source with comments removed.
 *
 * Residue assertions are about CODE, not prose. Deleted guards leave tombstone
 * comments behind on purpose — explaining why requireNotFrozen is gone is exactly how
 * it stays gone — and a naive substring scan would read those as the guard itself.
 */
function readCode(rel: string): string {
  return readRoute(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ─────────────────────────────────────────────────────────────────────────────
// In-process route invocation
//
// Token routes take their token from params and authenticate purely via
// resolveToken() — no cookies, no middleware — so the handlers are directly
// callable. This is what lets route protection be asserted behaviourally.
// ─────────────────────────────────────────────────────────────────────────────

async function callRoute(
  modulePath: string,
  method: 'POST' | 'PATCH' | 'DELETE' | 'GET',
  url: string,
  params: Record<string, string>,
  body?: unknown
): Promise<{ status: number; json: any }> {
  const mod = await import(modulePath);
  const handler = mod[method];
  if (typeof handler !== 'function') throw new Error(`${modulePath} has no ${method} export`);

  const req = new NextRequest(`http://localhost:3000${url}`, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
      : {}),
  });

  const res = await handler(req, { params: Promise.resolve(params) });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* some responses have no body */
  }
  return { status: res.status, json };
}

const COORD_ASSIGN = '../src/app/api/c/[token]/items/[itemId]/assign/route';
const COORD_ITEM = '../src/app/api/c/[token]/items/[itemId]/route';
const PARTICIPANT_ACK = '../src/app/api/p/[token]/ack/[assignmentId]/route';

/** Assign team A's unassigned item to team A's participant, through the coordinator. */
function coordinatorAssign(ev: Fixtures['eventSent']) {
  return callRoute(
    COORD_ASSIGN,
    'POST',
    `/api/c/${ev.teamA.coordinator.token}/items/${ev.teamA.items[1].id}/assign`,
    { token: ev.teamA.coordinator.token, itemId: ev.teamA.items[1].id },
    { personId: ev.teamA.participant.personId }
  );
}

/** Edit the claimed item's name, through the coordinator. */
function coordinatorEdit(ev: Fixtures['eventSent'], name: string) {
  return callRoute(
    COORD_ITEM,
    'PATCH',
    `/api/c/${ev.teamA.coordinator.token}/items/${ev.teamA.items[0].id}`,
    { token: ev.teamA.coordinator.token, itemId: ev.teamA.items[0].id },
    { name }
  );
}

// ─────────────────────────────────────────────────────────────────────────────

async function testSuite1_AuthGuards() {
  logSection('Test Suite 1: Auth Guard Functions');

  logTest('requireEventRole function exists', typeof requireEventRole === 'function');
  logTest('requireTokenScope function exists', typeof requireTokenScope === 'function');

  // Behavioural — stronger than the previous existence-only check.
  try {
    const result = await requireTokenScope('definitely-not-a-real-token', 'COORDINATOR');
    logTest(
      'requireTokenScope rejects an invalid token (401)',
      isErrorResponse(result) && (result as any).status === 401
    );
  } catch (error: any) {
    logTest('requireTokenScope rejects an invalid token (401)', false, error.message);
  }
}

async function testSuite2_DatabaseIntegrity() {
  logSection('Test Suite 2: Database Schema Integrity');

  try {
    await prisma.$connect();
    logTest('Database connection successful', true);
  } catch (error: any) {
    logTest('Database connection successful', false, error.message);
  }

  try {
    const eventRoleCount = await prisma.eventRole.count();
    logTest('EventRole model accessible', typeof eventRoleCount === 'number');
  } catch (error: any) {
    logTest('EventRole model accessible', false, error.message);
  }

  try {
    const tokenCount = await prisma.accessToken.count();
    logTest('AccessToken model accessible', typeof tokenCount === 'number');
  } catch (error: any) {
    logTest('AccessToken model accessible', false, error.message);
  }

  try {
    const events = await prisma.event.findMany({ take: 1 });
    logTest('Event model has status field', events.length === 0 || 'status' in events[0]);
  } catch (error: any) {
    logTest('Event model has status field', false, error.message);
  }
}

/**
 * The lifecycle predicates replace requireNotFrozen as the gate, so they inherit its
 * place in the suite.
 */
async function testSuite3_LifecyclePredicates(f: Fixtures) {
  logSection('Test Suite 3: Lifecycle Predicates (the gate that replaced requireNotFrozen)');

  const load = (id: string) =>
    prisma.event.findUniqueOrThrow({
      where: { id },
      select: { status: true, sentAt: true, endDate: true },
    });

  const draft = await load(f.eventDraft.id);
  const sent = await load(f.eventSent.id);
  const legacy = await load(f.eventSentLegacy.id);
  const past = await load(f.eventPast.id);

  logTest('DRAFT event is not sent', isSent(draft) === false);
  logTest('SENT event is sent', isSent(sent) === true);
  logTest(
    'LEGACY FROZEN event still reads as sent (compat shim — GTC-199 depends on this)',
    isSent(legacy) === true
  );
  logTest('PAST event is complete (derived from the calendar)', isComplete(past) === true);
  logTest('SENT event is not complete', isComplete(sent) === false);
  logTest('getEventPhase reports SENT', getEventPhase(sent) === 'SENT');
  logTest('getEventPhase reports COMPLETE for a past event', getEventPhase(past) === 'COMPLETE');
}

/**
 * Token auth, exercised through real routes. Previously these were grep assertions;
 * they are now behavioural and cover cases the greps never could.
 */
async function testSuite4_TokenAuth(f: Fixtures) {
  logSection('Test Suite 4: Token Auth — Route Protection (behavioural)');

  const ev = f.eventSent;

  try {
    const res = await callRoute(
      COORD_ASSIGN,
      'POST',
      '/api/c/bogus/items/x/assign',
      { token: 'bogus-token-that-does-not-exist', itemId: ev.teamA.items[1].id },
      { personId: ev.teamA.participant.personId }
    );
    logTest('Coordinator route rejects an unknown token (403)', res.status === 403);
  } catch (error: any) {
    logTest('Coordinator route rejects an unknown token (403)', false, error.message);
  }

  try {
    // A PARTICIPANT token must not drive a COORDINATOR route.
    const res = await callRoute(
      COORD_ASSIGN,
      'POST',
      `/api/c/${ev.teamA.participant.token}/items/${ev.teamA.items[1].id}/assign`,
      { token: ev.teamA.participant.token, itemId: ev.teamA.items[1].id },
      { personId: ev.teamA.participant.personId }
    );
    logTest('Coordinator route rejects a PARTICIPANT-scoped token (403)', res.status === 403);
  } catch (error: any) {
    logTest('Coordinator route rejects a PARTICIPANT-scoped token (403)', false, error.message);
  }

  try {
    // Team B's coordinator must not touch Team A's item — the team-scoping invariant.
    const res = await callRoute(
      COORD_ASSIGN,
      'POST',
      `/api/c/${ev.teamB.coordinator.token}/items/${ev.teamA.items[1].id}/assign`,
      { token: ev.teamB.coordinator.token, itemId: ev.teamA.items[1].id },
      { personId: ev.teamA.participant.personId }
    );
    logTest('Coordinator cannot mutate another team’s item (404, team-scoped)', res.status === 404);
  } catch (error: any) {
    logTest(
      'Coordinator cannot mutate another team’s item (404, team-scoped)',
      false,
      error.message
    );
  }

  try {
    const res = await callRoute(
      PARTICIPANT_ACK,
      'POST',
      `/api/p/${ev.teamA.coordinator.token}/ack/${ev.teamA.participant.assignmentId}`,
      { token: ev.teamA.coordinator.token, assignmentId: ev.teamA.participant.assignmentId },
      { response: 'ACCEPTED' }
    );
    logTest('Participant ack route rejects a COORDINATOR-scoped token (403)', res.status === 403);
  } catch (error: any) {
    logTest('Participant ack route rejects a COORDINATOR-scoped token (403)', false, error.message);
  }

  /*
   * GTC-191 (a) — ONE PARTICIPANT MAY NOT ANSWER ANOTHER'S ROW.
   *
   * ⚠ THIS SUITE DID NOT ASSERT THIS BEFORE, AND THAT IS WHY IT IS HERE. The refusal above
   * pins a COORDINATOR-scoped token on the participant route; nothing pinned participant A
   * against participant B. The only guard was an inline ownership check that no test
   * exercised — which is exactly the state a ticket widening that check should not inherit.
   *
   * GTC-191 gave a PARTICIPANT token one reach past its own person: a child whose ask the
   * holder's message carries, decided by re-running `chooseAskRoute`. Neither participant
   * here carries anybody, so the reach is closed and the refusal is 403 — "that row is
   * somebody's and it is not yours", which is a different fact from the 404 a missing row
   * gets. The full five-way fence is `tests/carried-answer-test.ts` layer F.
   */
  try {
    const res = await callRoute(
      PARTICIPANT_ACK,
      'POST',
      `/api/p/${ev.teamA.participant.token}/ack/${ev.teamB.participant.assignmentId}`,
      { token: ev.teamA.participant.token, assignmentId: ev.teamB.participant.assignmentId },
      { response: 'DECLINED' }
    );
    logTest(
      "a PARTICIPANT token cannot answer ANOTHER participant's assignment (403) — GTC-191's " +
        'carried reach stops at a child the chooser carries to this holder',
      res.status === 403
    );
  } catch (error: any) {
    logTest(
      "a PARTICIPANT token cannot answer another participant's assignment",
      false,
      error.message
    );
  }

  try {
    const res = await callRoute(
      PARTICIPANT_ACK,
      'POST',
      `/api/p/${ev.teamA.participant.token}/ack/${ev.teamA.participant.assignmentId}`,
      { token: ev.teamA.participant.token, assignmentId: ev.teamA.participant.assignmentId },
      { response: 'ACCEPTED' }
    );
    logTest(
      'CONTROL: the same token still answers its OWN row (200) — the refusal above is about ' +
        'whose row it is, not a route that has stopped working',
      res.status === 200
    );
  } catch (error: any) {
    logTest('CONTROL: the same token still answers its own row', false, error.message);
  }
}

/**
 * THE SEND-LOCK CONTRACT — the replacement for "requireNotFrozen blocks FROZEN".
 *
 * Moment 4 §7: the lock is a ledger, not a wall. Post-send the host may change
 * anything; nothing hard-blocks.
 */
async function testSuite5_SendLock(f: Fixtures) {
  logSection('Test Suite 5: The Send-Lock — post-send mutations are ALLOWED');

  try {
    const before = await prisma.auditEntry.count({ where: { eventId: f.eventSent.id } });
    const res = await coordinatorAssign(f.eventSent);
    logTest(
      'Post-send assignment succeeds (replaces: "requireNotFrozen blocks FROZEN")',
      res.status === 200,
      res.status === 200 ? undefined : `Got ${res.status}: ${JSON.stringify(res.json)}`
    );

    // GTC-196 (A3b): the OTHER half of the A1 plan's §12.1 replacement, deferred out
    // of A3a by decision because recordChange was uncalled there by design. The
    // send-lock is "allowed AND recorded" — asserting only the first half would let
    // the second silently regress.
    // Versioned rows only: logAudit lifecycle rows carry a NULL sequence and Postgres
    // sorts those FIRST on DESC.
    const entries = await prisma.auditEntry.findMany({
      where: { eventId: f.eventSent.id, sequence: { not: null } },
      orderBy: { sequence: 'desc' },
      take: 1,
    });
    logTest(
      'Post-send assignment WRITES A LEDGER ENTRY',
      entries.length > 0 &&
        (await prisma.auditEntry.count({ where: { eventId: f.eventSent.id } })) > before
    );
    const latest = entries[0];
    logTest(
      'and the entry is a T1 reassignment owed a why',
      latest?.actionType === 'MOVE_ASSIGNMENT' || latest?.actionType === 'CREATE_ASSIGNMENT'
    );
    logTest('and it carries a version (sequence)', typeof latest?.sequence === 'number');
    logTest('and a changeSetId', typeof latest?.changeSetId === 'string');
    logTest(
      'and it records the actor by name at time of action',
      latest?.actorName !== null && latest?.actorKind === 'COORDINATOR'
    );
    logTest(
      'and reasonRequired fired for a touching-someone change',
      latest?.reasonRequired === true
    );
  } catch (error: any) {
    logTest('Post-send assignment succeeds', false, error.message);
  }

  try {
    const res = await coordinatorEdit(f.eventSent, 'Renamed post-send');
    logTest(
      'Post-send item edit succeeds',
      res.status === 200,
      res.status === 200 ? undefined : `Got ${res.status}: ${JSON.stringify(res.json)}`
    );
  } catch (error: any) {
    logTest('Post-send item edit succeeds', false, error.message);
  }

  try {
    const res = await coordinatorAssign(f.eventSentLegacy);
    logTest(
      'A LEGACY FROZEN event also allows mutation (the shim reads it as sent)',
      res.status === 200,
      res.status === 200 ? undefined : `Got ${res.status}: ${JSON.stringify(res.json)}`
    );
  } catch (error: any) {
    logTest('A LEGACY FROZEN event also allows mutation', false, error.message);
  }

  try {
    // Moment 4 §8.8: the day's corrections are captured on paper and resolved in the
    // system later. A past event must accept edits.
    const res = await coordinatorAssign(f.eventPast);
    logTest(
      'A PAST (complete) event still accepts mutations (§8.8 paper-then-system)',
      res.status === 200,
      res.status === 200 ? undefined : `Got ${res.status}: ${JSON.stringify(res.json)}`
    );
  } catch (error: any) {
    logTest('A PAST (complete) event still accepts mutations', false, error.message);
  }

  try {
    // The participant-side inversion: responding is what post-send is FOR.
    const res = await callRoute(
      PARTICIPANT_ACK,
      'POST',
      `/api/p/${f.eventSentLegacy.teamA.participant.token}/ack/${f.eventSentLegacy.teamA.participant.assignmentId}`,
      {
        token: f.eventSentLegacy.teamA.participant.token,
        assignmentId: f.eventSentLegacy.teamA.participant.assignmentId,
      },
      { response: 'ACCEPTED' }
    );
    logTest(
      'Guest can respond post-send (§7 "the plan being answered")',
      res.status === 200,
      res.status === 200 ? undefined : `Got ${res.status}: ${JSON.stringify(res.json)}`
    );
  } catch (error: any) {
    logTest('Guest can respond post-send', false, error.message);
  }

  // No lifecycle-derived hard block survives anywhere on the server.
  const gateResidue = [
    'src/lib/auth/guards.ts',
    'src/app/api/c/[token]/items/route.ts',
    'src/app/api/c/[token]/items/[itemId]/route.ts',
    'src/app/api/c/[token]/items/[itemId]/assign/route.ts',
    'src/app/api/events/[id]/items/[itemId]/assign/route.ts',
    'src/app/api/p/[token]/ack/[assignmentId]/route.ts',
  ].filter((rel) => {
    const src = readCode(rel);
    return src.includes('requireNotFrozen') || src.includes("=== 'FROZEN'");
  });
  logTest(
    'No lifecycle hard-block remains on any mutation route',
    gateResidue.length === 0,
    gateResidue.length === 0 ? undefined : `Still gated: ${gateResidue.join(', ')}`
  );
}

/**
 * THE COORDINATOR RULING (Nigel, 2026-08-03): "(a) — same always-allow + ledger as
 * the host. No walls anywhere, ledger is actor-agnostic."
 *
 * Asserted as phase-invariance: a coordinator's authority does not change when the
 * event is sent. That is the property the ruling states, and it is stronger than
 * comparing two auth surfaces.
 */
async function testSuite6_CoordinatorAuthority(f: Fixtures) {
  logSection('Test Suite 6: The Coordinator Ruling — no walls anywhere');

  const results: Array<{ phase: string; status: number }> = [];
  for (const [phase, ev] of [
    ['DRAFT', f.eventDraft],
    ['SENT', f.eventSent],
    ['SENT-LEGACY', f.eventSentLegacy],
    ['PAST', f.eventPast],
  ] as const) {
    const res = await coordinatorEdit(ev, `Edited in ${phase}`);
    results.push({ phase, status: res.status });
  }

  for (const r of results) {
    logTest(`Coordinator may edit in ${r.phase} (got ${r.status})`, r.status === 200);
  }
  logTest(
    'Coordinator authority is phase-invariant — identical outcome in all four phases',
    new Set(results.map((r) => r.status)).size === 1
  );

  // The host surface cannot be driven in-process (requireEventRole reads a session
  // cookie), so this one is structural by necessity — and named as such.
  const hostAssign = readCode('src/app/api/events/[id]/items/[itemId]/assign/route.ts');
  logTest(
    'Host assign route keeps requireEventRole (auth) and has no lifecycle gate [structural]',
    hostAssign.includes('requireEventRole') && !hostAssign.includes('requireNotFrozen')
  );
}

/**
 * The epic's ONE added restriction. Hinge §2 rules out undo at the mechanism level;
 * restoring a revision post-send is recall by another name.
 */
async function testSuite7_NoUndoPostSend(f: Fixtures) {
  logSection('Test Suite 7: Bulk restore — recorded, not refused');

  // The guard lives in restoreFromRevision() itself, not in the route: no-undo is a
  // domain invariant, so it must hold for EVERY caller, not just the one HTTP path.
  // Testing the function directly also keeps this assertion honest — the route is
  // session-authed, and a 4xx from a missing cookie would look like a pass.

  // GTC-196 (A3b) — THE CONVERSION. A3a refused this; the refusal was interim
  // scaffolding around the window where the gate was off but the recording was not yet
  // in. Post-send restore is the same species as post-send regeneration — ruled
  // allowed with checkpoint + ledger + why — so with recordChange wired it converts to
  // allowed-as-recorded-changeSet, and this assertion flips with it.
  const sentRevision = await createRevision(f.eventSent.id, f.host.id, 'security suite');
  const revisionsBefore = await prisma.planRevision.count({ where: { eventId: f.eventSent.id } });
  const entriesBefore = await prisma.auditEntry.count({ where: { eventId: f.eventSent.id } });

  let restoreError = '';
  try {
    await restoreFromRevision(f.eventSent.id, sentRevision, f.host.id, {
      reason: 'security suite — bulk restore',
    });
  } catch (error: any) {
    restoreError = error.message;
  }
  logTest(
    "restoreFromRevision is ALLOWED post-send (converted from A3a's interim refusal)",
    restoreError === '',
    restoreError || undefined
  );
  logTest(
    'and it took a checkpoint first — nothing is lost by moving forward',
    (await prisma.planRevision.count({ where: { eventId: f.eventSent.id } })) > revisionsBefore
  );
  const restoreEntry = await prisma.auditEntry.findFirst({
    where: { eventId: f.eventSent.id, sequence: { not: null } },
    orderBy: { sequence: 'desc' },
  });
  logTest(
    'and it landed as ONE recorded changeSet carrying the why',
    (await prisma.auditEntry.count({ where: { eventId: f.eventSent.id } })) > entriesBefore &&
      restoreEntry?.reason === 'security suite — bulk restore'
  );

  // Pre-send it is versioned and never interrogated. Round-trip the DRAFT event
  // through its own snapshot so the fixture is left exactly as it was found.
  const draftRevision = await createRevision(f.eventDraft.id, f.host.id, 'security suite');
  let preSendWorked = true;
  try {
    await restoreFromRevision(f.eventDraft.id, draftRevision, f.host.id);
  } catch {
    preSendWorked = false;
  }
  logTest('restoreFromRevision still works pre-send', preSendWorked);

  const restoreSrc = readCode('src/app/api/events/[id]/revisions/[revisionId]/restore/route.ts');
  logTest(
    'Restore route retains its auth guard [structural]',
    restoreSrc.includes('requireEventRole')
  );
}

/**
 * ZONE 7 (SMS opt-out) is a Do-Not-Touch zone. A3a inverts the event-status filter in
 * the eligibility queries and NOTHING else. These assertions prove both halves: the
 * inversion happened, and the opt-out machinery survived it verbatim.
 */
async function testSuite8_NudgePredicateAndOptOut(f: Fixtures) {
  logSection('Test Suite 8: Nudge predicate + zone-7 preservation');

  try {
    const candidates = await findNudgeCandidates();
    const all = [...candidates.eligibleFirst, ...candidates.eligibleSecond];
    const onPastEvent = all.filter((c) => c.eventId === f.eventPast.id);
    const onSentEvent = all.filter((c) => c.eventId === f.eventSent.id);

    logTest(
      'No nudge candidates on a past-dated event (§10.1: nudges must never fire after)',
      onPastEvent.length === 0,
      onPastEvent.length === 0 ? undefined : `${onPastEvent.length} candidate(s) would be nudged`
    );

    // GTC-202 (A3c-2): THE OTHER HALF OF THE METRIC.
    //
    // Plan §10.2 requires the predicate verified in BOTH directions, and GTC-169's
    // acceptance says so in as many words. Only the negative was asserted — and it
    // would have passed against the OLD `status: 'CONFIRMING'` filter too, because no
    // fixture person on a live sent event had a phone or an anchor.
    //
    // This is the inversion itself: under the old predicate a sent event stopped
    // producing candidates the moment it was frozen; under the send-lock model the send
    // is when the chasing STARTS (plan §0.2). The fixture person here is identical in
    // every respect to the past-event one except which event they are in.
    logTest(
      'A sent, live event YIELDS nudge candidates (§0.2: the send starts the chasing)',
      onSentEvent.length > 0,
      onSentEvent.length > 0
        ? undefined
        : 'the sent+live event produced no candidates — the predicate is not inverted, or the fixture is not eligible'
    );
    logTest(
      'and the two differ only in phase — same person shape, opposite outcome',
      onSentEvent.some((c) => c.personId === f.liveNudgeCandidate.personId) &&
        !onPastEvent.some((c) => c.personId === f.nudgeCandidate.personId)
    );
  } catch (error: any) {
    logTest('Nudge predicate verified in both directions', false, error.message);
  }

  // Structural on purpose: exercising the send path would send real messages.
  /*
   * ⚠ ZONE 6 EDIT, APPROVED BY THE FOUNDER FOR THIS PURPOSE ONLY (ruling D2, 2026-09-27). This loop
   * held proxy-nudge-eligibility.ts to opt-out and phone validation. The household proxy reminder was
   * retired at GTC-189 slice 8b (rulings V and AE) and its module deleted, so the check becomes a
   * TOMBSTONE below: an automatic sender that comes back must come back through review, not by a file
   * reappearing unchecked. The remaining finder keeps its check.
   */
  logTest(
    'proxy-nudge-eligibility.ts stays deleted [tombstone, GTC-189 D2]',
    !fs.existsSync(path.join(__dirname, '../src/lib/sms/proxy-nudge-eligibility.ts'))
  );
  for (const rel of ['src/lib/sms/nudge-eligibility.ts']) {
    const src = readCode(rel);
    const hasOptOut = src.includes('isOptedOut');
    const hasPhoneValidation = src.includes('isValidNZNumber');
    logTest(
      `${path.basename(rel)} still enforces opt-out and phone validation [structural, zone 7]`,
      hasOptOut && hasPhoneValidation,
      hasOptOut && hasPhoneValidation
        ? undefined
        : `Missing: ${!hasOptOut ? 'isOptedOut' : ''} ${!hasPhoneValidation ? 'isValidNZNumber' : ''}`
    );
  }

  const optOutRespected = await prisma.person.count({ where: { smsOptedOut: true } });
  logTest('Person.smsOptedOut column intact [zone 7]', typeof optOutRespected === 'number');
}

/**
 * THE REPO-WIDE FROZEN RESIDUE GATE (GTC-198 / A3d).
 *
 * Epic A's completeness proof, enforced rather than eyeballed. FROZEN survives as an
 * enum value until GTC-199 (A4) drops it, so a bare grep can never be zero — this
 * asserts that every surviving reference is in one of the categories the epic
 * deliberately left behind, and NOTHING else:
 *
 *   1. lifecycle.ts — the compat shim, the one place the legacy value is interpreted
 *   2. legacy enum KEYS — status→label/style maps and type unions, whose keys must
 *      match the Prisma enum until A4 changes it
 *   3. comments — tombstones explaining why the ceremony is gone
 *
 * A new behavioural branch on FROZEN fails here. That is the point: it is how the
 * ceremony stays gone.
 */
/**
 * Is this line one of the deliberate leftovers (category 2), rather than a behavioural
 * dependency on FROZEN?
 *
 * GTC-202 (A3c-2) NARROWED THIS AND MADE IT TESTABLE. The old stage-key exemption was
 * `/status:\s*'FROZEN'/`, which also matched `where: { status: 'FROZEN' }` — a real
 * Prisma filter, and precisely the kind of behavioural dependency this gate exists to
 * catch, waved through as if it were a display key. A gate with a hole shaped like the
 * thing it guards against is worse than no gate: it reads as proof.
 *
 * A stage key is `status: 'FROZEN'` alone on its line — an object-literal property in a
 * stages or labels array. A query has it embedded in a larger expression. Anything
 * ambiguous is an OFFENDER: the gate's default must be to flag, not to excuse.
 *
 * Extracted so the classifier itself can be asserted against known-bad lines rather
 * than only against the current repo, which is the only way a gate can be shown to
 * still work after the code it guards has been cleaned.
 */
function isExemptFrozenLine(line: string): boolean {
  const isMapKey = /^\s*(\|\s*)?'?FROZEN'?\s*[:,]/.test(line);
  const isUnionMember = /'FROZEN'\s*\|/.test(line) || /\|\s*'FROZEN'/.test(line);
  const isStageKey = /^\s*status:\s*'FROZEN',?\s*$/.test(line);
  return isMapKey || isUnionMember || isStageKey;
}

function frozenResidue(): string[] {
  const roots = ['src/app', 'src/lib', 'src/components'];
  const offenders: string[] = [];

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;

      const rel = path.relative(path.join(__dirname, '..'), full);
      if (rel.endsWith('src/lib/lifecycle.ts')) continue; // (1) the compat shim

      const code = readCode(rel); // (3) comments stripped
      code.split('\n').forEach((line, i) => {
        if (!line.includes('FROZEN')) return;

        if (isExemptFrozenLine(line)) return;

        offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 90)}`);
      });
    }
  };

  for (const root of roots) walk(path.join(__dirname, '..', root));
  return offenders;
}

async function testSuite9_FrozenResidue() {
  logSection('Test Suite 9: Repo-wide FROZEN residue gate');

  const offenders = frozenResidue();
  logTest(
    'No behavioural FROZEN branch survives outside the compat shim',
    offenders.length === 0,
    offenders.length === 0 ? undefined : `\n    ${offenders.join('\n    ')}`
  );

  // The shim itself must still be there — removing it early would break legacy reads.
  const shim = readCode('src/lib/lifecycle.ts');
  logTest(
    'lifecycle.ts still carries the compat shim (GTC-199 removes it, not before)',
    shim.includes("status === 'FROZEN'")
  );

  // GTC-202 (A3c-2): THE GATE'S OWN GATE.
  //
  // The residue check passing tells you nothing about whether it still WORKS once the
  // repo is clean — a broken classifier and a clean repo produce the same green. So the
  // classifier is asserted directly, against lines it must catch and lines it must not.
  //
  // The first case is the hole this ticket closed: a literal Prisma filter on FROZEN
  // used to be exempted as a "stage key".
  const mustFlag = [
    "    where: { status: 'FROZEN' },",
    "  const frozen = await prisma.event.findMany({ where: { status: 'FROZEN' } });",
    "  if (event.status === 'FROZEN') return true;",
    "  return event.status !== 'FROZEN';",
  ];
  const mustAllow = [
    "  FROZEN: 'SENT',",
    '    FROZEN: [],',
    "  currentStatus?: 'DRAFT' | 'CONFIRMING' | 'FROZEN' | 'COMPLETE';",
    "    status: 'FROZEN',",
  ];
  const wronglyAllowed = mustFlag.filter((l) => isExemptFrozenLine(l));
  const wronglyFlagged = mustAllow.filter((l) => !isExemptFrozenLine(l));

  logTest(
    'The residue gate flags a real FROZEN query (the exemption hole GTC-202 closed)',
    wronglyAllowed.length === 0,
    wronglyAllowed.length === 0
      ? undefined
      : `wrongly exempt:\n    ${wronglyAllowed.join('\n    ')}`
  );
  logTest(
    'and still exempts the legacy enum keys the epic deliberately left behind',
    wronglyFlagged.length === 0,
    wronglyFlagged.length === 0
      ? undefined
      : `wrongly flagged:\n    ${wronglyFlagged.join('\n    ')}`
  );
}

/**
 * GTC-267 — the unguarded event reads.
 *
 * Nine GET handlers under /api/events/[id] answered 200 to a caller with no session,
 * and three more routes accepted a `hostId` query parameter as a credential — a
 * parameter the first of those nine published. An event id alone therefore reached
 * the HOST access token and every guest's email. This suite is where that contract
 * lives from now on.
 *
 * ── WHY THESE RUN OVER HTTP AND NOT IN-PROCESS ──────────────────────────────────
 *
 * `callRoute` above drives token routes directly because they authenticate from a
 * path param. These are SESSION routes: `requireEventRole` reads the cookie through
 * `getUser`, which needs a real request scope. Driving them in-process would assert
 * against a null session in both the allowed and the refused case and pass for the
 * wrong reason — so they are driven over HTTP against the dev server, exactly as
 * `tests/glance-replay-test.ts` drives its own session assertions.
 *
 * ── THE SERVER PROBE IS AN ASSERTION, NOT A SKIP ────────────────────────────────
 *
 * Fixture rule 5: a suite that cannot report its red is not a red. If the dev server
 * is down these tests cannot run, so the probe FAILS the suite rather than skipping
 * it quietly. A green run always means the routes were actually exercised.
 *
 * ── EVERY REFUSAL IS PAIRED WITH ITS OWN GRANT ──────────────────────────────────
 *
 * Fixture rule 4: a negative needs a positive control. "401 without a session" is
 * trivially true of a route that is broken, of a 500, and of a typo in the path. So
 * every one of the nine is asserted TWICE against the same URL in the same run —
 * refused cold, then 200 with the host's cookie. Only the pair means anything.
 */
async function testSuite10_EventReadAuth(fixtures: Fixtures) {
  logSection('Test Suite 10: GTC-267 — event reads require a session');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const ev = fixtures.eventSent;
  const HOST_COOKIE = { Cookie: fixtures.user.sessionCookie };

  // ── The probe ────────────────────────────────────────────────────────────────
  let probeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/events/${ev.id}/people`);
    probeOk = probe.status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  // ── Real sub-resource rows, so the :id routes have something to answer with ───
  //
  // The revision is written by `createRevision` in `src/lib/workflow.ts` — the real
  // writer, per fixture rule 1.
  //
  // The Conflict row is written directly, and that is a DELIBERATE exception to rule
  // 1, recorded rather than skipped: conflicts are produced by the AI detection route,
  // which cannot be driven offline. The exception is safe here because nothing derives
  // from a Conflict row — no ledger entry, no status, no downstream predicate. The
  // assertion is "does this route answer without a session", for which the row is
  // inert scenery, so writing it directly cannot encode a wrong model of how it got
  // there.
  const revisionId = await createRevision(ev.id, fixtures.host.id, 'GTC-267 fixture');
  const conflict = await prisma.conflict.create({
    data: {
      eventId: ev.id,
      fingerprint: `gtc267-${ev.id}`,
      type: 'COVERAGE_GAP',
      severity: 'ADVISORY',
      claimType: 'RISK',
      resolutionClass: 'INFORMATIONAL',
      title: 'GTC-267 fixture conflict',
      description: 'Exists so the per-conflict read has something to refuse.',
    },
  });

  const NINE: Array<{ label: string; path: string }> = [
    { label: 'GET /api/events/:id', path: `/api/events/${ev.id}` },
    { label: 'GET /api/events/:id/summary', path: `/api/events/${ev.id}/summary` },
    { label: 'GET /api/events/:id/items', path: `/api/events/${ev.id}/items` },
    { label: 'GET /api/events/:id/days', path: `/api/events/${ev.id}/days` },
    { label: 'GET /api/events/:id/conflicts', path: `/api/events/${ev.id}/conflicts` },
    {
      label: 'GET /api/events/:id/conflicts/dismissed',
      path: `/api/events/${ev.id}/conflicts/dismissed`,
    },
    {
      label: 'GET /api/events/:id/conflicts/:conflictId',
      path: `/api/events/${ev.id}/conflicts/${conflict.id}`,
    },
    { label: 'GET /api/events/:id/revisions', path: `/api/events/${ev.id}/revisions` },
    {
      label: 'GET /api/events/:id/revisions/:revisionId',
      path: `/api/events/${ev.id}/revisions/${revisionId}`,
    },
  ];

  for (const route of NINE) {
    const cold = await fetch(`${BASE}${route.path}`);
    logTest(
      `${route.label} — refused without a session (401/403)`,
      cold.status === 401 || cold.status === 403,
      `got ${cold.status}`
    );
  }

  for (const route of NINE) {
    const warm = await fetch(`${BASE}${route.path}`, { headers: HOST_COOKIE });
    logTest(`${route.label} — still 200 for the host`, warm.status === 200, `got ${warm.status}`);
  }

  // ── `hostId` is not a credential ─────────────────────────────────────────────
  //
  // This is the step that turned a read leak into a takeover: the hostId these three
  // accept is published by the first of the nine above.
  const hostIdParam = fixtures.host.id;

  const CRED_ROUTES: Array<{ label: string; path: string; method: 'GET' | 'POST' }> = [
    {
      label: 'GET /api/events/:id/tokens',
      path: `/api/events/${ev.id}/tokens?hostId=${hostIdParam}`,
      method: 'GET',
    },
    {
      label: 'GET /api/events/:id/invite-status',
      path: `/api/events/${ev.id}/invite-status?hostId=${hostIdParam}`,
      method: 'GET',
    },
    {
      label: 'POST /api/events/:id/people/batch-import',
      path: `/api/events/${ev.id}/people/batch-import?hostId=${hostIdParam}`,
      method: 'POST',
    },
  ];

  for (const route of CRED_ROUTES) {
    const res = await fetch(`${BASE}${route.path}`, {
      method: route.method,
      ...(route.method === 'POST'
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ people: [] }) }
        : {}),
    });
    logTest(
      `${route.label} — ?hostId= alone is refused (401/403)`,
      res.status === 401 || res.status === 403,
      `got ${res.status}`
    );
  }

  // The paired grant: the same three still work for a real host session.
  for (const route of CRED_ROUTES) {
    const res = await fetch(`${BASE}${route.path}`, {
      method: route.method,
      headers:
        route.method === 'POST'
          ? { ...HOST_COOKIE, 'Content-Type': 'application/json' }
          : HOST_COOKIE,
      ...(route.method === 'POST' ? { body: JSON.stringify({ people: [] }) } : {}),
    });
    // batch-import with an empty array reaches its own body check — a 400 proves the
    // auth gate was passed without writing anything.
    const ok = route.method === 'POST' ? res.status === 400 : res.status === 200;
    logTest(`${route.label} — still reachable by the host`, ok, `got ${res.status}`);
  }

  // ── The whole chain, asserted end to end ─────────────────────────────────────
  const chainStep1 = await fetch(`${BASE}/api/events/${ev.id}`);
  const chainDead = chainStep1.status !== 200;
  logTest(
    'the takeover chain is dead at step 1 — an event id yields no hostId',
    chainDead,
    `step 1 answered ${chainStep1.status} to an anonymous caller`
  );

  // ── The select: fields that must never be serialised ─────────────────────────
  //
  // Populated FIRST, so an absence in the response is a DROP and not a gap. The
  // shared link is written through its own route (`POST /api/events/[id]/shared-link`)
  // — the real writer, per rule 1.
  //
  // The billing and telemetry scalars are written directly, a second recorded
  // exception: their real writer is the Stripe webhook, which cannot be driven
  // without Stripe, and like the Conflict row they are inert — nothing reads them
  // back, nothing derives from them. What is under test is the serialiser, not how
  // the columns came to hold a value.
  const linkRes = await fetch(`${BASE}/api/events/${ev.id}/shared-link`, {
    method: 'POST',
    headers: HOST_COOKIE,
  });
  logTest(
    'fixture: the shared link was minted through its own route',
    linkRes.status === 200,
    `got ${linkRes.status}`
  );

  await prisma.event.update({
    where: { id: ev.id },
    data: {
      stripePaymentIntentId: 'pi_gtc267_fixture',
      paidAt: new Date(),
      amountPaid: 4900,
      checkPlanInvocations: 3,
      checkPlanBeforeGate: true,
      blindAccept: true,
      madeAnyEditBeforeCheckPlan: true,
      manualAdditionsCount: 7,
      hostReadinessConfidence: 'HIGH',
      transitionAttempts: 2,
    },
  });

  const populated = await prisma.event.findUnique({
    where: { id: ev.id },
    select: { sharedLinkToken: true, stripePaymentIntentId: true, amountPaid: true },
  });
  logTest(
    'fixture: the forbidden columns really are populated (so an absence is a drop)',
    Boolean(populated?.sharedLinkToken) &&
      populated?.stripePaymentIntentId === 'pi_gtc267_fixture' &&
      populated?.amountPaid === 4900
  );

  const FORBIDDEN = [
    'sharedLinkToken',
    'stripePaymentIntentId',
    'paidAt',
    'amountPaid',
    'checkPlanInvocations',
    'firstCheckPlanAt',
    'checkPlanBeforeGate',
    'transitionAttempts',
    'transitionedToConfirmingAt',
    'planSnapshotIdAtConfirming',
    'blindAccept',
    'madeAnyEditBeforeCheckPlan',
    'manualAdditionsCount',
    'hostReadinessConfidence',
    'complianceAtFreeze',
    'freezeReason',
  ];

  const getRes = await fetch(`${BASE}/api/events/${ev.id}`, { headers: HOST_COOKIE });
  const getText = await getRes.text();
  const getLeaks = FORBIDDEN.filter((f) => getText.includes(`"${f}"`));
  logTest(
    'GET /api/events/:id serialises none of the credential, billing or telemetry columns',
    getLeaks.length === 0,
    `leaked: ${getLeaks.join(', ')}`
  );

  // The host's email was included for nobody: no caller in the tree reads
  // `event.host` off this route.
  logTest(
    'GET /api/events/:id no longer serialises the host or co-host email',
    !getText.includes(fixtures.user.email),
    'the host email is still in the response body'
  );

  const patchRes = await fetch(`${BASE}/api/events/${ev.id}`, {
    method: 'PATCH',
    headers: { ...HOST_COOKIE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: ev.name }),
  });
  const patchText = await patchRes.text();
  const patchLeaks = FORBIDDEN.filter((f) => patchText.includes(`"${f}"`));
  logTest(
    'PATCH /api/events/:id returns the same narrowed shape',
    patchRes.status === 200 && patchLeaks.length === 0,
    `status ${patchRes.status}; leaked: ${patchLeaks.join(', ')}`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 11 — GTC-269, rewritten at GTC-442: the credential POST /api/demo/session
// hands out
//
// The defect held closed here is NOT "the route has no credential". The route is
// DELIBERATELY reachable by anyone: GTC-015 (commit `f6e4b41`, 2026-03-08) removed
// its production gate on purpose, so a stranger on the deployed site can try the
// demo. Founder ruling, 2026-09-11: that product decision stands.
//
// What does not stand is a credential wider than the thing it is demoing. The route
// mints a `Session`, and a `Session` is a bearer credential for a whole `User` —
// `getUser` in `src/lib/auth/session.ts` resolves the cookie to a user with no event
// scoping whatsoever. GTC-269 bounded the old shared demo's session to one event.
//
// ⚠ GTC-442 (founder rulings, 1 Nov 2026, Q10, Q14, Q15): THE OLD SHARED DEMO IS RETIRED.
// The route now has one shape, `{ start: 'copy' }` (GTC-392 part A): a visitor's own
// sample, a throwaway account (`@demo-copy.invalid`) with one role, HOST on the copy
// made in the same transaction, for two hours. Every other body answers 404 and writes
// nothing. This suite was rewritten one for one on that shape: each assertion still
// asks what it asked of the shared session, of hers.
//
// ⚠ THE ROUTE SCANNER CANNOT BE THE EVIDENCE FOR THIS, and that is deliberate, not a
// gap. `POST /api/demo/session` carries no guard and no credential of any kind, so its
// verdict in `tests/security-route-scan-control.ts` is true and unchanged. The
// containment is not "who may call it" — it is "what the thing it hands back can
// reach". So this suite asserts the property itself, by ENUMERATING what the minted
// session reaches. It never counts `EventRole` rows: a row count is a statement about
// the implementation, and the contract is about reach.
//
// Fixture rule 4 (a negative needs a positive control) applies throughout. The
// legitimate path is asserted to still work in the same run as every refusal, because
// a route that 409s on everything, or 500s, or was renamed, also "refuses".
//
// Each sample is started as its own made-up visitor (a fresh address in the forwarding
// headers), so the per-visitor start limit never decides an assertion here. Every copy
// this suite starts is removed by id in its teardown.
// ─────────────────────────────────────────────────────────────────────────────

/** Read `session=` back out of a live response's Set-Cookie headers. */
function sessionCookieFrom(res: Response): string | null {
  const all =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : [res.headers.get('set-cookie') ?? ''];
  for (const raw of all as string[]) {
    const m = /(?:^|;\s*)session=([^;]*)/.exec(raw ?? '');
    if (m && m[1] && m[1].length > 0) return m[1];
  }
  return null;
}

async function testSuite11_DemoSessionScope(fixtures: Fixtures) {
  logSection('Test Suite 11: GTC-269, GTC-442 — a sample session reaches exactly its own copy');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const COPY_DOMAIN = '@demo-copy.invalid';
  const copyWhere = { isDemo: true, host: { user: { email: { endsWith: COPY_DOMAIN } } } };

  // ── The probe, same shape as suite 10 ────────────────────────────────────────
  let probeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/events/${fixtures.eventSent.id}/people`);
    probeOk = probe.status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  // ── The subject: no copy at the start, so every copy below is this suite's ───
  const copiesAtStart = await prisma.event.count({ where: copyWhere });
  logTest(
    'CONTROL: no sample copy is in the database at the start, so these assertions have a subject',
    copiesAtStart === 0,
    `found ${copiesAtStart}. A copy left by another run would be counted as this suite's. ` +
      'This is a loud failure on purpose: a silent skip here would be a suite that cannot ' +
      'report its red.'
  );
  if (copiesAtStart !== 0) return;

  // Row accounting, per the ticket: asserted by counting rows, not by reading a
  // status code. Recorded before anything is driven.
  const sessionsBefore = await prisma.session.count();
  const accountsBefore = await prisma.user.count({ where: { email: { endsWith: COPY_DOMAIN } } });
  const madeCopies = new Set<string>();
  const mintedTokens = new Set<string>();
  const visitor = () => {
    const b = randomBytes(3);
    return `100.${64 + (b[0] % 64)}.${b[1]}.${b[2]}`;
  };
  const startSample = async (cookie?: string) => {
    const ip = visitor();
    const res = await fetch(`${BASE}/api/demo/session`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
        'x-real-ip': ip,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({ start: 'copy' }),
    });
    const body = await res.json().catch(() => null);
    const token = sessionCookieFrom(res);
    if (token) mintedTokens.add(token);
    if (typeof body?.eventId === 'string') madeCopies.add(body.eventId);
    return { res, body, token };
  };
  const reachOf = async (token: string | null) => {
    const res = await fetch(`${BASE}/api/events`, {
      headers: { Cookie: `session=${token ?? ''}` },
    });
    const body = await res.json().catch(() => null);
    const events: Array<{ id: string; name: string; isDemo: boolean }> = (body?.events ?? []).map(
      (e: any) => ({ id: e.id, name: e.name, isDemo: e.isDemo })
    );
    return { status: res.status, events };
  };

  // ── 11.1 POSITIVE CONTROL: the sample path works for a stranger ──────────────
  const mint = await startSample();
  const copyId: string | undefined = mint.body?.eventId;
  const mintedToken = mint.token;
  const copyRow = copyId
    ? await prisma.event.findFirst({ where: { id: copyId, ...copyWhere }, select: { id: true } })
    : null;
  logTest(
    'CONTROL: an anonymous caller asking for a sample gets 200, a session cookie and her own copy',
    mint.res.status === 200 && mintedToken !== null && copyRow !== null,
    `status ${mint.res.status}; cookie ${mintedToken ? 'set' : 'ABSENT'}; ` +
      `copy ${copyRow ? 'found' : 'NOT found'} for eventId ${copyId}`
  );

  // ── 11.2 THE CONTRACT: enumerate what that session reaches ───────────────────
  //
  // `GET /api/events` takes a bare session with no event role and returns every
  // event the user holds any role on. That is the enumeration: whatever it lists is
  // what `requireEventRole` will then admit the holder to.
  const mintedCookie = mintedToken ? `session=${mintedToken}` : 'session=';
  const reach = await reachOf(mintedToken);
  logTest(
    'the minted session reaches EXACTLY ONE event, and it is her own copy',
    reach.status === 200 && reach.events.length === 1 && reach.events[0].id === copyId,
    `status ${reach.status}; reaches ${reach.events.length}: ` +
      reach.events.map((e) => `${e.id} "${e.name}" isDemo=${e.isDemo}`).join(' | ')
  );
  logTest(
    'every event the minted session reaches is a demo event',
    reach.events.length > 0 && reach.events.every((e) => e.isDemo === true),
    reach.events.map((e) => `${e.name} isDemo=${e.isDemo}`).join(' | ') || 'reached nothing'
  );

  // ── 11.3 The same session, aimed at a real event, is refused ─────────────────
  //
  // Paired with its positive control in the same second, on the same URL: the
  // fixture host's own cookie must still get 200 there. A 401 alone is also what a
  // broken route, a typo'd path and a 500 return.
  const crossRes = await fetch(`${BASE}/api/events/${fixtures.eventSent.id}`, {
    headers: { Cookie: mintedCookie },
  });
  const crossControl = await fetch(`${BASE}/api/events/${fixtures.eventSent.id}`, {
    headers: { Cookie: fixtures.user.sessionCookie },
  });
  logTest(
    'the minted session is refused on a non-demo event (401/403)',
    crossRes.status === 401 || crossRes.status === 403,
    `status ${crossRes.status} — expected 401 or 403`
  );
  logTest(
    'CONTROL: the real host still reaches that same event in the same run',
    crossControl.status === 200,
    `status ${crossControl.status} — if this is not 200 the refusal above proves nothing`
  );

  // ── 11.4 The credential is sample-shaped, not a standing one ─────────────────
  const mintedRow = mintedToken
    ? await prisma.session.findUnique({
        where: { token: mintedToken },
        select: { userId: true, expiresAt: true },
      })
    : null;
  const lifetimeMs = mintedRow ? mintedRow.expiresAt.getTime() - Date.now() : -1;
  const TWO_HOURS = 2 * 60 * 60 * 1000;
  logTest(
    'the minted session expires in hours, not the 30 days a real login gets',
    mintedRow !== null && lifetimeMs > 0 && lifetimeMs <= TWO_HOURS + 60_000,
    `lifetime ${Math.round(lifetimeMs / 60_000)} min — expected <= 120 min`
  );

  // ── 11.5 It does not clobber a session that is already there ─────────────────
  //
  // This is a live product bug in its own right, not hygiene: `/demo` is linked
  // unconditionally from the homepage, so a signed-in host was two clicks from
  // having their own `session` cookie silently replaced by the demo user's —
  // signed out of their own account and into the demo without being told.
  const sessionsBeforeClobber = await prisma.session.count();
  const clobber = await startSample(fixtures.user.sessionCookie);
  const clobberCookie = clobber.token;
  const sessionsAfterClobber = await prisma.session.count();

  logTest(
    'a caller who already holds a session is refused, not silently re-credentialed',
    clobber.res.status === 409,
    `status ${clobber.res.status} — expected 409`
  );
  logTest(
    'the refused call sets no session cookie, so the existing one survives',
    clobberCookie === null,
    clobberCookie ? `Set-Cookie carried session=${clobberCookie.slice(0, 12)}…` : ''
  );
  logTest(
    'the refused call creates NO Session row — counted, not inferred from the status',
    sessionsAfterClobber === sessionsBeforeClobber,
    `${sessionsBeforeClobber} before, ${sessionsAfterClobber} after`
  );

  const hostStillValid = await fetch(`${BASE}/api/events/${fixtures.eventSent.id}`, {
    headers: { Cookie: fixtures.user.sessionCookie },
  });
  logTest(
    "CONTROL: the real host's session still works after the refused sample call",
    hostStillValid.status === 200,
    `status ${hostStillValid.status}`
  );

  // ── 11.6 The account is a throwaway one, and hosts nothing real ──────────────
  //
  // What makes "exactly one event" durable rather than momentarily true: the session
  // belongs to an account made in the copy's own transaction, on the reserved copy
  // domain, that holds no role on and hosts no real event.
  const account = mintedRow
    ? await prisma.user.findUnique({ where: { id: mintedRow.userId }, select: { email: true } })
    : null;
  const realRoles = mintedRow
    ? await prisma.eventRole.count({
        where: { userId: mintedRow.userId, event: { isDemo: false } },
      })
    : -1;
  const realHosted = mintedRow
    ? await prisma.event.count({ where: { isDemo: false, host: { userId: mintedRow.userId } } })
    : -1;
  logTest(
    'the session belongs to a throwaway copy account that holds and hosts no real event',
    account !== null && account.email.endsWith(COPY_DOMAIN) && realRoles === 0 && realHosted === 0,
    `copy address ${account ? account.email.endsWith(COPY_DOMAIN) : 'no account'}; ` +
      `real roles ${realRoles}; real events hosted ${realHosted}`
  );

  // ── 11.7 THE MUTATION — prove the enumeration above actually catches a widening
  //
  // Founder instruction, 2026-09-11: "Mutate it: link the demo user to a second
  // event and prove the assertion catches it." A detector that has never fired is
  // not a detector. The link is made AFTER the session is minted.
  let mutationCaught = false;
  let mutationRestored = false;
  if (mintedRow) {
    await prisma.eventRole.create({
      data: { userId: mintedRow.userId, eventId: fixtures.eventSent.id, role: 'HOST' },
    });
    const widened = await reachOf(mintedToken);
    mutationCaught = widened.events.length > 1;
    logTest(
      'MUTATION: linking the sample account to a second event IS caught by 11.2',
      mutationCaught,
      `after linking, the enumeration reports ${widened.events.length} event(s) — if this ` +
        'is still 1, assertion 11.2 cannot see a widening and proves nothing'
    );

    // ── Isolation between samples, asserted rather than assumed ──────────────
    //
    // GTC-269's prune made a fresh shared session reach one event again. Each sample
    // now has its own account, so the property is that a SECOND sample, started while
    // the first account is widened, gets an account of its own that reaches only its
    // own copy, and the first visitor's session still works.
    const second = await startSample();
    const secondRow = second.token
      ? await prisma.session.findUnique({
          where: { token: second.token },
          select: { userId: true },
        })
      : null;
    const secondReach = await reachOf(second.token);
    const firstStill = await reachOf(mintedToken);
    logTest(
      'a second sample gets its own account, reaching only its own copy; the first session still works',
      second.res.status === 200 &&
        secondRow !== null &&
        secondRow.userId !== mintedRow.userId &&
        secondReach.events.length === 1 &&
        secondReach.events[0].id === second.body?.eventId &&
        secondReach.events[0].id !== copyId &&
        firstStill.status === 200,
      `status ${second.res.status}; own account ${secondRow ? secondRow.userId !== mintedRow.userId : 'none'}; ` +
        `reaches ${secondReach.events.length}; first session ${firstStill.status}`
    );

    await prisma.eventRole.deleteMany({
      where: { userId: mintedRow.userId, eventId: fixtures.eventSent.id },
    });
    const restored = await reachOf(mintedToken);
    mutationRestored = restored.events.length === 1;
    logTest(
      'MUTATION REVERTED: the enumeration is back to exactly one event',
      mutationRestored,
      `reports ${restored.events.length} event(s) after the revert`
    );
  }

  // ── 11.8 A real event named like a sample is never reached ───────────────────
  //
  // The copy is the visitor's by construction (made in her own transaction), never
  // looked up by name. A real event carrying the sample's name must be neither the
  // event handed back nor one the new session reaches.
  const decoyHost = await prisma.person.create({
    data: {
      name: 'GTC-442 decoy host',
      email: `gtc442-decoy-${randomBytes(4).toString('hex')}@example.com`,
    },
  });
  const decoy = await prisma.event.create({
    data: {
      name: 'Your sample gathering',
      startDate: new Date(),
      endDate: new Date(Date.now() + 3_600_000),
      status: 'DRAFT',
      isDemo: false,
      hostId: decoyHost.id,
    },
    select: { id: true },
  });
  const third = await startSample();
  const thirdReach = await reachOf(third.token);
  logTest(
    'with a real event named "Your sample gathering" present, a new sample never reaches it',
    third.res.status === 200 &&
      third.body?.eventId !== decoy.id &&
      thirdReach.events.length === 1 &&
      thirdReach.events.every((e) => e.id !== decoy.id && e.isDemo === true),
    `status ${third.res.status}; handed ${third.body?.eventId}; decoy ${decoy.id}; ` +
      `reaches ${thirdReach.events.map((e) => e.id).join(', ')}`
  );

  // ── 11.9 GTC-442: the old no-body shape is gone ──────────────────────────────
  //
  // Founder ruling Q15, 1 Nov 2026: a POST with no body answers 404 `{ error: 'Not
  // found' }`, sets no cookie and writes nothing. Before GTC-442 it minted the shared
  // Henderson session; if it still does, that row is deleted below by its token.
  const sessionsBeforeNoBody = await prisma.session.count();
  const usersBeforeNoBody = await prisma.user.count();
  const noBodyIp = visitor();
  const noBody = await fetch(`${BASE}/api/demo/session`, {
    method: 'POST',
    headers: { 'x-forwarded-for': noBodyIp, 'x-real-ip': noBodyIp },
  });
  const noBodyBody = await noBody.json().catch(() => null);
  const noBodyToken = sessionCookieFrom(noBody);
  if (noBodyToken) mintedTokens.add(noBodyToken);
  const sessionsAfterNoBody = await prisma.session.count();
  const usersAfterNoBody = await prisma.user.count();
  logTest(
    'a POST with no body answers 404 "Not found", sets no cookie and writes no row (GTC-442)',
    noBody.status === 404 &&
      noBodyBody?.error === 'Not found' &&
      noBodyToken === null &&
      sessionsAfterNoBody === sessionsBeforeNoBody &&
      usersAfterNoBody === usersBeforeNoBody,
    `status ${noBody.status}; error ${JSON.stringify(noBodyBody?.error)}; cookie ` +
      `${noBodyToken ? 'SET' : 'none'}; sessions ${sessionsBeforeNoBody}→${sessionsAfterNoBody}; ` +
      `users ${usersBeforeNoBody}→${usersAfterNoBody}`
  );

  // ── Teardown. Every row this suite wrote, removed in the same run, by id. ────
  //
  // Each copy goes with its people (its host and anyone stamped with its id), its
  // account and that account's sessions. A token minted by a shape that should have
  // been refused (a RED run) is deleted too, so a RED run leaks nothing.
  await prisma.event.delete({ where: { id: decoy.id } });
  await prisma.person.delete({ where: { id: decoyHost.id } });
  for (const id of madeCopies) {
    const ev = await prisma.event.findFirst({
      where: { id, ...copyWhere },
      select: { hostId: true, host: { select: { userId: true } } },
    });
    if (!ev) continue;
    const people = await prisma.person.findMany({
      where: { OR: [{ id: ev.hostId }, { sampleEventId: id }] },
      select: { id: true },
    });
    await prisma.event.delete({ where: { id } });
    await prisma.person.deleteMany({ where: { id: { in: people.map((p) => p.id) } } });
    if (ev.host.userId) {
      await prisma.user.deleteMany({
        where: { id: ev.host.userId, email: { endsWith: COPY_DOMAIN } },
      });
    }
  }
  await prisma.session.deleteMany({ where: { token: { in: [...mintedTokens] } } });

  const sessionsAfter = await prisma.session.count();
  const accountsAfter = await prisma.user.count({ where: { email: { endsWith: COPY_DOMAIN } } });
  logTest(
    'teardown: every Session row and every copy account this suite made is gone',
    sessionsAfter === sessionsBefore && accountsAfter === accountsBefore,
    `sessions ${sessionsBefore} → ${sessionsAfter}; copy accounts ${accountsBefore} → ${accountsAfter}`
  );
  console.log(
    `  ${YELLOW}row accounting: Session rows ${sessionsBefore} before → ${sessionsAfter} ` +
      `after; ${madeCopies.size} sample copies made and removed; mutation created and deleted${RESET}`
  );
}

/**
 * Test Suite 12 — GTC-270: the cron guard fails closed on an unset secret.
 *
 * WHY THE HEADLINE PROPERTY IS ASSERTED IN-PROCESS AND NOT OVER HTTP.
 *
 * The property is "an UNSET `CRON_SECRET` admits nobody". All three route modules
 * read the secret at module scope — `const CRON_SECRET = process.env.CRON_SECRET`
 * at the top of each file, evaluated once when the module loads. A test process
 * cannot unset the environment of a server that is already running, and the dev
 * server on :3000 has the secret set from `.env.local`, so over HTTP this suite can
 * only ever observe the CONFIGURED quadrant.
 *
 * `isNudgeRunHealthy` in `src/lib/sms/nudge-scheduler.ts` ([[GTC-214]]; retired at
 * [[GTC-339]], when the nudges cron stopped reading provider configuration for its
 * health) recorded the same problem and the same answer, for provider configuration
 * rather than this one: "Pure, and exported so both directions can be asserted
 * without a database or a provider — the live cron can only ever demonstrate one
 * quadrant per process, because provider configuration is captured at module
 * scope." That was this problem, solved once already in this tree before this suite.
 *
 * So the quadrants are split deliberately, and each part asserts what it alone can:
 *
 *   A  the predicate itself — pure, both directions, injected values, no I/O
 *   B  the six handlers with the secret DELETED BEFORE the module loads — the
 *      ticket's headline case, reproduced without restarting a server
 *   C  the live server, which HAS the secret, for the three states it can show
 *   D  the response body carries counts, never recipient names
 *   E  row accounting: no send happened, counted rather than assumed
 *
 * ⚠ B AND C DRIVE REAL SMS SENDER ROUTES, AND THE ORDERING IS THE SAFETY MECHANISM.
 * Every probe sits behind a canary on `/api/cron/wrap-up-dispatch` — the only one of
 * the three that can be SHOWN to send nothing on this database, because zero
 * undispatched `WrapUpLink` rows is asserted here rather than assumed. If the canary
 * is ADMITTED rather than refused, the guard is open, and the remaining probes are
 * not run at all: driving `/api/cron/nudges` through an open guard is the one thing
 * this ticket must never do to prove its own point. On a RED run the canary is
 * admitted, so RED drives wrap-up-dispatch and nothing else.
 */
async function testSuite12_CronSecretFailsClosed(_fixtures: Fixtures) {
  logSection('Test Suite 12: GTC-270 — the cron guard fails closed on an unset secret');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const inviteEventsBefore = await prisma.inviteEvent.count();
  const outboundBefore = await prisma.outboundMessage.count();

  // ── A. THE PREDICATE, PURE ──────────────────────────────────────────────────────
  //
  // This is the assertion the ticket exists for, and it is the only form of it that
  // is deterministic: no server, no database, no provider, no clock.
  let secretMod: {
    isCronSecretConfigured: (configured: string | undefined) => boolean;
    cronSecretAccepted: (
      configured: string | undefined,
      provided: string | null | undefined
    ) => boolean;
  } | null = null;
  try {
    secretMod = await import('../src/app/api/cron/cron-secret');
  } catch (e: any) {
    secretMod = null;
  }

  const predicate = (name: string, fn: () => boolean) => {
    if (!secretMod) {
      logTest(name, false, 'src/app/api/cron/cron-secret.ts does not exist or does not export it');
      return;
    }
    let ok = false;
    let err: string | undefined;
    try {
      ok = fn();
    } catch (e: any) {
      err = e.message;
    }
    logTest(name, ok, err);
  };

  predicate(
    'PREDICATE: an UNSET secret refuses a caller who supplies one — the whole ticket',
    () => secretMod!.cronSecretAccepted(undefined, 'anything-at-all') === false
  );
  predicate(
    'PREDICATE: an UNSET secret refuses a caller who supplies nothing',
    () => secretMod!.cronSecretAccepted(undefined, undefined) === false
  );
  predicate(
    'PREDICATE: an EMPTY secret is unset too, and refuses',
    () => secretMod!.cronSecretAccepted('', 'anything-at-all') === false
  );
  predicate(
    'PREDICATE: an EMPTY secret is not satisfied by an EMPTY credential ("" === "")',
    () => secretMod!.cronSecretAccepted('', '') === false
  );
  predicate(
    'PREDICATE: a SET secret refuses a wrong credential',
    () => secretMod!.cronSecretAccepted('s3cret-gtc270', 'wrong') === false
  );
  predicate(
    'PREDICATE: a SET secret refuses a missing credential',
    () => secretMod!.cronSecretAccepted('s3cret-gtc270', null) === false
  );
  predicate(
    'PREDICATE [POSITIVE CONTROL]: a SET secret ACCEPTS the right credential',
    () => secretMod!.cronSecretAccepted('s3cret-gtc270', 's3cret-gtc270') === true
  );
  predicate(
    'PREDICATE: isCronSecretConfigured(undefined) is false',
    () => secretMod!.isCronSecretConfigured(undefined) === false
  );
  predicate(
    'PREDICATE: isCronSecretConfigured("") is false',
    () => secretMod!.isCronSecretConfigured('') === false
  );
  predicate(
    'PREDICATE [POSITIVE CONTROL]: isCronSecretConfigured("s3cret") is true',
    () => secretMod!.isCronSecretConfigured('s3cret-gtc270') === true
  );

  // ── B. THE SIX HANDLERS, WITH THE SECRET UNSET AT MODULE LOAD ───────────────────
  //
  // `delete process.env.CRON_SECRET` runs BEFORE the first import of any route
  // module, so each module's own module-scope read sees undefined. That is the
  // deployment state the ticket is about, reproduced exactly, in-process.
  //
  // The module-scope capture is a wart in every other respect and it is the thing
  // that makes this assertion possible at all. Recorded because it looks accidental.
  const savedSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;

  const pendingWrapUps = await prisma.wrapUpLink.count({ where: { dispatched: false } });
  logTest(
    'SAFETY PRECONDITION: zero undispatched WrapUpLink rows, so the canary route sends nothing even if admitted',
    pendingWrapUps === 0,
    `${pendingWrapUps} undispatched row(s) — do not run this suite until that is zero`
  );

  // [[GTC-258]] — the follow-up and thank-you crons now also send one
  // email retry for a text TNZ reported failed. Zero, or do not drive.
  // The retryable outcomes, listed here rather than imported: either kind, so a superset of what
  // either sweep takes (`TEXT_OUTCOME_RETRIES` in src/lib/sms/text-outcome.ts).
  const TEXT_RETRYABLE = [
    'TEXT_DEAD_CHANNEL',
    'TEXT_OPTED_OUT',
    'TEXT_OUR_FAULT',
    'TEXT_UNDELIVERED',
    'TEXT_FAILED_UNRECOGNISED',
  ] as const;
  const textRetries = await (prisma as any).outboundMessage.count({
    where: {
      kind: { in: ['DECIDE_BY_FOLLOWUP', 'THANK_YOU'] },
      channel: 'TEXT',
      deliveryState: { in: [...TEXT_RETRYABLE] },
      retries: { none: {} },
    },
  });
  logTest(
    'SAFETY PRECONDITION: zero text retries waiting, so neither sweep emails',
    textRetries === 0,
    `${textRetries} retry candidate(s) — do not drive until that is zero`
  );

  type Handler = (req: NextRequest) => Promise<Response>;
  const req = (path: string, method: 'GET' | 'POST') =>
    new NextRequest(`http://localhost:3000${path}`, { method });

  let canaryRefused = false;
  if (pendingWrapUps === 0) {
    try {
      const wrapMod = (await import('../src/app/api/cron/wrap-up-dispatch/route')) as {
        GET: Handler;
        POST: Handler;
      };
      const canary = await wrapMod.POST(req('/api/cron/wrap-up-dispatch', 'POST'));
      canaryRefused = canary.status === 401;
      logTest(
        'CANARY: POST /api/cron/wrap-up-dispatch with CRON_SECRET unset is REFUSED (401)',
        canaryRefused,
        `status ${canary.status} — the guard is open; the remaining five handlers were NOT driven`
      );
      // Logged in BOTH states, never conditionally skipped: an assertion that does
      // not exist when the suite is red is one the red run cannot report.
      if (canaryRefused) {
        const wrapGet = await wrapMod.GET(req('/api/cron/wrap-up-dispatch', 'GET'));
        logTest(
          'unset secret: GET /api/cron/wrap-up-dispatch is refused (401)',
          wrapGet.status === 401,
          `status ${wrapGet.status}`
        );
      } else {
        logTest(
          'unset secret: GET /api/cron/wrap-up-dispatch is refused (401)',
          false,
          'NOT DRIVEN — the canary was admitted, so the guard is open'
        );
      }
    } catch (e: any) {
      logTest(
        'CANARY: POST /api/cron/wrap-up-dispatch with CRON_SECRET unset is REFUSED (401)',
        false,
        e.message
      );
    }
  }

  const drivenBehindCanary: [string, string, 'GET' | 'POST'][] = [
    ['../src/app/api/cron/decide-by-followups/route', '/api/cron/decide-by-followups', 'GET'],
    ['../src/app/api/cron/decide-by-followups/route', '/api/cron/decide-by-followups', 'POST'],
    ['../src/app/api/cron/nudges/route', '/api/cron/nudges', 'GET'],
    ['../src/app/api/cron/nudges/route', '/api/cron/nudges', 'POST'],
    // [[GTC-290]] (founder approval, Zone 6): the TNZ status poll. A refusal only — it runs nothing.
    ['../src/app/api/cron/tnz-status-poll/route', '/api/cron/tnz-status-poll', 'GET'],
    ['../src/app/api/cron/tnz-status-poll/route', '/api/cron/tnz-status-poll', 'POST'],
  ];

  for (const [modPath, apiPath, method] of drivenBehindCanary) {
    const name = `unset secret: ${method} ${apiPath} is refused (401)`;
    if (!canaryRefused) {
      logTest(
        name,
        false,
        'NOT DRIVEN — the canary was admitted, so the guard is open and driving an SMS sender through it was refused'
      );
      continue;
    }
    try {
      const mod = (await import(modPath)) as { GET: Handler; POST: Handler };
      const res = await mod[method](req(apiPath, method));
      logTest(name, res.status === 401, `status ${res.status}`);
    } catch (e: any) {
      logTest(name, false, e.message);
    }
  }

  if (savedSecret !== undefined) process.env.CRON_SECRET = savedSecret;

  // ── C. THE LIVE SERVER, WHICH HAS THE SECRET ────────────────────────────────────
  //
  // The dev server loads `.env.local`; this process does not (tsx loads `.env`, and
  // Prisma loads it for us — see the migrate-status banner). So the credential for
  // the positive control is read from the same file the server read, by hand. It is
  // never logged.
  let serverSecret: string | undefined;
  try {
    const dotenv = await import('dotenv');
    const envLocal = path.join(__dirname, '..', '.env.local');
    if (fs.existsSync(envLocal)) {
      serverSecret = dotenv.parse(fs.readFileSync(envLocal)).CRON_SECRET;
    }
  } catch {
    serverSecret = undefined;
  }

  let liveProbeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/cron/wrap-up-dispatch`, { method: 'POST' });
    liveProbeOk = probe.status === 401;
  } catch {
    liveProbeOk = false;
  }
  logTest(
    `LIVE CANARY: dev server on ${BASE} refuses an uncredentialed POST /api/cron/wrap-up-dispatch (401)`,
    liveProbeOk,
    'either the server is down, or its CRON_SECRET is unset and the guard is open — the live probes were NOT run'
  );

  const liveRefusals: [string, 'GET' | 'POST'][] = [
    ['/api/cron/wrap-up-dispatch', 'GET'],
    ['/api/cron/wrap-up-dispatch', 'POST'],
    ['/api/cron/decide-by-followups', 'GET'],
    ['/api/cron/decide-by-followups', 'POST'],
    ['/api/cron/nudges', 'GET'],
    ['/api/cron/nudges', 'POST'],
    // [[GTC-290]] (founder approval, Zone 6): refused with a wrong secret; never driven with the right one.
    ['/api/cron/tnz-status-poll', 'GET'],
    ['/api/cron/tnz-status-poll', 'POST'],
  ];

  for (const [apiPath, method] of liveRefusals) {
    const name = `live: ${method} ${apiPath} with a WRONG secret is refused (401)`;
    if (!liveProbeOk) {
      logTest(name, false, 'NOT DRIVEN — the live canary was admitted or the server is down');
      continue;
    }
    try {
      const res = await fetch(`${BASE}${apiPath}?secret=definitely-not-the-secret`, { method });
      logTest(name, res.status === 401, `status ${res.status}`);
    } catch (e: any) {
      logTest(name, false, e.message);
    }
  }

  // Both documented credential channels, asserted on the route that sends nothing.
  //
  // ⚠ [[GTC-274]] — "sends nothing" is TRUE ONLY WHILE ITS PRECONDITION HOLDS, so the drive now waits
  // on it, the way the decide-by drive below always has. With an undispatched WrapUpLink present,
  // `dispatchPendingWrapUpMessages` would text or email that guest. The precondition was asserted in
  // section B but not waited on here; it had to be checked by hand before every run.
  let queryChannelBody: any = null;
  if (liveProbeOk && serverSecret && pendingWrapUps === 0 && textRetries === 0) {
    try {
      const res = await fetch(
        `${BASE}/api/cron/wrap-up-dispatch?secret=${encodeURIComponent(serverSecret)}`
      );
      queryChannelBody = await res.json();
      logTest(
        'live [POSITIVE CONTROL]: GET /api/cron/wrap-up-dispatch with the RIGHT secret in ?secret= answers 200',
        res.status === 200,
        `status ${res.status}`
      );
    } catch (e: any) {
      logTest('live [POSITIVE CONTROL]: ?secret= channel answers 200', false, e.message);
    }
    try {
      const res = await fetch(`${BASE}/api/cron/wrap-up-dispatch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${serverSecret}` },
      });
      logTest(
        'live [POSITIVE CONTROL]: POST /api/cron/wrap-up-dispatch with the RIGHT secret in Authorization: Bearer answers 200',
        res.status === 200,
        `status ${res.status}`
      );
    } catch (e: any) {
      logTest('live [POSITIVE CONTROL]: Bearer channel answers 200', false, e.message);
    }
  } else {
    const why = !liveProbeOk
      ? 'the live canary was admitted or the server is down'
      : !serverSecret
        ? 'CRON_SECRET could not be read from .env.local, so the positive control cannot be constructed'
        : `NOT DRIVEN — ${pendingWrapUps} undispatched WrapUpLink row(s), so driving it could send (GTC-274)`;
    logTest('live [POSITIVE CONTROL]: ?secret= channel answers 200', false, why);
    logTest('live [POSITIVE CONTROL]: Bearer channel answers 200', false, why);
  }

  // ── D. THE RESPONSE BODY CARRIES COUNTS, NEVER RECIPIENT NAMES ──────────────────
  //
  // Every scheduler builds a per-recipient `errors` array as `${personName}: ${err}`
  // and the routes used to spread it straight into a 200 body, so an anonymous caller
  // got a list of guest names for every failed send. The trigger half of this ticket
  // is bounded by send stamps and time gates; this half was bounded by nothing.
  let responseMod: {
    withoutRecipientNames: <T extends object>(
      result: T
    ) => Omit<T, 'errors'> & { errorCount: number };
  } | null = null;
  try {
    responseMod = await import('../src/app/api/cron/cron-response');
  } catch {
    responseMod = null;
  }

  const leak = (name: string, fn: () => boolean) => {
    if (!responseMod) {
      logTest(
        name,
        false,
        'src/app/api/cron/cron-response.ts does not exist or does not export it'
      );
      return;
    }
    let ok = false;
    let err: string | undefined;
    try {
      ok = fn();
    } catch (e: any) {
      err = e.message;
    }
    logTest(name, ok, err);
  };

  leak('LEAK: a recipient name in `errors` does not survive into the wire body', () => {
    const body = responseMod!.withoutRecipientNames({
      errors: ['Amelia Turner: SMS_DISABLED', 'Proxy Rob Whittaker: SEND_FAILED'],
      sent: 2,
    });
    return !JSON.stringify(body).includes('Amelia') && !JSON.stringify(body).includes('Whittaker');
  });
  leak('LEAK: the `errors` key itself is gone from the wire body', () => {
    const body: any = responseMod!.withoutRecipientNames({ errors: ['Amelia Turner: x'], sent: 1 });
    return !('errors' in body);
  });
  leak('LEAK: the count survives, so a monitor still sees that sends failed', () => {
    const body = responseMod!.withoutRecipientNames({ errors: ['a: x', 'b: y'], sent: 2 });
    return body.errorCount === 2;
  });
  leak('LEAK: a result with no `errors` field reports errorCount 0, not undefined', () => {
    const body = responseMod!.withoutRecipientNames({ sent: 0, failed: 0 } as any);
    return body.errorCount === 0;
  });
  leak('LEAK: the rest of the result is preserved unchanged', () => {
    const body: any = responseMod!.withoutRecipientNames({ errors: ['a: x'], sent: 7, total: 9 });
    return body.sent === 7 && body.total === 9;
  });

  logTest(
    'LEAK [live]: the 200 body from /api/cron/wrap-up-dispatch carries errorCount and no `errors` key',
    queryChannelBody !== null &&
      typeof queryChannelBody.errorCount === 'number' &&
      !('errors' in queryChannelBody),
    queryChannelBody === null
      ? 'the positive control did not run, so there is no body to inspect'
      : `body keys: ${Object.keys(queryChannelBody).join(', ')}`
  );

  // ⚠ THE SECOND LIVE BODY, AND WHY IT IS DECIDE-BY AND NOT NUDGES.
  //
  // Mutation M3 — `withoutRecipientNames` deleted from the decide-by route — produced
  // ZERO failures on the first attempt. The pure assertions above prove the helper
  // works; nothing proved that this route calls it. An unasserted line in a security
  // fix is a line a future tidy-up deletes with the suite still green, so it is closed
  // here rather than noted.
  //
  // GTC-270's own Reproduce section nominates this route for probing ("USE
  // decide-by-followups OR wrap-up-dispatch FOR THE PROBE, NOT nudges"). The sweep is
  // inert on this database and that is ASSERTED below, not assumed.
  //
  // ⚠ [[GTC-251]] slice 251b (founder ruling 4.5, 2026-09-30) — WIDENED, NOT LOOSENED. The
  // follow-up gained an email leg, so a maybe with an email and no phone is now a candidate and
  // "no phone" no longer proves the sweep sends nothing. The count is now the sweep's own
  // population — an unstamped MAYBE, with a phone OR an email, on a sent and live event
  // (`findDecideByFollowupCandidates`'s root query) — which covers every person the old count
  // covered on a live event, and every email-only maybe as well. What it no longer counts is a
  // maybe on an event that has ENDED, which the sweep never reaches (`SENT_AND_LIVE` is its root
  // filter); counting those would stop the live drive for rows that cannot be sent to.
  //
  // /api/cron/nudges is NOT driven with a valid credential anywhere in this suite, by
  // founder instruction. Its copy of the redaction is held by the shared helper and by
  // the mutation log in docs/tickets/GTC-270.md, not by a live red.
  const decideByReachable = await prisma.assignment.count({
    where: {
      response: 'MAYBE',
      decideByFollowupSentAt: null,
      item: { team: { event: SENT_AND_LIVE() } },
      person: { OR: [{ phoneNumber: { not: null } }, { email: { not: null } }] },
    },
  });
  logTest(
    'SAFETY PRECONDITION: zero decide-by candidates with a phone or an email on a live event, so the sweep sends nothing',
    decideByReachable === 0,
    `${decideByReachable} candidate(s) with a phone or an email — do not drive this route until that is zero`
  );

  if (liveProbeOk && serverSecret && decideByReachable === 0 && textRetries === 0) {
    try {
      const res = await fetch(
        `${BASE}/api/cron/decide-by-followups?secret=${encodeURIComponent(serverSecret)}`
      );
      const body = await res.json();
      logTest(
        'LEAK [live]: the 200 body from /api/cron/decide-by-followups carries errorCount and no `errors` key',
        res.status === 200 && typeof body.errorCount === 'number' && !('errors' in body),
        `status ${res.status}; body keys: ${Object.keys(body).join(', ')}`
      );
    } catch (e: any) {
      logTest(
        'LEAK [live]: the 200 body from /api/cron/decide-by-followups carries errorCount and no `errors` key',
        false,
        e.message
      );
    }
  } else {
    logTest(
      'LEAK [live]: the 200 body from /api/cron/decide-by-followups carries errorCount and no `errors` key',
      false,
      decideByReachable !== 0
        ? 'NOT DRIVEN — a decide-by candidate has a phone or an email, so driving it could send'
        : 'NOT DRIVEN — the live canary was admitted, the server is down, or the secret was unreadable'
    );
  }

  // ── E. ROW ACCOUNTING — THE NO-SEND IS COUNTED, NOT TRUSTED ─────────────────────
  //
  // `logInviteEvent` in src/lib/invite-events.ts writes one InviteEvent row per send
  // ATTEMPT that reaches a provider or is refused as invalid or opted out. So an
  // unchanged count is the proof that nothing in this suite reached a provider, and it
  // does not depend on the fixture happening to have no reachable numbers.
  //
  // ⚠ [[GTC-274]] — CORRECTED: not "blocked alike". `sendSms` writes NO row when it
  // returns SMS_DISABLED — for an unconfigured provider or the live switch off — so this
  // count cannot see those refusals. It still sees every send that reached a provider,
  // which is what it is here to prove.
  const inviteEventsAfter = await prisma.inviteEvent.count();
  logTest(
    'NO SEND: InviteEvent row count is unchanged across this suite',
    inviteEventsAfter === inviteEventsBefore &&
      (await prisma.outboundMessage.count()) === outboundBefore,
    `${inviteEventsBefore} before → ${inviteEventsAfter} after; a send ATTEMPT of any kind writes one`
  );
  console.log(
    `  ${YELLOW}row accounting: InviteEvent ${inviteEventsBefore} before → ${inviteEventsAfter} after${RESET}`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 13 — GTC-271: the LIST route serialises the same forbidden columns
//
// GTC-267 narrowed `GET` and `PATCH` on `/api/events/[id]` behind `EVENT_WIRE_SELECT`
// and asserted the narrowing in suite 10. It did not touch `GET /api/events`, which
// calls `prisma.event.findMany` with an `include` and no sibling top-level `select` —
// "all scalars, plus these relations". Every column suite 10 forbids is a scalar on
// `Event`, so the list route hands back all sixteen for EVERY event the caller holds
// a role on.
//
// This is NOT suite 10's anonymous class. The route calls `getUser` and filters on
// `eventRoles.some.userId`, so a caller only ever sees events they already hold a role
// on. What is under test is the WIDTH of the response, not who can reach it.
//
// `sharedLinkToken` is the one that matters: `CREDENTIAL_COLUMNS` in
// `tests/security-route-scan.ts` declares it a credential, and
// `POST /api/join/[token]/claim` authenticates on it. A `COORDINATOR` on the event
// gets it too — 13.4 asserts that case with its own caller rather than assuming the
// HOST result generalises.
//
// The forbidden columns are POPULATED before the read, so an absence in the response
// is a DROP and not a gap. That is suite 10's standard, and it caught a real gap there.
// ─────────────────────────────────────────────────────────────────────────────
async function testSuite13_EventListSelect(fixtures: Fixtures) {
  logSection('Test Suite 13: GTC-271 — the events LIST route narrows its wire shape');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const ev = fixtures.eventSent;
  const HOST_COOKIE = { Cookie: fixtures.user.sessionCookie };

  // ── The probe ────────────────────────────────────────────────────────────────
  let probeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/events`);
    probeOk = probe.status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — GET /api/events answers 401 with no cookie`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  // ── 13.1 FIXTURE: populate the forbidden columns FIRST ───────────────────────
  //
  // The shared link is minted through its own route (`POST /api/events/[id]/shared-link`)
  // — the real writer, per fixture rule 1. The billing and telemetry scalars are written
  // directly, the same recorded exception suite 10 takes: their real writer is the Stripe
  // webhook, which cannot be driven offline, and they are inert — nothing reads them back
  // and nothing derives from them. What is under test is the serialiser, not how the
  // columns came to hold a value.
  //
  // Written unconditionally rather than relying on suite 10 having run first: a suite
  // whose red depends on another suite's side effects is a suite that goes green when
  // someone reorders main().
  const linkRes = await fetch(`${BASE}/api/events/${ev.id}/shared-link`, {
    method: 'POST',
    headers: HOST_COOKIE,
  });
  logTest(
    'fixture: the shared link was minted through its own route',
    linkRes.status === 200,
    `got ${linkRes.status}`
  );

  await prisma.event.update({
    where: { id: ev.id },
    data: {
      stripePaymentIntentId: 'pi_gtc271_fixture',
      paidAt: new Date(),
      amountPaid: 4900,
      checkPlanInvocations: 3,
      checkPlanBeforeGate: true,
      blindAccept: true,
      madeAnyEditBeforeCheckPlan: true,
      manualAdditionsCount: 7,
      hostReadinessConfidence: 'HIGH',
      transitionAttempts: 2,
    },
  });

  const populated = await prisma.event.findUnique({
    where: { id: ev.id },
    select: { sharedLinkToken: true, stripePaymentIntentId: true, amountPaid: true },
  });
  logTest(
    'fixture: the forbidden columns really are populated (so an absence is a drop)',
    Boolean(populated?.sharedLinkToken) &&
      populated?.stripePaymentIntentId === 'pi_gtc271_fixture' &&
      populated?.amountPaid === 4900,
    `sharedLinkToken ${populated?.sharedLinkToken ? 'set' : 'NULL'}; ` +
      `stripePaymentIntentId ${populated?.stripePaymentIntentId}; amountPaid ${populated?.amountPaid}`
  );

  // ── 13.2 THE CONTRACT: none of the sixteen leave over the wire ───────────────
  //
  // The same sixteen names suite 10 holds for the single-event route. Kept as its own
  // list on purpose: if the two ever diverge, that divergence should show up as a test
  // change and be argued, not inherited silently from a shared constant.
  const FORBIDDEN_LIST = [
    'sharedLinkToken',
    'stripePaymentIntentId',
    'paidAt',
    'amountPaid',
    'checkPlanInvocations',
    'firstCheckPlanAt',
    'checkPlanBeforeGate',
    'transitionAttempts',
    'transitionedToConfirmingAt',
    'planSnapshotIdAtConfirming',
    'blindAccept',
    'madeAnyEditBeforeCheckPlan',
    'manualAdditionsCount',
    'hostReadinessConfidence',
    'complianceAtFreeze',
    'freezeReason',
  ];

  const listRes = await fetch(`${BASE}/api/events`, { headers: HOST_COOKIE });
  const listText = await listRes.text();
  const listBody = JSON.parse(listText);
  const listLeaks = FORBIDDEN_LIST.filter((f) => listText.includes(`"${f}"`));

  logTest(
    'GET /api/events serialises none of the credential, billing or telemetry columns',
    listRes.status === 200 && listLeaks.length === 0,
    `status ${listRes.status}; leaked ${listLeaks.length}/16: ${listLeaks.join(', ')}`
  );

  // The value itself, not just the key — a select that renamed the field would still
  // be handing out the credential.
  logTest(
    'GET /api/events does not carry the shared-link credential VALUE under any key',
    populated?.sharedLinkToken ? !listText.includes(populated.sharedLinkToken) : false,
    populated?.sharedLinkToken
      ? 'the minted sharedLinkToken string appears in the list response body'
      : 'fixture has no sharedLinkToken — this assertion proves nothing, fix 13.1 first'
  );

  // ── 13.3 POSITIVE CONTROL: the fields /plan/events renders are all still there ─
  //
  // Paired with 13.2 in the same run and on the same response. An empty response, a
  // 500, or a select that dropped half the page would also pass 13.2 — this is what
  // separates "narrowed" from "broken". The list is the `Event` interface in
  // `src/app/plan/events/page.tsx`, field for field, plus the three fields suite 11
  // reads off this same route.
  const rows: any[] = listBody?.events ?? [];
  const row = rows.find((e: any) => e.id === ev.id);
  logTest(
    'CONTROL: the host still gets their event back from the list',
    row !== undefined,
    `the list returned ${rows.length} event(s), none with id ${ev.id}`
  );

  if (row) {
    // `setup` is legitimately null on an event with no EventSetup row, so presence of
    // the KEY is what is asserted — that is what `event.setup ? … : …` in the page reads.
    const RENDERED = [
      'id',
      'name',
      'status',
      'startDate',
      'endDate',
      'guestCount',
      'occasionType',
      'archived',
      'createdAt',
      'setup',
    ];
    const missing = RENDERED.filter((k) => !(k in row));
    logTest(
      'CONTROL: every field /plan/events renders is present in the narrowed row',
      missing.length === 0,
      `missing: ${missing.join(', ')}`
    );

    logTest(
      'CONTROL: _count.teams survives — the page renders it as "N teams"',
      typeof row?._count?.teams === 'number',
      `_count is ${JSON.stringify(row?._count)}`
    );

    // Suite 11 (GTC-269) enumerates what a demo session reaches off THIS route and
    // reads `isDemo` off each row. Narrowing this select without `isDemo` would turn
    // that enumeration into a silent pass.
    logTest(
      'CONTROL: isDemo survives — suite 11 enumerates the demo blast radius with it',
      'isDemo' in row,
      'isDemo is absent; suite 11 would read undefined and its every() would be vacuous'
    );
  }

  // The page itself answers, not just its data source.
  const pageRes = await fetch(`${BASE}/plan/events`, { headers: HOST_COOKIE });
  logTest(
    'CONTROL: /plan/events still answers 200',
    pageRes.status === 200,
    `status ${pageRes.status}`
  );

  // ── 13.4 A COORDINATOR-only caller sees no join credential either ────────────
  //
  // The route filters on `eventRoles.some.userId` with NO role predicate, so a
  // COORDINATOR is admitted to the list on equal terms with the HOST. Asserted with its
  // own caller rather than inferred from 13.2: "the host does not get it" and "nobody
  // gets it" are different claims.
  const coordUser = await prisma.user.create({
    data: { email: `gtc271-coordinator-${Date.now()}@gather.test` },
  });
  const coordToken = randomBytes(32).toString('hex');
  await prisma.session.create({
    data: {
      token: coordToken,
      userId: coordUser.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  await prisma.eventRole.create({
    data: { userId: coordUser.id, eventId: ev.id, role: 'COORDINATOR' },
  });

  try {
    const coordRes = await fetch(`${BASE}/api/events`, {
      headers: { Cookie: `session=${coordToken}` },
    });
    const coordText = await coordRes.text();
    const coordBody = JSON.parse(coordText);
    const coordRows: any[] = coordBody?.events ?? [];

    logTest(
      'CONTROL: the COORDINATOR really does reach the event through this route',
      coordRes.status === 200 && coordRows.some((e: any) => e.id === ev.id),
      `status ${coordRes.status}; reached ${coordRows.length} event(s) — if this is 0 ` +
        'the refusal below proves nothing'
    );

    const coordLeaks = FORBIDDEN_LIST.filter((f) => coordText.includes(`"${f}"`));
    logTest(
      'a COORDINATOR-only caller gets none of the sixteen columns either',
      coordLeaks.length === 0,
      `leaked ${coordLeaks.length}/16: ${coordLeaks.join(', ')}`
    );
    logTest(
      'a COORDINATOR-only caller does not get the shared-link credential VALUE',
      populated?.sharedLinkToken ? !coordText.includes(populated.sharedLinkToken) : false,
      'the minted sharedLinkToken string appears in the coordinator list response'
    );
  } finally {
    // Row accounting: this suite leaves nothing behind. `cleanup()` keys off the
    // fixture host email and the fixture event names, neither of which matches this
    // user, so it would survive every future run if it were not removed here.
    await prisma.eventRole.deleteMany({ where: { userId: coordUser.id } });
    await prisma.session.deleteMany({ where: { userId: coordUser.id } });
    await prisma.user.deleteMany({ where: { id: coordUser.id } });
  }
}

async function testSuite14_PaymentIsNotIdentity() {
  logSection('Test Suite 14: GTC-280 — a paid receipt never returns a credential');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';

  /*
   * THE CONTRACT: a payment may CREATE an event and ATTACH it to an address. It
   * may never, on its own, return a credential for an account.
   *
   * Before GTC-280, `POST /api/events` looked the Stripe address up in `User`
   * and — found or created — wrote a 30-day `Session` and set the `session`
   * cookie. Paying $12 with a known host's address returned a logged-in session
   * as that host.
   *
   * ⚠ THE END-TO-END PROOF IS NOT HERE, AND ITS ABSENCE IS NAMED RATHER THAN
   * PAPERED OVER. Driving the paid path needs a really-completed Checkout
   * Session, and Stripe has no API that fakes one. That proof lives in
   * `npm run test:gtc280-paid`, is run deliberately, and its output is recorded
   * in the ticket. What is asserted below is everything that does NOT need a
   * charge — which includes the invariant itself, because a cookie the route
   * cannot set on any path is a cookie it cannot set on the paid one either.
   */

  const readCode = (p: string) =>
    require('fs')
      .readFileSync(p, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  const eventsRoute = readCode('src/app/api/events/route.ts');
  const verifyRoute = readCode('src/app/api/auth/verify/route.ts');

  logTest(
    'POST /api/events sets no session cookie on any path',
    !/\.set\(\s*[\'"`]session[\'"`]/.test(eventsRoute),
    'the route file contains a session cookie set'
  );
  logTest(
    'CONTROL: POST /api/auth/verify still does — the detector finds one where one exists',
    /\.set\(\s*[\'"`]session[\'"`]/.test(verifyRoute),
    'the detector matched nothing anywhere, so the assertion above proves nothing'
  );
  logTest(
    'POST /api/events creates no Session row either — the cookie is not the only way to hand one out',
    !/session\s*\.\s*create\s*\(/.test(eventsRoute),
    'the route file creates a Session'
  );
  logTest(
    'CONTROL: POST /api/auth/verify still creates one',
    /session\.create\(/.test(verifyRoute),
    'the detector matched nothing anywhere'
  );

  // ── Live ─────────────────────────────────────────────────────────────────────
  let probeOk = false;
  try {
    probeOk = (await fetch(`${BASE}/api/events`)).status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — GET /api/events answers 401 with no cookie`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  const before = await prisma.session.count();

  const noReceipt = await fetch(`${BASE}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const badReceipt = await fetch(`${BASE}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stripeSessionId: 'cs_test_gtc280_security_suite' }),
  });

  logTest(
    'a call with no receipt is refused 402, and the receipt is still the only gate — no 401 anywhere',
    noReceipt.status === 402,
    `got ${noReceipt.status}`
  );
  logTest(
    'a call with an unusable receipt is refused 400 before any write',
    badReceipt.status === 400,
    `got ${badReceipt.status}`
  );
  logTest(
    'neither refusal returned a session cookie',
    !(noReceipt.headers.get('set-cookie') ?? '').includes('session=') &&
      !(badReceipt.headers.get('set-cookie') ?? '').includes('session='),
    'a Set-Cookie carrying session= came back from a refused call'
  );
  logTest(
    'and neither created a Session row — counted before and after, not read off the status code',
    (await prisma.session.count()) === before,
    'the Session row count moved during two refused calls'
  );
}

/**
 * Suite 15 — [[GTC-264]] Phase 3 / [[GTC-229]]: TNZ's ONE webhook fails closed, and the
 * Twilio-shaped `/api/sms/inbound` is gone.
 *
 * TNZ send delivery reports and replies to one URL (their answer D1, 2026-09-15), so one route,
 * `POST /api/sms/tnz-webhook`, authenticates both. It replaces `/api/sms/inbound`, which checked
 * nothing and wrote `SmsOptOut` and `Person.smsOptedOut` (Zone 7) for any caller; that route was
 * DELETED, not guarded, on founder ruling (plan Q2).
 *
 * A. THE PREDICATES, PURE — the GTC-270 shape: no server, no database, no clock.
 * B. LIVE, against the dev server. Both refusals hold WHETHER OR NOT the server has the secret:
 *    one presents nothing, the other presents made-up values in both places. The old route is
 *    driven with `GET` only, so even before the build this suite never posts to a Zone 7 writer.
 *    The full behaviour — every status, every write — is held in process by
 *    tests/tnz-webhook-route-test.ts; this suite holds the security contract on the real server.
 */
async function testSuite15_TnzWebhookFailsClosed() {
  logSection(
    'Test Suite 15: GTC-264 / GTC-229 — the TNZ webhook fails closed; /api/sms/inbound is gone'
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';

  // ── A. THE PREDICATES, PURE ─────────────────────────────────────────────────────
  let authMod: {
    isTnzCallbackConfigured: (secret: string | undefined, sender: string | undefined) => boolean;
    tnzCallbackAccepted: (
      secret: string | undefined,
      sender: string | undefined,
      presentedSecret: string | null | undefined,
      presentedSender: string | null | undefined
    ) => boolean;
  } | null = null;
  try {
    authMod = await import('../src/app/api/sms/tnz-callback-auth');
  } catch {
    authMod = null;
  }

  const predicate = (name: string, fn: () => boolean) => {
    if (!authMod) {
      logTest(
        name,
        false,
        'src/app/api/sms/tnz-callback-auth.ts does not exist or does not export it'
      );
      return;
    }
    let ok = false;
    let err: string | undefined;
    try {
      ok = fn();
    } catch (e: any) {
      err = e.message;
    }
    logTest(name, ok, err);
  };

  predicate(
    'PREDICATE: an UNSET TNZ_CALLBACK_SECRET is not configured',
    () => authMod!.isTnzCallbackConfigured(undefined, 'sender-gtc264') === false
  );
  predicate(
    'PREDICATE: an EMPTY TNZ_CALLBACK_SECRET is unset too',
    () => authMod!.isTnzCallbackConfigured('', 'sender-gtc264') === false
  );
  predicate(
    'PREDICATE: an EMPTY configured pair is not satisfied by an EMPTY presented pair ("" === "")',
    () => authMod!.tnzCallbackAccepted('', '', '', '') === false
  );
  predicate(
    'PREDICATE [POSITIVE CONTROL]: the right secret and sender are ACCEPTED',
    () =>
      authMod!.tnzCallbackAccepted(
        's3cret-gtc264',
        'sender-gtc264',
        's3cret-gtc264',
        'sender-gtc264'
      ) === true
  );

  // ── B. LIVE ─────────────────────────────────────────────────────────────────────
  const reportsBefore = await prisma.smsDeliveryReport.count();
  const optOutsBefore = await prisma.smsOptOut.count();

  const liveStatus = async (method: 'GET' | 'POST', apiPath: string, init: RequestInit = {}) => {
    try {
      const res = await fetch(`${BASE}${apiPath}`, { method, ...init });
      return res.status;
    } catch {
      return null;
    }
  };

  const bare = await liveStatus('POST', '/api/sms/tnz-webhook', {
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  logTest(
    'live: POST /api/sms/tnz-webhook with no credential is refused (401)',
    bare === 401,
    `status ${bare} — null means the dev server is down`
  );

  const madeUp = {
    Sender: 'made-up-gtc264@sender.invalid',
    APIKey: 'made-up-gtc264-not-the-secret',
    Type: 'SMS',
    MessageID: 'gtc264-live-probe',
    Destination: '+6421000001',
    Status: 'SUCCESS',
    Result: 'delivered',
  };
  const forged = await liveStatus('POST', '/api/sms/tnz-webhook', {
    headers: {
      'content-type': 'application/json',
      authorization: madeUp.APIKey,
      'x-sender': madeUp.Sender,
    },
    body: JSON.stringify(madeUp),
  });
  logTest(
    'live: POST /api/sms/tnz-webhook with made-up credentials in headers AND body is refused (401)',
    forged === 401,
    `status ${forged}`
  );

  const gone = await liveStatus('GET', '/api/sms/inbound');
  logTest(
    'live: GET /api/sms/inbound answers 404 — the Twilio-shaped route is deleted, not guarded',
    gone === 404,
    `status ${gone}`
  );

  logTest(
    'live: the drives above wrote no SmsDeliveryReport and no SmsOptOut row',
    (await prisma.smsDeliveryReport.count()) === reportsBefore &&
      (await prisma.smsOptOut.count()) === optOutsBefore,
    'a refused or absent route wrote a row'
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 16 — GTC-400: a dish edit stays inside the event in its address
//
// PATCH /api/events/[id]/items/[itemId] checks the caller's role on the event in the
// address. Before GTC-400 it then found the dish by its own id alone, so a host or a
// coordinator of one event could edit another event's dish by putting their own event's
// id in the address. The DELETE in the same file always checked; the PATCH now gives the
// same answer (400 "Item does not belong to this event") before it builds or writes.
//
// Driven over HTTP with a session cookie, as suite 10 is: the route reads its session
// through `cookies()`, which needs a real request. The host is the fixtures' own signed-in
// host. The coordinator is signed in the same way the fixtures sign in the host (a User,
// a Session row and its cookie), with a COORDINATOR EventRole on event A ONLY, and linked
// to event A's team A coordinator. That sign-in is this suite's own and is removed at the
// end, with the ledger rows its edits wrote and the two dishes' names put back, so the
// standing fixture is left as the suite found it.
// ─────────────────────────────────────────────────────────────────────────────

const GTC400_COORD_EMAIL = 'security-coord-gtc400@gather.test';
const NOT_THIS_EVENT = 'Item does not belong to this event';

async function testSuite16_ItemEditStaysInItsEvent(fixtures: Fixtures) {
  logSection('Test Suite 16: GTC-400 — a dish edit stays inside the event in its address');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const evA = fixtures.eventDraft;
  const evB = fixtures.eventPast;
  const HOST_COOKIE = fixtures.user.sessionCookie;

  let probeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/events/${evA.id}/people`);
    probeOk = probe.status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  const dishOf = (eventId: string) =>
    prisma.item.findFirst({ where: { team: { eventId } }, orderBy: { id: 'asc' } });
  const dishA = await dishOf(evA.id);
  const dishB = await dishOf(evB.id);
  logTest(
    'fixture: event A and event B are two events, and each has a dish',
    evA.id !== evB.id && Boolean(dishA) && Boolean(dishB),
    `A ${evA.id} dish ${dishA?.id}; B ${evB.id} dish ${dishB?.id}`
  );
  if (!dishA || !dishB) return;

  const patch = async (eventId: string, itemId: string, cookie: string, body: unknown) => {
    const res = await fetch(`${BASE}/api/events/${eventId}/items/${itemId}`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, json };
  };
  const rowOf = async (id: string) =>
    JSON.stringify(await prisma.item.findUnique({ where: { id } }));
  /** Ledger rows on either event, or about either dish wherever they were filed. */
  const ledgerCount = () =>
    prisma.auditEntry.count({
      where: {
        OR: [{ eventId: { in: [evA.id, evB.id] } }, { targetId: { in: [dishA.id, dishB.id] } }],
      },
    });

  /** Ledger rows about the two dishes before this suite: the clean-up removes only newer ones. */
  const entriesAtStart = new Set(
    (
      await prisma.auditEntry.findMany({
        where: { targetId: { in: [dishA.id, dishB.id] } },
        select: { id: true },
      })
    ).map((e) => e.id)
  );
  const coordPersonId = evA.teamA.coordinator.personId;
  const coordPersonAtStart = await prisma.person.findUnique({
    where: { id: coordPersonId },
    select: { userId: true },
  });
  let coordUserId: string | null = null;
  try {
    // ── (a) A's host, A's address, B's dish ─────────────────────────────────────
    const bBefore = await rowOf(dishB.id);
    const ledgerBeforeA = await ledgerCount();
    const a = await patch(evA.id, dishB.id, HOST_COOKIE, { name: 'GTC-400 cross-event edit' });
    logTest(
      `PATCH /api/events/:A/items/:dishOfB by A's host — refused 400 "${NOT_THIS_EVENT}"`,
      a.status === 400 && a.json?.error === NOT_THIS_EVENT,
      `got ${a.status} ${JSON.stringify(a.json)}`
    );
    logTest(
      "  ...and event B's dish is unchanged in the database (the whole row)",
      (await rowOf(dishB.id)) === bBefore,
      'the dish row changed'
    );
    logTest(
      '  ...and no ledger row was written',
      (await ledgerCount()) === ledgerBeforeA,
      'a ledger row was written'
    );

    // ── (b) the same host, her own event's dish: still allowed, and it lands ─────
    const ownName = `GTC-400 own dish ${randomBytes(3).toString('hex')}`;
    const ledgerBeforeB = await ledgerCount();
    const b = await patch(evA.id, dishA.id, HOST_COOKIE, { name: ownName });
    const landed = await prisma.item.findUnique({ where: { id: dishA.id } });
    logTest(
      "PATCH /api/events/:A/items/:dishOfA by A's host — still 200, and the new name is in the database",
      b.status === 200 && landed?.name === ownName,
      `got ${b.status}; stored name ${JSON.stringify(landed?.name)}`
    );
    logTest(
      '  CONTROL: that edit wrote its ledger row, so the ledger read in (a) and (c) can see one',
      (await ledgerCount()) === ledgerBeforeB + 1,
      'the own-dish edit wrote no ledger row'
    );

    // ── (c) a coordinator of event A only, A's address, B's dish ────────────────
    await prisma.user.deleteMany({ where: { email: GTC400_COORD_EMAIL } });
    const coordUser = await prisma.user.create({ data: { email: GTC400_COORD_EMAIL } });
    coordUserId = coordUser.id;
    const coordToken = randomBytes(32).toString('hex');
    await prisma.session.create({
      data: {
        userId: coordUser.id,
        token: coordToken,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.eventRole.create({
      data: { userId: coordUser.id, eventId: evA.id, role: 'COORDINATOR' },
    });
    await prisma.person.update({ where: { id: coordPersonId }, data: { userId: coordUser.id } });
    const COORD_COOKIE = `session=${coordToken}`;

    const roles = await prisma.eventRole.findMany({ where: { userId: coordUser.id } });
    const signedIn = await patch(evA.id, dishA.id, COORD_COOKIE, {});
    logTest(
      "fixture: the coordinator holds a role on event A only, and her session passes A's guard (an empty edit of A's dish answers 200)",
      roles.length === 1 &&
        roles[0].eventId === evA.id &&
        roles[0].role === 'COORDINATOR' &&
        signedIn.status === 200,
      `roles ${JSON.stringify(roles.map((r) => [r.eventId, r.role]))}; got ${signedIn.status}`
    );

    const bBeforeC = await rowOf(dishB.id);
    const ledgerBeforeC = await ledgerCount();
    const c = await patch(evA.id, dishB.id, COORD_COOKIE, {
      name: 'GTC-400 cross-event edit by a coordinator',
    });
    logTest(
      `PATCH /api/events/:A/items/:dishOfB by a coordinator of A — refused 400 "${NOT_THIS_EVENT}"`,
      c.status === 400 && c.json?.error === NOT_THIS_EVENT,
      `got ${c.status} ${JSON.stringify(c.json)}`
    );
    logTest(
      "  ...and event B's dish is unchanged in the database (the whole row)",
      (await rowOf(dishB.id)) === bBeforeC,
      'the dish row changed'
    );
    logTest(
      '  ...and no ledger row was written',
      (await ledgerCount()) === ledgerBeforeC,
      'a ledger row was written'
    );

    // ── (d) a dish that does not exist ──────────────────────────────────────────
    const d = await patch(evA.id, `gtc400-missing-${randomBytes(6).toString('hex')}`, HOST_COOKIE, {
      name: 'GTC-400 no such dish',
    });
    logTest(
      'PATCH /api/events/:A/items/:missing by A\'s host — still 404 "Item not found"',
      d.status === 404 && d.json?.error === 'Item not found',
      `got ${d.status} ${JSON.stringify(d.json)}`
    );
  } finally {
    // Put back what this suite changed, even when a check above failed or the guard is gone.
    await prisma.auditEntry.deleteMany({
      where: { targetId: { in: [dishA.id, dishB.id] }, id: { notIn: [...entriesAtStart] } },
    });
    await prisma.item.update({
      where: { id: dishA.id },
      data: { name: dishA.name, source: dishA.source },
    });
    await prisma.item.update({
      where: { id: dishB.id },
      data: { name: dishB.name, source: dishB.source },
    });
    await prisma.person.updateMany({
      where: { id: coordPersonId },
      data: { userId: coordPersonAtStart?.userId ?? null },
    });
    if (coordUserId) await prisma.user.deleteMany({ where: { id: coordUserId } });
    await prisma.user.deleteMany({ where: { email: GTC400_COORD_EMAIL } });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 17 — GTC-401: the four person routes stay inside the event in their address
//
// POST people/[personId]/nudge, GET people/[personId]/invite-detail, POST
// people/[personId]/manual-override and DELETE people/[personId] (all under
// /api/events/[id]/) check the caller's role on the event in the address. Before GTC-401
// none of them checked that the person had a place in that event, so a host of one event
// could message, read, mark or "remove" a person of another event by putting her own
// event's id in the address. Each now answers 404 "Person not found" (reset-claim's answer)
// right after the sign-in check, before anything is read, written or sent.
//
// Driven over HTTP with the fixtures' own host session cookie, as suite 16 is. The checks:
//   (a) A's host names a person with no place in event A: the guard's answer, and nothing
//       changes (the person's row, their place on event B, the invite log, the ledger, the
//       OutboundMessage count).
//   (b) the same host names a person who IS in her event: the answer the route gave before.
//
// ⚠ NOTHING HERE CAN SEND, WITH THE GUARD OR WITHOUT IT. The nudge's outsider is made by this
// suite with NO phone and NO email, so even with the guard taken out (the break proof) the
// route stops at "No contact method available" before any sender. The nudge's (b) uses a
// sample event (the send wall answers 409 before anything is read) and a child (the child
// rule answers 403 before any sender). The other three routes never send.
//
// Every row this suite makes is named with GTC401_TAG and removed at the end, with the log
// and ledger rows its calls wrote, even when a check fails or a guard is gone; a leftover
// from a crashed run is removed by name at the start.
// ─────────────────────────────────────────────────────────────────────────────

const GTC401_TAG = 'GTC-401 suite 17';
const GTC401_NOT_FOUND = 'Person not found';

async function gtc401RemoveOwnRows() {
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC401_TAG } },
    select: { id: true },
  });
  const ids = people.map((p) => p.id);
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC401_TAG } } });
  if (ids.length > 0) {
    await prisma.inviteEvent.deleteMany({ where: { personId: { in: ids } } });
    await prisma.person.deleteMany({ where: { id: { in: ids } } });
  }
}

async function testSuite17_PersonRoutesStayInTheirEvent(fixtures: Fixtures) {
  logSection(
    'Test Suite 17: GTC-401 — the four person routes stay inside the event in their address'
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const evA = fixtures.eventDraft;
  const evB = fixtures.eventPast;
  const HOST_COOKIE = fixtures.user.sessionCookie;
  const { DEMO_SEND_WORDS } = await import('../src/lib/demo/send-wall');

  let probeOk = false;
  try {
    const probe = await fetch(`${BASE}/api/events/${evA.id}/people`);
    probeOk = probe.status === 401;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) => {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        Cookie: HOST_COOKIE,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, json };
  };
  const personUrl = (eventId: string, personId: string, rest = '') =>
    `/api/events/${eventId}/people/${personId}${rest}`;
  /** The person's own row, their places in every event and their links: all of it, as JSON. */
  const personState = async (personId: string) =>
    JSON.stringify([
      await prisma.person.findUnique({ where: { id: personId } }),
      await prisma.personEvent.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
      await prisma.accessToken.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
      await prisma.assignment.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
    ]);
  /** Every row a log, the ledger or a send would add, counted across the whole database. */
  const writeCounts = async () =>
    JSON.stringify({
      inviteEvents: await prisma.inviteEvent.count(),
      auditEntries: await prisma.auditEntry.count(),
      outboundMessages: await prisma.outboundMessage.count(),
    });
  const eventRow = async (id: string) =>
    JSON.stringify(await prisma.event.findUnique({ where: { id } }));
  const outboundCount = () => prisma.outboundMessage.count();

  await gtc401RemoveOwnRows();
  /** Log and ledger rows on events A and B, or about the outsider, before this suite. */
  const ownScope = {
    OR: [{ eventId: { in: [evA.id, evB.id] } }, { personId: fixtures.nudgeCandidate.personId }],
  };
  const inviteAtStart = (
    await prisma.inviteEvent.findMany({ where: ownScope, select: { id: true } })
  ).map((r) => r.id);
  const auditAtStart = (
    await prisma.auditEntry.findMany({
      where: {
        OR: [{ eventId: { in: [evA.id, evB.id] } }, { targetId: fixtures.nudgeCandidate.personId }],
      },
      select: { id: true },
    })
  ).map((r) => r.id);

  try {
    // ── The people ───────────────────────────────────────────────────────────
    const placeOn = async (personId: string, eventId: string, over: Record<string, unknown> = {}) =>
      prisma.personEvent.create({ data: { personId, eventId, role: 'PARTICIPANT', ...over } });
    const makePerson = (suffix: string, contact: { email?: string } = {}) =>
      prisma.person.create({
        data: { name: `${GTC401_TAG} ${suffix}`, email: contact.email ?? null, phoneNumber: null },
      });
    const quietOutsider = await makePerson('outsider with no phone or email');
    await placeOn(quietOutsider.id, evB.id);
    const memberA = await makePerson('member of A', { email: 'gtc401-member-a@example.com' });
    await placeOn(memberA.id, evA.id);
    const leaverA = await makePerson('member of A to remove');
    await placeOn(leaverA.id, evA.id);
    const childA = await makePerson('child of A');
    await placeOn(childA.id, evA.id, { householdRole: 'CHILD' });
    const sample = await prisma.event.create({
      data: {
        name: `${GTC401_TAG} sample`,
        startDate: new Date(Date.now() + 30 * 86_400_000),
        endDate: new Date(Date.now() + 31 * 86_400_000),
        status: 'DRAFT',
        hostId: fixtures.host.id,
        isDemo: true,
      },
    });
    await prisma.eventRole.create({
      data: { userId: fixtures.user.id, eventId: sample.id, role: 'HOST' },
    });
    const sampleGuest = await makePerson('guest of the sample');
    await placeOn(sampleGuest.id, sample.id);
    /** The fixtures' Nudge Candidate: on event B only, with a phone and an email. */
    const outsider = fixtures.nudgeCandidate.personId;

    const placesOf = async (personId: string) =>
      (await prisma.personEvent.findMany({ where: { personId }, select: { eventId: true } })).map(
        (m) => m.eventId
      );
    const outsiderPerson = await prisma.person.findUnique({ where: { id: outsider } });
    const quietPlaces = await placesOf(quietOutsider.id);
    const outsiderPlaces = await placesOf(outsider);
    logTest(
      'fixture: both outsiders have a place on event B and none on event A; the Nudge Candidate has a phone and an email, the quiet outsider neither (so no sender could be chosen for him)',
      quietPlaces.length === 1 &&
        quietPlaces[0] === evB.id &&
        outsiderPlaces.length === 1 &&
        outsiderPlaces[0] === evB.id &&
        Boolean(outsiderPerson?.phoneNumber) &&
        Boolean(outsiderPerson?.email) &&
        quietOutsider.phoneNumber === null &&
        quietOutsider.email === null,
      `quiet ${JSON.stringify(quietPlaces)}; candidate ${JSON.stringify(outsiderPlaces)}`
    );
    const aMembers = await prisma.personEvent.findMany({
      where: { eventId: evA.id, personId: { in: [memberA.id, leaverA.id, childA.id] } },
      select: { personId: true, householdRole: true },
    });
    logTest(
      'fixture: the three members of A have their place on event A (the child as CHILD), and the sample is a sample event the host holds',
      aMembers.length === 3 &&
        aMembers.find((m) => m.personId === childA.id)?.householdRole === 'CHILD' &&
        (await prisma.event.findUnique({ where: { id: sample.id } }))?.isDemo === true &&
        (await prisma.personEvent.count({
          where: { eventId: sample.id, personId: sampleGuest.id },
        })) === 1,
      JSON.stringify(aMembers)
    );

    // ── NUDGE ────────────────────────────────────────────────────────────────
    {
      const before = await personState(quietOutsider.id);
      const counts = await writeCounts();
      const outbound = await outboundCount();
      const r = await call('POST', personUrl(evA.id, quietOutsider.id, '/nudge'), {
        template: 'warm',
        message: `${GTC401_TAG} must never leave`,
      });
      logTest(
        `(a) POST /api/events/:A/people/:outsider/nudge by A's host — refused 404 "${GTC401_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC401_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        "  ...and the outsider's row, places, links and holdings are unchanged",
        (await personState(quietOutsider.id)) === before,
        'the person changed'
      );
      logTest(
        '  ...and no OutboundMessage row was written (the count is the same), so nothing was queued or sent',
        (await outboundCount()) === outbound,
        `OutboundMessage ${outbound} -> ${await outboundCount()}`
      );
      logTest(
        '  ...and no invite-log or ledger row was written anywhere',
        (await writeCounts()) === counts,
        `${counts} -> ${await writeCounts()}`
      );
    }
    {
      const outbound = await outboundCount();
      const r = await call('POST', personUrl(sample.id, sampleGuest.id, '/nudge'), {
        template: 'warm',
        message: `${GTC401_TAG} sample`,
      });
      logTest(
        '(b) POST /api/events/:sample/people/:itsGuest/nudge by its host — still 409 DEMO_EVENT in the send wall’s words (the guard lets a member through)',
        r.status === 409 && r.json?.code === 'DEMO_EVENT' && r.json?.error === DEMO_SEND_WORDS,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  ...and no OutboundMessage row was written',
        (await outboundCount()) === outbound,
        `OutboundMessage ${outbound} -> ${await outboundCount()}`
      );
    }
    {
      const outbound = await outboundCount();
      const r = await call('POST', personUrl(evA.id, childA.id, '/nudge'), {
        template: 'warm',
        message: `${GTC401_TAG} child`,
      });
      logTest(
        "(b) POST /api/events/:A/people/:childOfA/nudge by A's host — still 403, the child rule (the guard lets a member through to it)",
        r.status === 403 &&
          r.json?.error === 'This person is recorded as a child and cannot be messaged directly.',
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  ...and no OutboundMessage row was written',
        (await outboundCount()) === outbound,
        `OutboundMessage ${outbound} -> ${await outboundCount()}`
      );
    }

    // ── INVITE-DETAIL ────────────────────────────────────────────────────────
    {
      const before = await personState(outsider);
      const counts = await writeCounts();
      const r = await call('GET', personUrl(evA.id, outsider, '/invite-detail'));
      logTest(
        `(a) GET /api/events/:A/people/:outsider/invite-detail by A's host — refused 404 "${GTC401_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC401_NOT_FOUND,
        `got ${r.status}`
      );
      logTest(
        "  ...and the answer carries none of the outsider's name, email or phone",
        !JSON.stringify(r.json ?? {}).includes(outsiderPerson?.name ?? '\u0000') &&
          !JSON.stringify(r.json ?? {}).includes(outsiderPerson?.email ?? '\u0000') &&
          !JSON.stringify(r.json ?? {}).includes(outsiderPerson?.phoneNumber ?? '\u0000'),
        'the answer names the outsider'
      );
      logTest(
        "  ...and the outsider's row, places, links and holdings are unchanged, and no log or ledger row was written",
        (await personState(outsider)) === before && (await writeCounts()) === counts,
        'something changed'
      );
    }
    {
      const r = await call('GET', personUrl(evA.id, memberA.id, '/invite-detail'));
      logTest(
        "(b) GET /api/events/:A/people/:memberOfA/invite-detail by A's host — still 200 with her details and A's name",
        r.status === 200 &&
          r.json?.id === memberA.id &&
          r.json?.name === memberA.name &&
          r.json?.email === memberA.email &&
          r.json?.eventName === evA.name,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
    }

    // ── MANUAL-OVERRIDE ──────────────────────────────────────────────────────
    {
      const before = await personState(outsider);
      const counts = await writeCounts();
      const r = await call('POST', personUrl(evA.id, outsider, '/manual-override'), {
        response: 'ACCEPTED',
        reason: `${GTC401_TAG} cross-event mark`,
      });
      logTest(
        `(a) POST /api/events/:A/people/:outsider/manual-override by A's host — refused 404 "${GTC401_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC401_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        "  ...and the outsider's row, places, links and holdings are unchanged",
        (await personState(outsider)) === before,
        'the person changed'
      );
      logTest(
        '  ...and no invite-log ("marked by hand") or ledger row was written anywhere',
        (await writeCounts()) === counts,
        `${counts} -> ${await writeCounts()}`
      );
    }
    {
      const marksBefore = await prisma.inviteEvent.count({
        where: { eventId: evA.id, personId: memberA.id, type: 'MANUAL_OVERRIDE_MARKED' },
      });
      const r = await call('POST', personUrl(evA.id, memberA.id, '/manual-override'), {
        response: 'ACCEPTED',
      });
      logTest(
        "(b) POST /api/events/:A/people/:memberOfA/manual-override by A's host — still 200, nothing to move, in the same words",
        r.status === 200 &&
          r.json?.success === true &&
          r.json?.assignmentsUpdated === 0 &&
          r.json?.message === `${memberA.name} marked as confirmed`,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  CONTROL: that mark wrote its invite-log row, so the log read in (a) can see one',
        (await prisma.inviteEvent.count({
          where: { eventId: evA.id, personId: memberA.id, type: 'MANUAL_OVERRIDE_MARKED' },
        })) ===
          marksBefore + 1,
        'the member mark wrote no invite-log row'
      );
    }

    // ── DELETE ───────────────────────────────────────────────────────────────
    {
      const before = await personState(outsider);
      const counts = await writeCounts();
      const aBefore = await eventRow(evA.id);
      const r = await call('DELETE', personUrl(evA.id, outsider), {
        reason: `${GTC401_TAG} cross-event removal`,
      });
      logTest(
        `(a) DELETE /api/events/:A/people/:outsider by A's host — refused 404 "${GTC401_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC401_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        "  ...and the outsider's row, place on event B, links and holdings are unchanged",
        (await personState(outsider)) === before,
        'the person changed'
      );
      logTest(
        '  ...and no "removed" ledger row or log row was written anywhere, and event A is untouched',
        (await writeCounts()) === counts && (await eventRow(evA.id)) === aBefore,
        `${counts} -> ${await writeCounts()}`
      );
    }
    {
      const removalsBefore = await prisma.auditEntry.count({
        where: { eventId: evA.id, targetId: leaverA.id, actionType: 'REMOVE_PERSON' },
      });
      const r = await call('DELETE', personUrl(evA.id, leaverA.id));
      logTest(
        "(b) DELETE /api/events/:A/people/:memberOfA by A's host — still 200, and her place on A is gone",
        r.status === 200 &&
          r.json?.success === true &&
          (await prisma.personEvent.count({
            where: { eventId: evA.id, personId: leaverA.id },
          })) === 0,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  CONTROL: that removal wrote its ledger row, so the ledger read in (a) can see one',
        (await prisma.auditEntry.count({
          where: { eventId: evA.id, targetId: leaverA.id, actionType: 'REMOVE_PERSON' },
        })) ===
          removalsBefore + 1,
        'the member removal wrote no ledger row'
      );
    }
  } finally {
    // Put back what this suite changed, even when a check above failed or a guard is gone: the
    // log and ledger rows its calls wrote on events A and B or about the outsider (the rows on
    // its own sample event and its own people go with them below), then its own rows.
    await prisma.inviteEvent.deleteMany({ where: { ...ownScope, id: { notIn: inviteAtStart } } });
    await prisma.auditEntry.deleteMany({
      where: {
        OR: [{ eventId: { in: [evA.id, evB.id] } }, { targetId: fixtures.nudgeCandidate.personId }],
        id: { notIn: auditAtStart },
      },
    });
    await gtc401RemoveOwnRows();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 18 — GTC-402: the host-link and coordinator-link routes stay inside their event
//
// POST /api/h/[token]/people/[personId]/manual-override (a HOST link) and POST
// /api/c/[token]/ack/[assignmentId] (a COORDINATOR link) take a second id in their address;
// the link decides the event. Before GTC-402 neither checked that the second thing was on that
// event: the host link wrote a "marked by hand" line in its own event's invite log for a person
// of another event, and the coordinator link recorded the coordinator's answer to their own item
// on another event, writing the history line into the link's event. Each now answers, right
// after the link is resolved, the 404 a missing thing gets ("Person not found", "Assignment not
// found").
//
// Driven over HTTP against the dev server with link tokens (a link is the sign-in for these
// routes; suites 16 and 17 drive the same server with the host's session cookie). The checks:
//   (a) a link for event A naming a thing on event B: the guard's answer, and nothing changes
//       (the row, the invite log, the ledger, the OutboundMessage count).
//   (b) the same link naming a thing on event A: the answer it gave before.
//
// ⚠ NEITHER ROUTE CAN SEND, WITH THE GUARD OR WITHOUT IT: manual-override writes an invite-log
// line (and a ledger line when a response moves); the coordinator's ack writes the answer and a
// history line. Neither reaches a sender. The OutboundMessage count is asserted the same anyway.
//
// Event A is made by this suite, with its own host link, two teams, a coordinator link and a
// member. The fixtures' DRAFT event is no use here: suite 7 restores a saved plan on it, which
// remakes its teams (new ids) and leaves its coordinator links with no team. Event B is the
// fixtures' PAST event, which nothing before this suite remakes.
//
// Every row this suite makes is named with GTC402_TAG (its event, teams, items and people) and
// removed at the end with everything that hangs off them (the coordinator's place on event B
// included), and so are the log and ledger rows its calls wrote on event B, even when a check
// fails or a guard is gone; a leftover from a crashed run is removed by name at the start.
// ─────────────────────────────────────────────────────────────────────────────

const GTC402_TAG = 'GTC-402 suite 18';
const GTC402_PERSON_NOT_FOUND = 'Person not found';
const GTC402_ASSIGNMENT_NOT_FOUND = 'Assignment not found';

async function gtc402RemoveOwnRows() {
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC402_TAG } },
    select: { id: true },
  });
  const ids = people.map((p) => p.id);
  // Its items (their assignments go with them), then its event A (its teams, places, links, log
  // and ledger rows go with it), then its people (their place on event B goes with them).
  await prisma.item.deleteMany({ where: { name: { startsWith: GTC402_TAG } } });
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC402_TAG } } });
  if (ids.length > 0) {
    await prisma.inviteEvent.deleteMany({ where: { personId: { in: ids } } });
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.person.deleteMany({ where: { id: { in: ids } } });
  }
}

async function testSuite18_LinkRoutesStayInTheirEvent(fixtures: Fixtures) {
  logSection(
    'Test Suite 18: GTC-402 — the host-link and coordinator-link routes stay inside their event'
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const evB = fixtures.eventPast;
  const outsider = evB.teamA.participant.personId;

  const post = async (url: string, body: unknown) => {
    const res = await fetch(`${BASE}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, json };
  };

  let probeOk = false;
  try {
    const probe = await post('/api/c/gtc402-not-a-real-link/ack/x', { response: 'ACCEPTED' });
    probeOk = probe.status === 403;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — an unknown link answers 403, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  /** The person's own row, their places in every event and their links: all of it, as JSON. */
  const personState = async (personId: string) =>
    JSON.stringify([
      await prisma.person.findUnique({ where: { id: personId } }),
      await prisma.personEvent.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
      await prisma.accessToken.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
      await prisma.assignment.findMany({ where: { personId }, orderBy: { id: 'asc' } }),
    ]);
  /** Every row a log, the ledger or a send would add, counted across the whole database. */
  const writeCounts = async () =>
    JSON.stringify({
      inviteEvents: await prisma.inviteEvent.count(),
      auditEntries: await prisma.auditEntry.count(),
      outboundMessages: await prisma.outboundMessage.count(),
    });
  const outboundCount = () => prisma.outboundMessage.count();
  const placesOf = async (personId: string) =>
    (
      await prisma.personEvent.findMany({
        where: { personId },
        select: { eventId: true, teamId: true },
      })
    ).map((m) => m.eventId);

  await gtc402RemoveOwnRows();
  /** Log and ledger rows on event B before this suite (event A's go with it). */
  const ownScope = { eventId: evB.id };
  const inviteAtStart = (
    await prisma.inviteEvent.findMany({ where: ownScope, select: { id: true } })
  ).map((r) => r.id);
  const auditAtStart = (
    await prisma.auditEntry.findMany({ where: ownScope, select: { id: true } })
  ).map((r) => r.id);

  try {
    // ── The fixture ──────────────────────────────────────────────────────────
    // Event A, its host link, its two teams, its coordinator (Team A's, with a link) and a member.
    // The coordinator is also on event B (the same person on two events), and holds one item on B
    // and two on A (one on their own team, one on A's other team).
    const expiresAt = new Date(Date.now() + 86_400_000);
    const evA = await prisma.event.create({
      data: {
        name: `${GTC402_TAG} event A`,
        startDate: new Date(Date.now() + 30 * 86_400_000),
        endDate: new Date(Date.now() + 31 * 86_400_000),
        status: 'DRAFT',
        hostId: fixtures.host.id,
      },
    });
    const hostLinkA = randomBytes(32).toString('hex');
    await prisma.accessToken.create({
      data: {
        token: hostLinkA,
        scope: 'HOST',
        personId: fixtures.host.id,
        eventId: evA.id,
        expiresAt,
      },
    });
    const makePerson = async (suffix: string) =>
      (await prisma.person.create({ data: { name: `${GTC402_TAG} ${suffix}` } })).id;
    const coordinator = await makePerson("coordinator of A's Team A");
    const memberA = await makePerson('member of A');
    const teamA = await prisma.team.create({
      data: { name: `${GTC402_TAG} Team A`, eventId: evA.id, coordinatorId: coordinator },
    });
    const teamB = await prisma.team.create({
      data: { name: `${GTC402_TAG} Team B`, eventId: evA.id },
    });
    await prisma.personEvent.create({
      data: { personId: coordinator, eventId: evA.id, teamId: teamA.id, role: 'COORDINATOR' },
    });
    await prisma.personEvent.create({
      data: { personId: memberA, eventId: evA.id, teamId: teamA.id, role: 'PARTICIPANT' },
    });
    await prisma.personEvent.create({
      data: { personId: coordinator, eventId: evB.id, role: 'PARTICIPANT' },
    });
    const coordLinkA = randomBytes(32).toString('hex');
    await prisma.accessToken.create({
      data: {
        token: coordLinkA,
        scope: 'COORDINATOR',
        personId: coordinator,
        eventId: evA.id,
        teamId: teamA.id,
        expiresAt,
      },
    });
    const held = async (
      teamId: string,
      personId: string,
      label: string,
      response: 'PENDING' | 'ACCEPTED'
    ) => {
      const item = await prisma.item.create({
        data: { name: `${GTC402_TAG} ${label}`, teamId, status: 'ASSIGNED' },
      });
      const assignment = await prisma.assignment.create({
        data: { itemId: item.id, personId, response },
      });
      return { item, assignment };
    };
    await held(teamA.id, memberA, "member's item on event A", 'ACCEPTED');
    const onB = await held(
      evB.teamA.id,
      coordinator,
      "coordinator's own item on event B",
      'PENDING'
    );
    const onA = await held(
      teamA.id,
      coordinator,
      "coordinator's own item on A's Team A",
      'PENDING'
    );
    const onAOther = await held(
      teamB.id,
      coordinator,
      "coordinator's own item on A's Team B",
      'PENDING'
    );

    const hostLink = await prisma.accessToken.findUnique({ where: { token: hostLinkA } });
    const coordLink = await prisma.accessToken.findUnique({ where: { token: coordLinkA } });
    logTest(
      "fixture: the host link opens event A (HOST) and the coordinator link opens event A's Team A (COORDINATOR)",
      hostLink?.scope === 'HOST' &&
        hostLink.eventId === evA.id &&
        coordLink?.scope === 'COORDINATOR' &&
        coordLink.eventId === evA.id &&
        coordLink.teamId === teamA.id &&
        coordLink.personId === coordinator,
      JSON.stringify({ host: hostLink?.scope, coord: coordLink?.scope })
    );
    const outsiderPlaces = await placesOf(outsider);
    const outsiderOnB = await prisma.assignment.count({
      where: { personId: outsider, item: { team: { eventId: evB.id } } },
    });
    const memberPlaces = await placesOf(memberA);
    const memberOnA = await prisma.assignment.findMany({
      where: { personId: memberA, item: { team: { eventId: evA.id } } },
      select: { response: true },
    });
    logTest(
      "fixture: the outsider (event B's Team A participant) has a place on B and none on A, and holds an item on B; A's member has a place on A only and holds one item there, already ACCEPTED",
      outsiderPlaces.length === 1 &&
        outsiderPlaces[0] === evB.id &&
        outsiderOnB >= 1 &&
        memberPlaces.length === 1 &&
        memberPlaces[0] === evA.id &&
        memberOnA.length === 1 &&
        memberOnA[0].response === 'ACCEPTED',
      `outsider ${JSON.stringify(outsiderPlaces)} holds ${outsiderOnB}; member ${JSON.stringify(memberPlaces)} ${JSON.stringify(memberOnA)}`
    );
    const coordPlaces = (await placesOf(coordinator)).sort();
    const coordHolds = await prisma.assignment.findMany({
      where: { id: { in: [onB.assignment.id, onA.assignment.id, onAOther.assignment.id] } },
      select: { id: true, response: true, item: { select: { team: true } } },
    });
    const holdOf = (id: string) => coordHolds.find((h) => h.id === id);
    logTest(
      "fixture: the coordinator has a place on A and on B, and holds three PENDING items: one on B, one on A's Team A, one on A's Team B",
      coordPlaces.length === 2 &&
        coordPlaces.includes(evA.id) &&
        coordPlaces.includes(evB.id) &&
        coordHolds.length === 3 &&
        coordHolds.every((h) => h.response === 'PENDING') &&
        holdOf(onB.assignment.id)?.item.team.eventId === evB.id &&
        holdOf(onA.assignment.id)?.item.team.id === teamA.id &&
        holdOf(onAOther.assignment.id)?.item.team.id === teamB.id,
      JSON.stringify({ coordPlaces, coordHolds })
    );

    // ── HOST LINK: manual-override ───────────────────────────────────────────
    {
      const before = await personState(outsider);
      const counts = await writeCounts();
      const r = await post(`/api/h/${hostLinkA}/people/${outsider}/manual-override`, {
        response: 'DECLINED',
        reason: `${GTC402_TAG} must never be written`,
      });
      logTest(
        `(a) POST /api/h/:hostLinkOfA/people/:outsider/manual-override — refused 404 "${GTC402_PERSON_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC402_PERSON_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        "  ...and the outsider's row, places, links and holdings are unchanged",
        (await personState(outsider)) === before,
        'the person changed'
      );
      logTest(
        '  ...and no invite-log or ledger row was written, and the OutboundMessage count is the same (nothing sent)',
        (await writeCounts()) === counts,
        `before ${counts}, after ${await writeCounts()}`
      );
    }
    {
      const outbound = await outboundCount();
      const marks = () =>
        prisma.inviteEvent.count({
          where: { eventId: evA.id, personId: memberA, type: 'MANUAL_OVERRIDE_MARKED' },
        });
      const marksBefore = await marks();
      const r = await post(`/api/h/${hostLinkA}/people/${memberA}/manual-override`, {
        response: 'ACCEPTED',
        reason: `${GTC402_TAG} member of A`,
      });
      logTest(
        '(b) POST /api/h/:hostLinkOfA/people/:memberOfA/manual-override — still 200, nothing to move (they have already accepted), in the same words',
        r.status === 200 && r.json?.success === true && r.json?.assignmentsUpdated === 0,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  ...CONTROL: and it wrote its one "marked by hand" line in A\'s invite log, and the OutboundMessage count is the same',
        (await marks()) === marksBefore + 1 && (await outboundCount()) === outbound,
        `marks ${marksBefore} -> ${await marks()}`
      );
    }

    // ── COORDINATOR LINK: ack ────────────────────────────────────────────────
    {
      const rowBefore = JSON.stringify(
        await prisma.assignment.findUnique({
          where: { id: onB.assignment.id },
          include: { item: true },
        })
      );
      const counts = await writeCounts();
      const r = await post(`/api/c/${coordLinkA}/ack/${onB.assignment.id}`, {
        response: 'DECLINED',
      });
      logTest(
        `(a) POST /api/c/:coordLinkOfA/ack/:theirOwnAssignmentOnB — refused 404 "${GTC402_ASSIGNMENT_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC402_ASSIGNMENT_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      logTest(
        '  ...and the assignment on B and its item are unchanged (still PENDING)',
        JSON.stringify(
          await prisma.assignment.findUnique({
            where: { id: onB.assignment.id },
            include: { item: true },
          })
        ) === rowBefore,
        'the assignment or its item changed'
      );
      logTest(
        '  ...and no history, ledger or invite-log row was written, and the OutboundMessage count is the same (nothing sent)',
        (await writeCounts()) === counts,
        `before ${counts}, after ${await writeCounts()}`
      );
    }
    for (const [own, label] of [
      [onA, "their own assignment on A's Team A"],
      [
        onAOther,
        "their own assignment on A's Team B (a coordinator answers their own items on any team)",
      ],
    ] as const) {
      const outbound = await outboundCount();
      const lines = () =>
        prisma.auditEntry.count({
          where: { eventId: evA.id, targetId: own.assignment.id, actionType: 'ACCEPT_ASSIGNMENT' },
        });
      const linesBefore = await lines();
      const r = await post(`/api/c/${coordLinkA}/ack/${own.assignment.id}`, {
        response: 'ACCEPTED',
      });
      const after = await prisma.assignment.findUnique({ where: { id: own.assignment.id } });
      logTest(
        `(b) POST /api/c/:coordLinkOfA/ack/:${label} — still 200, and the answer is recorded`,
        r.status === 200 && r.json?.success === true && after?.response === 'ACCEPTED',
        `got ${r.status} ${JSON.stringify(r.json)}, row ${after?.response}`
      );
      logTest(
        `  ...CONTROL: one history line on A for it, and the OutboundMessage count is the same`,
        (await lines()) === linesBefore + 1 && (await outboundCount()) === outbound,
        `lines ${linesBefore} -> ${await lines()}`
      );
    }
  } finally {
    // Put back what this suite changed, even when a check above failed or a guard is gone: the
    // log and ledger rows its calls wrote on event B, then its own rows (event A, its teams,
    // items, places and links, the log and ledger rows on it, its people and their place on B).
    await prisma.inviteEvent.deleteMany({ where: { ...ownScope, id: { notIn: inviteAtStart } } });
    await prisma.auditEntry.deleteMany({ where: { ...ownScope, id: { notIn: auditAtStart } } });
    await gtc402RemoveOwnRows();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 19 — GTC-403: the guest's answer and a dish's day stay inside their event
//
// PART A. POST /api/p/[token]/ack/[assignmentId] (a PARTICIPANT link, the guest's Yes / No /
// Maybe) checked that the assignment was the guest's own or a carried household member's, but
// not that it was on the event the link opens. A guest on two events could answer her own item
// on event B through event A's link, with the history line written into A. It now answers,
// right after the link is resolved, the 404 a missing assignment gets ("Assignment not found").
//
// PART B. Three routes write a dish's day from the request body: the host's PATCH
// /api/events/[id]/items/[itemId], and the coordinator link's POST /api/c/[token]/items and
// PATCH /api/c/[token]/items/[itemId]. None checked the day was on the event, so a day of
// another event could be stored. Each now answers 400 "That day is not on this event" before
// anything is built or written. Clearing the day (null) is not checked, nor (on the two edits)
// is the dish's own current day, so an old dish whose day is already off the event can still be
// edited.
//
// [[GTC-477]] (23 Nov 2026, the founder's word: "Extend GTC-403's checks to the create route; weaken
// none"): a fourth route. The host's POST /api/events/[id]/teams/[teamId]/items read no day at all,
// so a day picked in the host's Add item box was thrown away. It now reads one, with the same check
// and the same 400. Its three checks follow the coordinator's create below, and no check above them
// is changed.
//
// The checks:
//   Part A (a) a guest link for event A naming the guest's own assignment on event B: the 404,
//              and nothing changes (the assignment, the history, the OutboundMessage count).
//          (b) the same link naming her own assignment on A: the answer it gave before.
//          (c) the same link naming a household member's (a child's) assignment on A, through
//              the carried path: the answer it gave before.
//   Part B, each route (a) a day of event B: the 400, the dish unchanged (on the create, no
//              dish made) and no ledger row; (b) a day of event A: accepted and lands; (c) the
//              day cleared (null): still works; (d) the two edits only, the dish's own current
//              day, which is a day of event B: still works (a create has no current day).
//
// Driven over HTTP against the dev server: the guest's and the coordinator's links are their
// sign-in, and the host's edit reads the fixtures' host session cookie (an EventRole HOST on
// this suite's own event A, which goes with the event).
//
// ⚠ NONE OF THESE ROUTES CAN SEND, WITH THE GUARDS OR WITHOUT THEM: the guest's answer writes
// the answer, a history line and an invite-log line; the dish routes write the dish and ledger
// lines. Nothing reaches a sender. The OutboundMessage count is asserted the same anyway.
//
// Events A and B are this suite's own (the fixtures' DRAFT event has its teams remade by suite
// 7, see suite 18). Every row it makes is named with GTC403_TAG (its events, teams, items and
// people) and removed at the end with everything that hangs off them, even when a check fails
// or a guard is gone; a leftover from a crashed run is removed by name at the start. Every write
// these routes make, guarded or not, is filed on event A, so it goes with event A.
// ─────────────────────────────────────────────────────────────────────────────

const GTC403_TAG = 'GTC-403 suite 19';
const GTC403_ASSIGNMENT_NOT_FOUND = 'Assignment not found';
const GTC403_DAY_NOT_ON_EVENT = 'That day is not on this event';

async function gtc403RemoveOwnRows() {
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC403_TAG } },
    select: { id: true },
  });
  const ids = people.map((p) => p.id);
  // Its items (their assignments go with them), then its events (their teams, days, households,
  // places, links, roles, log and ledger rows go with them), then its people.
  await prisma.item.deleteMany({ where: { name: { startsWith: GTC403_TAG } } });
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC403_TAG } } });
  if (ids.length > 0) {
    await prisma.inviteEvent.deleteMany({ where: { personId: { in: ids } } });
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.person.deleteMany({ where: { id: { in: ids } } });
  }
}

async function testSuite19_AnswerAndDayStayInTheirEvent(fixtures: Fixtures) {
  logSection(
    "Test Suite 19: GTC-403 — the guest's answer and a dish's day stay inside their event"
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';

  const send = async (method: 'POST' | 'PATCH', url: string, body: unknown, cookie?: string) => {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, json };
  };

  let probeOk = false;
  try {
    const probe = await send('POST', '/api/p/gtc403-not-a-real-link/ack/x', {
      response: 'ACCEPTED',
    });
    probeOk = probe.status === 403;
  } catch {
    probeOk = false;
  }
  logTest(
    `dev server healthy on ${BASE} — an unknown guest link answers 403, not 500 or ECONNREFUSED`,
    probeOk,
    'Start it with `npm run dev`. These assertions cannot run without it.'
  );
  if (!probeOk) return;

  /** Every row a log, the ledger or a send would add, counted across the whole database. */
  const writeCounts = async () =>
    JSON.stringify({
      inviteEvents: await prisma.inviteEvent.count(),
      auditEntries: await prisma.auditEntry.count(),
      outboundMessages: await prisma.outboundMessage.count(),
    });
  const outboundCount = () => prisma.outboundMessage.count();
  const assignmentState = async (id: string) =>
    JSON.stringify(await prisma.assignment.findUnique({ where: { id }, include: { item: true } }));
  /** The guest's "answered" invite-log lines on an event about one item. The route writes them
   * after it answers, so a check waits for them. */
  const answeredLines = (eventId: string, personId: string, itemId: string) =>
    prisma.inviteEvent.count({
      where: {
        eventId,
        personId,
        type: 'RESPONSE_SUBMITTED',
        metadata: { path: ['itemId'], equals: itemId },
      },
    });
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50; i++) {
      if (await check()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return check();
  };

  await gtc403RemoveOwnRows();

  try {
    // ── The fixture ──────────────────────────────────────────────────────────
    const stamp = randomBytes(4).toString('hex');
    const expiresAt = new Date(Date.now() + 86_400_000);
    const makeEvent = (label: string) =>
      prisma.event.create({
        data: {
          name: `${GTC403_TAG} event ${label}`,
          startDate: new Date(Date.now() + 30 * 86_400_000),
          endDate: new Date(Date.now() + 31 * 86_400_000),
          status: 'DRAFT',
          hostId: fixtures.host.id,
        },
      });
    const evA = await makeEvent('A');
    const evB = await makeEvent('B');

    const guest = (
      await prisma.person.create({
        data: {
          name: `${GTC403_TAG} guest of A and B`,
          email: `gtc403-suite19-guest+${stamp}@example.test`,
        },
      })
    ).id;
    const child = (
      await prisma.person.create({ data: { name: `${GTC403_TAG} child in the guest's household` } })
    ).id;
    const teamA = await prisma.team.create({
      data: { name: `${GTC403_TAG} Team A`, eventId: evA.id },
    });
    const teamB = await prisma.team.create({
      data: { name: `${GTC403_TAG} Team B`, eventId: evB.id },
    });
    // The guest's household on A: she is its contact, and her child is in it.
    const household = await prisma.household.create({ data: { eventId: evA.id } });
    const guestOnA = await prisma.personEvent.create({
      data: {
        personId: guest,
        eventId: evA.id,
        teamId: teamA.id,
        role: 'PARTICIPANT',
        householdId: household.id,
        householdRole: 'PRIMARY_CONTACT',
      },
    });
    await prisma.personEvent.create({
      data: {
        personId: child,
        eventId: evA.id,
        teamId: teamA.id,
        role: 'PARTICIPANT',
        householdId: household.id,
        householdRole: 'CHILD',
      },
    });
    await prisma.household.update({
      where: { id: household.id },
      data: { contactPersonEventId: guestOnA.id },
    });
    await prisma.personEvent.create({
      data: { personId: guest, eventId: evB.id, teamId: teamB.id, role: 'PARTICIPANT' },
    });
    const guestLinkA = randomBytes(32).toString('hex');
    await prisma.accessToken.create({
      data: {
        token: guestLinkA,
        scope: 'PARTICIPANT',
        personId: guest,
        eventId: evA.id,
        expiresAt,
      },
    });
    const held = async (teamId: string, personId: string, label: string) => {
      const item = await prisma.item.create({
        data: { name: `${GTC403_TAG} ${label}`, teamId, status: 'ASSIGNED' },
      });
      const assignment = await prisma.assignment.create({
        data: { itemId: item.id, personId, response: 'PENDING' },
      });
      return { item, assignment };
    };
    const guestOnB = await held(teamB.id, guest, "guest's own item on event B");
    const guestOwnOnA = await held(teamA.id, guest, "guest's own item on event A");
    const childOnA = await held(teamA.id, child, "child's item on event A");

    const { resolveCarriedSubjects } = await import('../src/lib/eligibility/carried-answer');
    const carried = await resolveCarriedSubjects(prisma, evA.id, guest);
    const guestPlaces = (
      await prisma.personEvent.findMany({ where: { personId: guest }, select: { eventId: true } })
    ).map((m) => m.eventId);
    const holds = await prisma.assignment.findMany({
      where: {
        id: { in: [guestOnB.assignment.id, guestOwnOnA.assignment.id, childOnA.assignment.id] },
      },
      select: { id: true, response: true, item: { select: { team: true } } },
    });
    const holdOf = (id: string) => holds.find((h) => h.id === id);
    const guestLink = await prisma.accessToken.findUnique({ where: { token: guestLinkA } });
    logTest(
      "fixture: the guest has a place on A and on B, her link opens A, and she and her child hold three PENDING items: hers on B, hers on A, the child's on A",
      guestLink?.scope === 'PARTICIPANT' &&
        guestLink.eventId === evA.id &&
        guestLink.personId === guest &&
        guestPlaces.length === 2 &&
        guestPlaces.includes(evA.id) &&
        guestPlaces.includes(evB.id) &&
        holds.length === 3 &&
        holds.every((h) => h.response === 'PENDING') &&
        holdOf(guestOnB.assignment.id)?.item.team.eventId === evB.id &&
        holdOf(guestOwnOnA.assignment.id)?.item.team.eventId === evA.id &&
        holdOf(childOnA.assignment.id)?.item.team.eventId === evA.id,
      JSON.stringify({ link: guestLink?.scope, guestPlaces, holds })
    );
    logTest(
      "fixture: on event A the guest's message carries her child (resolveCarriedSubjects names the child, and only the child)",
      carried.length === 1 && carried[0].personId === child,
      JSON.stringify(carried)
    );

    // ── PART A: the guest link's answer ──────────────────────────────────────
    {
      const before = await assignmentState(guestOnB.assignment.id);
      const counts = await writeCounts();
      const r = await send('POST', `/api/p/${guestLinkA}/ack/${guestOnB.assignment.id}`, {
        response: 'DECLINED',
      });
      logTest(
        `A(a) POST /api/p/:guestLinkOfA/ack/:herOwnAssignmentOnB — refused 404 "${GTC403_ASSIGNMENT_NOT_FOUND}"`,
        r.status === 404 && r.json?.error === GTC403_ASSIGNMENT_NOT_FOUND,
        `got ${r.status} ${JSON.stringify(r.json)}`
      );
      // The route writes its invite-log line after it answers; give a stray one time to land.
      await new Promise((res) => setTimeout(res, 500));
      logTest(
        '  ...and the assignment on B and its item are unchanged (still PENDING)',
        (await assignmentState(guestOnB.assignment.id)) === before,
        'the assignment or its item changed'
      );
      logTest(
        '  ...and no history, ledger or invite-log row was written, and the OutboundMessage count is the same (nothing sent)',
        (await writeCounts()) === counts,
        `before ${counts}, after ${await writeCounts()}`
      );
    }
    for (const [subject, label, actor] of [
      [guestOwnOnA, 'herOwnAssignmentOnA', 'her own'],
      [childOnA, 'herChildsAssignmentOnA', "her child's, through the carried path"],
    ] as const) {
      const outbound = await outboundCount();
      const lines = () =>
        prisma.auditEntry.count({
          where: {
            eventId: evA.id,
            targetId: subject.assignment.id,
            actionType: 'ACCEPT_ASSIGNMENT',
          },
        });
      const linesBefore = await lines();
      const answeredBefore = await answeredLines(evA.id, guest, subject.item.id);
      const r = await send('POST', `/api/p/${guestLinkA}/ack/${subject.assignment.id}`, {
        response: 'ACCEPTED',
      });
      const after = await prisma.assignment.findUnique({ where: { id: subject.assignment.id } });
      logTest(
        `A(${actor === 'her own' ? 'b' : 'c'}) POST /api/p/:guestLinkOfA/ack/:${label} (${actor}) — still 200 with the attendance it derives, and the answer is recorded`,
        r.status === 200 &&
          r.json?.success === true &&
          'attendance' in (r.json ?? {}) &&
          typeof r.json?.attendanceAskable === 'boolean' &&
          after?.response === 'ACCEPTED',
        `got ${r.status} ${JSON.stringify(r.json)}, row ${after?.response}`
      );
      const answered = await waitFor(
        async () => (await answeredLines(evA.id, guest, subject.item.id)) === answeredBefore + 1
      );
      logTest(
        '  ...CONTROL: one history line and one "answered" invite-log line on A for it, and the OutboundMessage count is the same',
        (await lines()) === linesBefore + 1 && answered && (await outboundCount()) === outbound,
        `lines ${linesBefore} -> ${await lines()}; answered ${answeredBefore} -> ${await answeredLines(evA.id, guest, subject.item.id)}`
      );
    }

    // ── PART B: the dish's day, on each of the three routes ──────────────────
    // Part B's own fixture: a day on each event, a coordinator of A's Team A with a link, the
    // fixtures' host as HOST of A (the host's edit reads her session), and two dishes on A's Team
    // A with no day.
    await prisma.eventRole.create({
      data: { userId: fixtures.user.id, eventId: evA.id, role: 'HOST' },
    });
    const dayA = await prisma.day.create({
      data: { name: `${GTC403_TAG} day of A`, date: evA.startDate, eventId: evA.id },
    });
    const dayB = await prisma.day.create({
      data: { name: `${GTC403_TAG} day of B`, date: evB.startDate, eventId: evB.id },
    });
    const coordinator = (
      await prisma.person.create({ data: { name: `${GTC403_TAG} coordinator of A's Team A` } })
    ).id;
    await prisma.team.update({ where: { id: teamA.id }, data: { coordinatorId: coordinator } });
    await prisma.personEvent.create({
      data: { personId: coordinator, eventId: evA.id, teamId: teamA.id, role: 'COORDINATOR' },
    });
    const coordLinkA = randomBytes(32).toString('hex');
    await prisma.accessToken.create({
      data: {
        token: coordLinkA,
        scope: 'COORDINATOR',
        personId: coordinator,
        eventId: evA.id,
        teamId: teamA.id,
        expiresAt,
      },
    });
    const dishFor = (label: string) =>
      prisma.item.create({
        data: { name: `${GTC403_TAG} ${label}`, teamId: teamA.id, status: 'UNASSIGNED' },
      });
    const hostDish = await dishFor("dish on A's Team A, for the host's edit");
    const coordDish = await dishFor("dish on A's Team A, for the coordinator's edit");
    const coordLink = await prisma.accessToken.findUnique({ where: { token: coordLinkA } });
    const role = await prisma.eventRole.findFirst({
      where: { userId: fixtures.user.id, eventId: evA.id },
    });
    logTest(
      "fixture: day A is on event A and day B on event B; the coordinator link opens A's Team A; the fixtures' host holds HOST on A; both dishes are on A's Team A with no day",
      dayA.eventId === evA.id &&
        dayB.eventId === evB.id &&
        coordLink?.scope === 'COORDINATOR' &&
        coordLink.teamId === teamA.id &&
        role?.role === 'HOST' &&
        hostDish.dayId === null &&
        coordDish.dayId === null,
      JSON.stringify({ coord: coordLink?.scope, role: role?.role })
    );

    const HOST_COOKIE = fixtures.user.sessionCookie;
    const rowOf = async (id: string) =>
      JSON.stringify(await prisma.item.findUnique({ where: { id } }));
    const hostEdit = (body: unknown) =>
      send('PATCH', `/api/events/${evA.id}/items/${hostDish.id}`, body, HOST_COOKIE);
    const coordEdit = (body: unknown) =>
      send('PATCH', `/api/c/${coordLinkA}/items/${coordDish.id}`, body);
    for (const [edit, dish, label] of [
      [hostEdit, hostDish, "PATCH /api/events/:A/items/:dish (the host's edit)"],
      [coordEdit, coordDish, "PATCH /api/c/:coordLinkOfA/items/:dish (the coordinator's edit)"],
    ] as const) {
      // (a) a day of event B
      {
        const before = await rowOf(dish.id);
        const counts = await writeCounts();
        const r = await edit({ dayId: dayB.id });
        logTest(
          `B(a) ${label} with a day of event B — refused 400 "${GTC403_DAY_NOT_ON_EVENT}"`,
          r.status === 400 && r.json?.error === GTC403_DAY_NOT_ON_EVENT,
          `got ${r.status} ${JSON.stringify(r.json)}`
        );
        logTest(
          '  ...and the dish is unchanged in the database (the whole row)',
          (await rowOf(dish.id)) === before,
          'the dish row changed'
        );
        logTest(
          '  ...and no ledger row was written, and the OutboundMessage count is the same',
          (await writeCounts()) === counts,
          `before ${counts}, after ${await writeCounts()}`
        );
      }
      // (b) a day of event A
      {
        const outbound = await outboundCount();
        const r = await edit({ dayId: dayA.id });
        const after = await prisma.item.findUnique({ where: { id: dish.id } });
        logTest(
          `B(b) ${label} with a day of event A — still 200, and the day lands`,
          r.status === 200 && after?.dayId === dayA.id && (await outboundCount()) === outbound,
          `got ${r.status} ${JSON.stringify(r.json)}, dayId ${after?.dayId}`
        );
      }
      // (c) the day cleared
      {
        const r = await edit({ dayId: null });
        const after = await prisma.item.findUnique({ where: { id: dish.id } });
        logTest(
          `B(c) ${label} clearing the day (null) — still 200, and the dish has no day`,
          r.status === 200 && after !== null && after.dayId === null,
          `got ${r.status} ${JSON.stringify(r.json)}, dayId ${after?.dayId}`
        );
      }
      // (d) the dish's own current day, already a day of event B (an old dish)
      {
        await prisma.item.update({ where: { id: dish.id }, data: { dayId: dayB.id } });
        const note = `${GTC403_TAG} own day kept ${randomBytes(3).toString('hex')}`;
        const r = await edit({ dayId: dayB.id, description: note });
        const after = await prisma.item.findUnique({ where: { id: dish.id } });
        logTest(
          `B(d) ${label} sending the dish's own current day (a day of event B, set before) — still 200, and the edit lands`,
          r.status === 200 && after?.dayId === dayB.id && after?.description === note,
          `got ${r.status} ${JSON.stringify(r.json)}, dayId ${after?.dayId}, description ${JSON.stringify(after?.description)}`
        );
      }
    }
    // The coordinator's create: there is no dish yet, so no current day to send.
    {
      const create = (body: Record<string, unknown>) =>
        send('POST', `/api/c/${coordLinkA}/items`, body);
      const dishesOnTeam = () => prisma.item.count({ where: { teamId: teamA.id } });
      const label = "POST /api/c/:coordLinkOfA/items (the coordinator's create)";
      {
        const dishes = await dishesOnTeam();
        const onDayB = () => prisma.item.count({ where: { dayId: dayB.id, teamId: teamA.id } });
        const onDayBBefore = await onDayB();
        const counts = await writeCounts();
        const r = await create({ name: `${GTC403_TAG} created with B's day`, dayId: dayB.id });
        logTest(
          `B(a) ${label} with a day of event B — refused 400 "${GTC403_DAY_NOT_ON_EVENT}"`,
          r.status === 400 && r.json?.error === GTC403_DAY_NOT_ON_EVENT,
          `got ${r.status} ${JSON.stringify(r.json)}`
        );
        logTest(
          '  ...and no dish was made',
          (await dishesOnTeam()) === dishes && (await onDayB()) === onDayBBefore,
          `dishes ${dishes} -> ${await dishesOnTeam()}; on day B ${onDayBBefore} -> ${await onDayB()}`
        );
        logTest(
          '  ...and no ledger row was written, and the OutboundMessage count is the same',
          (await writeCounts()) === counts,
          `before ${counts}, after ${await writeCounts()}`
        );
      }
      for (const [dayId, what, word] of [
        [dayA.id, 'a day of event A', 'b'],
        [null, 'no day (null)', 'c'],
      ] as const) {
        const outbound = await outboundCount();
        const r = await create({ name: `${GTC403_TAG} created with ${what}`, dayId });
        const made = r.json?.item?.id
          ? await prisma.item.findUnique({ where: { id: r.json.item.id } })
          : null;
        logTest(
          `B(${word}) ${label} with ${what} — still 200, and the dish is made on A's Team A with that day`,
          r.status === 200 &&
            made !== null &&
            made.teamId === teamA.id &&
            made.dayId === dayId &&
            (await outboundCount()) === outbound,
          `got ${r.status} ${JSON.stringify(r.json)}`
        );
      }
    }
    // [[GTC-477]] The host's create, on her session for A: the same three questions as the
    // coordinator's create. It answers 201 when it makes a dish.
    {
      const create = (body: Record<string, unknown>) =>
        send('POST', `/api/events/${evA.id}/teams/${teamA.id}/items`, body, HOST_COOKIE);
      const dishesOnTeam = () => prisma.item.count({ where: { teamId: teamA.id } });
      const label = "POST /api/events/:A/teams/:teamA/items (the host's create)";
      {
        const dishes = await dishesOnTeam();
        const onDayB = () => prisma.item.count({ where: { dayId: dayB.id, teamId: teamA.id } });
        const onDayBBefore = await onDayB();
        const counts = await writeCounts();
        const r = await create({ name: `${GTC403_TAG} host created with B's day`, dayId: dayB.id });
        logTest(
          `B(a) ${label} with a day of event B — refused 400 "${GTC403_DAY_NOT_ON_EVENT}"`,
          r.status === 400 && r.json?.error === GTC403_DAY_NOT_ON_EVENT,
          `got ${r.status} ${JSON.stringify(r.json)}`
        );
        logTest(
          '  ...and no dish was made',
          (await dishesOnTeam()) === dishes && (await onDayB()) === onDayBBefore,
          `dishes ${dishes} -> ${await dishesOnTeam()}; on day B ${onDayBBefore} -> ${await onDayB()}`
        );
        logTest(
          '  ...and no ledger row was written, and the OutboundMessage count is the same',
          (await writeCounts()) === counts,
          `before ${counts}, after ${await writeCounts()}`
        );
      }
      for (const [dayId, what, word] of [
        [dayA.id, 'a day of event A', 'b'],
        [null, 'no day (null)', 'c'],
      ] as const) {
        const outbound = await outboundCount();
        const r = await create({ name: `${GTC403_TAG} host created with ${what}`, dayId });
        const made = r.json?.item?.id
          ? await prisma.item.findUnique({ where: { id: r.json.item.id } })
          : null;
        logTest(
          `B(${word}) ${label} with ${what} — 201, and the dish is made on A's Team A with that day`,
          r.status === 201 &&
            made !== null &&
            made.teamId === teamA.id &&
            made.dayId === dayId &&
            (await outboundCount()) === outbound,
          `got ${r.status} ${JSON.stringify(r.json)}`
        );
      }
    }
  } finally {
    // Put back what this suite changed, even when a check above failed or a guard is gone.
    await gtc403RemoveOwnRows();
  }
}

/**
 * Suite 20 — [[GTC-411]] (founder approval, Zone 6, 27 Oct 2026: one new suite, three checks):
 * one account per address, whatever the capitals.
 *
 * Both doors that make a User from an email — signing in (POST /api/auth/verify) and paying
 * (POST /api/events) — used to look the address up letter for letter, so "Nigel@x.com" and
 * "nigel@x.com" were two accounts. Both now ask `findOrCreateUserByEmail`
 * (src/lib/accounts/user-by-email.ts). The database's case-blind match may act as a pattern
 * match (an underscore stands for any letter), which is why the helper checks every candidate
 * again in code; S2 holds that line over HTTP.
 *
 * The paid door cannot be driven without a really-paid receipt; its branch is proved offline in
 * test:gtc280, and here statically (S3). Rows are tagged for this run and removed by that tag.
 */
async function testSuite20_OneAccountPerAddress() {
  logSection('Test Suite 20: GTC-411 — one account per address, whatever the capitals');

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const TAG = `gtc411-sec-${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const addr = (local: string) => `${TAG}-${local}@example.com`;

  /** Every User of this run, in any letter case. */
  const taggedUsers = async () =>
    (
      await prisma.user.findMany({
        where: { email: { contains: TAG, mode: 'insensitive' } },
      })
    ).filter((u) => u.email.trim().toLowerCase().startsWith(TAG));

  /** Sign in with a fresh link for `email`; the Session's user, read off the cookie it set. */
  const signIn = async (email: string) => {
    const link = await prisma.magicLink.create({
      data: {
        email,
        token: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
    });
    const res = await fetch(`${BASE}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: link.token }),
    });
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* no body */
    }
    const token = /(?:^|[;,]\s*)session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
    const session = token ? await prisma.session.findUnique({ where: { token } }) : null;
    return { status: res.status, ok: json?.success === true, userId: session?.userId ?? null };
  };

  try {
    // S1 — a sign-in whose capitals differ from an existing account lands on that account.
    try {
      const host = await prisma.user.create({
        data: { email: addr('S1-Host').replace('example.com', 'Example.com') },
      });
      const r = await signIn(addr('s1-host'));
      const key = addr('s1-host');
      const forAddress = (await taggedUsers()).filter((u) => u.email.trim().toLowerCase() === key);
      logTest(
        'S1 live: a sign-in typed in other capitals lands on the existing account (the Session is its), and that address still has ONE User',
        r.status === 200 && r.ok && r.userId === host.id && forAddress.length === 1,
        `status ${r.status}, success ${r.ok}, session user is the host: ${r.userId === host.id}, users for the address: ${forAddress.length}`
      );
    } catch (e: any) {
      logTest(
        'S1 live: a sign-in typed in other capitals lands on the existing account',
        false,
        e.message
      );
    }

    // S2 — an underscore is a letter, not a wildcard.
    try {
      const nigel = await prisma.user.create({ data: { email: addr('s2-nigel') } });
      const r = await signIn(addr('s2-n_gel'));
      const opened = r.userId ? await prisma.user.findUnique({ where: { id: r.userId } }) : null;
      const nigelSessions = await prisma.session.count({ where: { userId: nigel.id } });
      logTest(
        'S2 live: a sign-in as n_gel@ never opens nigel@, the account the underscore would wildcard-match; it opens its own',
        r.status === 200 &&
          r.ok &&
          opened !== null &&
          opened.id !== nigel.id &&
          opened.email === addr('s2-n_gel') &&
          nigelSessions === 0,
        `status ${r.status}, success ${r.ok}, opened ${opened?.email ?? 'nothing'}, sessions on nigel@: ${nigelSessions}`
      );
    } catch (e: any) {
      logTest('S2 live: a sign-in as n_gel@ never opens nigel@', false, e.message);
    }

    // S3 — static: both doors use one rule.
    const FIND_BY_EMAIL = /\buser\s*\.\s*findUnique\s*\(\s*\{\s*where\s*:\s*\{\s*email\b/;
    const CREATE = /\buser\s*\.\s*create(Many)?\s*\(/;
    const apiFiles: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name)) apiFiles.push(rel);
      }
    };
    walk('src/app/api');
    const offenders = apiFiles.filter(
      (f) => FIND_BY_EMAIL.test(readCode(f)) || CREATE.test(readCode(f))
    );
    const helper = readCode('src/lib/accounts/user-by-email.ts');
    logTest(
      'S3 static: no user.findUnique({ where: { email and no user.create under src/app/api; the sign-in and paid routes both ask findOrCreateUserByEmail (CONTROL: the detectors find both shapes in the helper and in a written sample)',
      apiFiles.length > 50 &&
        offenders.length === 0 &&
        /findOrCreateUserByEmail\(\s*tx\s*,\s*magicLink\.email\s*\)/.test(
          readCode('src/app/api/auth/verify/route.ts')
        ) &&
        /findOrCreateUserByEmail\(\s*tx\s*,\s*identity\.bindTo\s*\)/.test(
          readCode('src/app/api/events/route.ts')
        ) &&
        FIND_BY_EMAIL.test(helper) &&
        CREATE.test(helper) &&
        FIND_BY_EMAIL.test('tx.user.findUnique({ where: { email: x } })') &&
        CREATE.test('await tx.user.create({ data: { email } })') &&
        !CREATE.test('tx.eventRole.create({ data })'),
      `offenders: ${offenders.join(', ') || 'none'}; files read: ${apiFiles.length}`
    );
  } finally {
    // Only this run's rows: its users (by tag, any letter case), their sessions, its links.
    const mine = await taggedUsers();
    await prisma.session.deleteMany({ where: { userId: { in: mine.map((u) => u.id) } } });
    await prisma.magicLink.deleteMany({ where: { email: { contains: TAG, mode: 'insensitive' } } });
    await prisma.user.deleteMany({ where: { id: { in: mine.map((u) => u.id) } } });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 21: [[GTC-478]] — the session routes: closed while the switch is off; host and
// co-host only; every session id stays inside the event in its address.
//
// The founder's rulings on the plan, 23 Nov 2026 (docs/tickets/GTC-478.md): GATHER_SESSIONS, only
// "on" counts, and while it is off the new routes refuse, so production behaves exactly as today
// (ruling D); each address then answers what it answered before it existed. Every new route gets
// the belongs-to-this-event check on every id.
//
// TWO HALVES. Over HTTP to the dev server, which runs with the switch off (it is never set in .env
// or .env.local): the four new handlers answer as before and write nothing, and the GET is guarded
// as before. In this process with the switch ON for this process only (tests/helpers/
// session-stand-in.ts stands in for the cookie reader; the guard, the Session row, the EventRole and
// the route are the real code): no session 401, a host of another event 403, and another event's
// session refused on PATCH, DELETE and in PUT's list, with nothing written.
//
// Its own fixture: a session on the fixtures' draft event (A) and one on their past event (B), both
// hosted by the fixtures' host; and a second signed-in user who hosts only an event of its own
// (C). All removed by id at the end, and by name if a run was cut off.
// ─────────────────────────────────────────────────────────────────────────────

const GTC478_TAG = 'gtc478-sec';
const GTC478_EMAIL = 'security-gtc478-other@gather.test';

async function gtc478RemoveOwnRows() {
  await prisma.day.deleteMany({ where: { name: { startsWith: GTC478_TAG } } });
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC478_TAG } } });
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC478_TAG } },
    select: { id: true },
  });
  if (people.length > 0) {
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: people.map((p) => p.id) } } });
    await prisma.person.deleteMany({ where: { id: { in: people.map((p) => p.id) } } });
  }
  await prisma.session.deleteMany({ where: { user: { email: GTC478_EMAIL } } });
  await prisma.user.deleteMany({ where: { email: GTC478_EMAIL } });
}

async function testSuite21_SessionRoutesStayInTheirEvent(fixtures: Fixtures) {
  logSection(
    'Test Suite 21: GTC-478 — the session routes: closed while the switch is off, and inside their event'
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const evA = fixtures.eventDraft;
  const evB = fixtures.eventPast;
  const HOST_COOKIE = fixtures.user.sessionCookie;
  const DAYS = '../src/app/api/events/[id]/days/route';
  const ONE = '../src/app/api/events/[id]/days/[dayId]/route';
  const SWITCH = 'GATHER_SESSIONS';
  // The shared fixtures carry no dates, so this suite's sessions and its event take one of their own.
  const ON = new Date('2026-12-25T00:00:00.000Z');

  await gtc478RemoveOwnRows();
  try {
    const dayA = await prisma.day.create({
      data: { name: `${GTC478_TAG} session of A`, date: ON, eventId: evA.id },
    });
    const dayB = await prisma.day.create({
      data: { name: `${GTC478_TAG} session of B`, date: ON, eventId: evB.id },
    });
    const other = await prisma.user.create({ data: { email: GTC478_EMAIL } });
    const otherPerson = await prisma.person.create({
      data: { name: `${GTC478_TAG} host of C`, email: GTC478_EMAIL, userId: other.id },
    });
    const otherToken = randomBytes(32).toString('hex');
    await prisma.session.create({
      data: { userId: other.id, token: otherToken, expiresAt: new Date(Date.now() + 864e5) },
    });
    const evC = await prisma.event.create({
      data: {
        name: `${GTC478_TAG} event C`,
        startDate: ON,
        endDate: ON,
        status: 'DRAFT',
        hostId: otherPerson.id,
      },
    });
    await prisma.eventRole.create({ data: { userId: other.id, eventId: evC.id, role: 'HOST' } });

    /** What any of these calls could have written: the sessions and the ledger, on A, B and C. */
    const footprint = async () =>
      JSON.stringify([
        await prisma.day.findMany({
          where: { eventId: { in: [evA.id, evB.id, evC.id] } },
          orderBy: { id: 'asc' },
        }),
        await prisma.sessionAbsence.count(),
        await prisma.auditEntry.count({ where: { eventId: { in: [evA.id, evB.id, evC.id] } } }),
      ]);
    const atStart = await footprint();

    // ── The HTTP half: the dev server, switch off ─────────────────────────────
    const http = async (method: string, url: string, cookie?: string, body?: unknown) => {
      try {
        const res = await fetch(`${BASE}${url}`, {
          method,
          headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return res.status;
      } catch {
        return 0;
      }
    };
    const probe = await http('GET', `/api/events/${evA.id}/people`);
    logTest(
      `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
      probe === 401,
      'Start it with `npm run dev`. These assertions cannot run without it.'
    );
    if (probe === 401) {
      const daysA = `/api/events/${evA.id}/days`;
      const oneA = `/api/events/${evA.id}/days/${dayA.id}`;
      const post = await http('POST', daysA, HOST_COOKIE, { name: 'x', date: '2026-12-25' });
      const put = await http('PUT', daysA, HOST_COOKIE, { dayIds: [dayA.id] });
      const patch = await http('PATCH', oneA, HOST_COOKIE, { name: 'x' });
      const del = await http('DELETE', oneA, HOST_COOKIE);
      logTest(
        'switch off: POST and PUT /api/events/:id/days answer the signed-in host 405, as before they existed',
        post === 405 && put === 405,
        `POST ${post}, PUT ${put}`
      );
      logTest(
        'switch off: PATCH and DELETE /api/events/:id/days/:dayId answer the signed-in host 404, as before they existed',
        patch === 404 && del === 404,
        `PATCH ${patch}, DELETE ${del}`
      );
      const nPost = await http('POST', daysA, undefined, { name: 'x', date: '2026-12-25' });
      const nPatch = await http('PATCH', oneA, undefined, { name: 'x' });
      logTest(
        'switch off: the same with no session (405 and 404) — closed before the guard, so nothing about the guard is told',
        nPost === 405 && nPatch === 404,
        `POST ${nPost}, PATCH ${nPatch}`
      );
      const getNone = await http('GET', daysA);
      const getHost = await http('GET', daysA, HOST_COOKIE);
      logTest(
        'the days GET is guarded as before: 401 with no session, 200 to the host',
        getNone === 401 && getHost === 200,
        `${getNone}, ${getHost}`
      );
      logTest(
        '  ...CONTROL: none of those wrote a session, an absence row or a ledger line',
        (await footprint()) === atStart
      );
    }

    // ── The in-process half: switch on, for this process only ─────────────────
    const env = process.env as Record<string, string | undefined>;
    const call = async (
      mod: string,
      method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      params: Record<string, string>,
      as: string | null,
      body?: unknown,
      switchOn = true
    ) => {
      if (switchOn) env[SWITCH] = 'on';
      else delete env[SWITCH];
      if (as === null) actAsNobody();
      else actAs(as);
      try {
        // callRoute's type lists no PUT (no route before GTC-478 needed one); it calls mod[method] all the same.
        return await callRoute(mod, method as any, `/api/events/${params.id}/days`, params, body);
      } catch (e) {
        return { status: -1, json: { threw: (e as Error).message } };
      } finally {
        standDown();
        delete env[SWITCH];
      }
    };
    const hostToken = fixtures.user.sessionToken;
    const pA = { id: evA.id };
    const pAA = { id: evA.id, dayId: dayA.id };
    const pAB = { id: evA.id, dayId: dayB.id };
    const ok = { name: `${GTC478_TAG} never made`, date: '2026-12-25' };

    const shut = [
      await call(DAYS, 'POST', pA, hostToken, ok, false),
      await call(DAYS, 'PUT', pA, hostToken, { dayIds: [dayA.id] }, false),
      await call(ONE, 'PATCH', pAA, hostToken, { name: 'x' }, false),
      await call(ONE, 'DELETE', pAA, hostToken, undefined, false),
    ];
    logTest(
      'switch unset in this process, the signed-in host: POST and PUT 405, PATCH and DELETE 404',
      shut.map((r) => r.status).join(',') === '405,405,404,404',
      shut.map((r) => r.status).join(', ')
    );
    const none = [
      await call(DAYS, 'POST', pA, null, ok),
      await call(DAYS, 'PUT', pA, null, { dayIds: [dayA.id] }),
      await call(ONE, 'PATCH', pAA, null, { name: 'x' }),
      await call(ONE, 'DELETE', pAA, null),
    ];
    logTest(
      'switch on, no session: POST, PUT, PATCH and DELETE all 401',
      none.every((r) => r.status === 401),
      none.map((r) => r.status).join(', ')
    );
    const stranger = [
      await call(DAYS, 'POST', pA, otherToken, ok),
      await call(DAYS, 'PUT', pA, otherToken, { dayIds: [dayA.id] }),
      await call(ONE, 'PATCH', pAA, otherToken, { name: 'x' }),
      await call(ONE, 'DELETE', pAA, otherToken),
    ];
    logTest(
      "switch on, a host of event C only, on A's address: POST, PUT, PATCH and DELETE all 403",
      stranger.every((r) => r.status === 403),
      stranger.map((r) => r.status).join(', ')
    );
    const intoC = [
      await call(ONE, 'PATCH', { id: evC.id, dayId: dayA.id }, otherToken, { name: 'x' }),
      await call(ONE, 'DELETE', { id: evC.id, dayId: dayA.id }, otherToken),
      await call(DAYS, 'PUT', { id: evC.id }, otherToken, { dayIds: [dayA.id] }),
    ];
    logTest(
      "switch on, C's host through C's own address with A's session: PATCH, DELETE and PUT all 400 \"That session is not on this event\"",
      intoC.every((r) => r.status === 400 && r.json?.error === 'That session is not on this event'),
      intoC.map((r) => `${r.status} ${r.json?.error}`).join('; ')
    );
    const crossPatch = await call(ONE, 'PATCH', pAB, hostToken, { name: 'taken over' });
    logTest(
      'switch on, the host of A and B: PATCH B\'s session through A\'s address — 400 "That session is not on this event"',
      crossPatch.status === 400 && crossPatch.json?.error === 'That session is not on this event',
      `${crossPatch.status} ${JSON.stringify(crossPatch.json)}`
    );
    const crossDel = await call(ONE, 'DELETE', pAB, hostToken);
    logTest(
      'switch on, the host of A and B: DELETE B\'s session through A\'s address — 400 "That session is not on this event"',
      crossDel.status === 400 && crossDel.json?.error === 'That session is not on this event',
      `${crossDel.status} ${JSON.stringify(crossDel.json)}`
    );
    const crossPut = await call(DAYS, 'PUT', pA, hostToken, { dayIds: [dayA.id, dayB.id] });
    logTest(
      'switch on, the host of A and B: PUT A\'s order with B\'s session in the list — 400 "That session is not on this event"',
      crossPut.status === 400 && crossPut.json?.error === 'That session is not on this event',
      `${crossPut.status} ${JSON.stringify(crossPut.json)}`
    );
    const ghost = await call(ONE, 'PATCH', { id: evA.id, dayId: 'no-such-session' }, hostToken, {
      name: 'x',
    });
    logTest(
      'switch on, the host: a made-up session id — 400 "That session is not on this event"',
      ghost.status === 400 && ghost.json?.error === 'That session is not on this event',
      `${ghost.status} ${JSON.stringify(ghost.json)}`
    );
    logTest(
      '  ...CONTROL: no refusal above wrote a session, an absence row or a ledger line, on A, B or C',
      (await footprint()) === atStart
    );
    const own = await call(ONE, 'PATCH', pAA, hostToken, { name: `${GTC478_TAG} session of A` });
    logTest(
      "  ...CONTROL: the same PATCH on A's own session by A's host, with its own name, answers 200 with the session (and so writes nothing), so the refusals above are the checks, not a broken route",
      own.status === 200 && own.json?.day?.id === dayA.id && (await footprint()) === atStart,
      `${own.status} ${JSON.stringify(own.json)}`
    );
    const after = (await prisma.day.findUnique({ where: { id: dayB.id } }))?.name;
    logTest(
      "  ...CONTROL: B's session still carries its own name, and the switch is unset again",
      after === `${GTC478_TAG} session of B` && env[SWITCH] === undefined
    );
    logTest(
      '  ...CONTROL: the cookie stand-in has stood down — a call outside it reaches the real reader, which needs a request',
      await (async () => {
        try {
          await requireEventRole(evA.id, ['HOST']);
          return false;
        } catch {
          return true;
        }
      })()
    );
  } finally {
    standDown();
    delete process.env[SWITCH];
    await gtc478RemoveOwnRows();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 22: [[GTC-479]] — who comes to which session: the new address is closed while the
// switch is off; host and co-host only; the person AND the session must both be on the event in
// the address.
//
// The founder's rulings on the plan, 24 Nov 2026 (docs/tickets/GTC-479.md), ruling 2: the new
// sessions route, and Suite 22, security 280 to 294. GTC-478's ruling D: while GATHER_SESSIONS is
// off the address answers as before it existed (404). The brief: the "not at this session" table is
// written through a new path with the belongs-to-this-event check on every id.
//
// TWO HALVES, as Suite 21. Over HTTP to the dev server (switch off): GET and PUT answer 404, signed
// in or not, and write nothing. In this process with the switch ON for this process only: 401, 403,
// and every foreign or made-up id refused 400 with nothing written; the GET shows only its own
// event's marks. The controls write nothing either (the one 200 asks for what is already so).
//
// Its own fixture: two made-up people, each on the fixtures' draft event (A) and past event (B),
// a session on each, one mark on each event (made directly), and Suite 21's second signed-in user
// pattern for a host of an event C of its own. All removed by id at the end, and by name if a run
// was cut off.
// ─────────────────────────────────────────────────────────────────────────────

const GTC479_TAG = 'gtc479-sec';
const GTC479_EMAIL = 'security-gtc479-other@gather.test';

async function gtc479RemoveOwnRows() {
  // Sessions first (their marks go with them), then the events, people (their rows on A and B and
  // their marks go with them), then the second user.
  await prisma.day.deleteMany({ where: { name: { startsWith: GTC479_TAG } } });
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC479_TAG } } });
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC479_TAG } },
    select: { id: true },
  });
  if (people.length > 0) {
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: people.map((p) => p.id) } } });
    await prisma.person.deleteMany({ where: { id: { in: people.map((p) => p.id) } } });
  }
  await prisma.session.deleteMany({ where: { user: { email: GTC479_EMAIL } } });
  await prisma.user.deleteMany({ where: { email: GTC479_EMAIL } });
}

async function testSuite22_WhoComesStaysInItsEvent(fixtures: Fixtures) {
  logSection(
    'Test Suite 22: GTC-479 — who comes to which session: closed while the switch is off, and inside its event'
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const evA = fixtures.eventDraft;
  const evB = fixtures.eventPast;
  const HOST_COOKIE = fixtures.user.sessionCookie;
  const ROUTE = '../src/app/api/events/[id]/sessions/route';
  const SWITCH = 'GATHER_SESSIONS';
  const ON = new Date('2026-12-25T00:00:00.000Z');

  await gtc479RemoveOwnRows();
  try {
    const kim = await prisma.person.create({ data: { name: `${GTC479_TAG} Kim` } });
    const ray = await prisma.person.create({ data: { name: `${GTC479_TAG} Ray` } });
    const kimOnA = await prisma.personEvent.create({ data: { personId: kim.id, eventId: evA.id } });
    const kimOnB = await prisma.personEvent.create({ data: { personId: kim.id, eventId: evB.id } });
    const rayOnB = await prisma.personEvent.create({ data: { personId: ray.id, eventId: evB.id } });
    const dayA = await prisma.day.create({
      data: { name: `${GTC479_TAG} session of A`, date: ON, eventId: evA.id },
    });
    const dayB = await prisma.day.create({
      data: { name: `${GTC479_TAG} session of B`, date: ON, eventId: evB.id },
    });
    const markA = await prisma.sessionAbsence.create({
      data: { personEventId: kimOnA.id, dayId: dayA.id },
    });
    await prisma.sessionAbsence.create({ data: { personEventId: rayOnB.id, dayId: dayB.id } });

    const other = await prisma.user.create({ data: { email: GTC479_EMAIL } });
    const otherPerson = await prisma.person.create({
      data: { name: `${GTC479_TAG} host of C`, email: GTC479_EMAIL, userId: other.id },
    });
    const otherToken = randomBytes(32).toString('hex');
    await prisma.session.create({
      data: { userId: other.id, token: otherToken, expiresAt: new Date(Date.now() + 864e5) },
    });
    const evC = await prisma.event.create({
      data: {
        name: `${GTC479_TAG} event C`,
        startDate: ON,
        endDate: ON,
        status: 'DRAFT',
        hostId: otherPerson.id,
      },
    });
    await prisma.eventRole.create({ data: { userId: other.id, eventId: evC.id, role: 'HOST' } });

    /** What any of these calls could have written: the marks anywhere, and the ledger on A, B, C. */
    const footprint = async () =>
      JSON.stringify([
        await prisma.sessionAbsence.findMany({ orderBy: { id: 'asc' } }),
        await prisma.auditEntry.count({ where: { eventId: { in: [evA.id, evB.id, evC.id] } } }),
      ]);
    const atStart = await footprint();
    const say = (personEventId: string, dayId: string, coming: boolean) => ({
      personEventId,
      dayId,
      coming,
    });

    // ── The HTTP half: the dev server, switch off ─────────────────────────────
    const http = async (method: string, url: string, cookie?: string, body?: unknown) => {
      try {
        const res = await fetch(`${BASE}${url}`, {
          method,
          headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return res.status;
      } catch {
        return 0;
      }
    };
    const healthy = (await http('GET', `/api/events/${evA.id}/people`)) === 401;
    const sessionsA = `/api/events/${evA.id}/sessions`;
    const hGet = healthy
      ? [await http('GET', sessionsA, HOST_COOKIE), await http('GET', sessionsA)]
      : [];
    logTest(
      'switch off: GET /api/events/:id/sessions answers 404 to the signed-in host and to no session, as before it existed',
      healthy && hGet.join(',') === '404,404',
      healthy
        ? `host ${hGet[0]}, none ${hGet[1]}`
        : 'the dev server is not healthy on 3000 (start it with npm run dev)'
    );
    const hPut = healthy
      ? [
          await http('PUT', sessionsA, HOST_COOKIE, say(kimOnA.id, dayA.id, true)),
          await http('PUT', sessionsA, undefined, say(kimOnA.id, dayA.id, true)),
        ]
      : [];
    logTest(
      'switch off: PUT answers 404 to the signed-in host and to no session, and nothing is written',
      healthy && hPut.join(',') === '404,404' && (await footprint()) === atStart,
      healthy ? `host ${hPut[0]}, none ${hPut[1]}` : 'the dev server is not healthy on 3000'
    );

    // ── The in-process half: switch on, for this process only ─────────────────
    const env = process.env as Record<string, string | undefined>;
    const call = async (
      method: 'GET' | 'PUT',
      eventId: string,
      as: string | null,
      body?: unknown,
      switchOn = true
    ) => {
      if (switchOn) env[SWITCH] = 'on';
      else delete env[SWITCH];
      if (as === null) actAsNobody();
      else actAs(as);
      try {
        // callRoute's type lists no PUT; it calls mod[method] all the same.
        return await callRoute(
          ROUTE,
          method as any,
          `/api/events/${eventId}/sessions`,
          { id: eventId },
          body
        );
      } catch (e) {
        return { status: -1, json: { threw: (e as Error).message } };
      } finally {
        standDown();
        delete env[SWITCH];
      }
    };
    const hostToken = fixtures.user.sessionToken;

    const shut = [
      await call('GET', evA.id, hostToken, undefined, false),
      await call('PUT', evA.id, hostToken, say(kimOnA.id, dayA.id, true), false),
    ];
    logTest(
      'switch unset in this process, the signed-in host: GET and PUT 404',
      shut.map((r) => r.status).join(',') === '404,404',
      shut.map((r) => r.status).join(', ')
    );
    const none = [
      await call('GET', evA.id, null),
      await call('PUT', evA.id, null, say(kimOnA.id, dayA.id, true)),
    ];
    logTest(
      'switch on, no session: GET and PUT 401',
      none.every((r) => r.status === 401),
      none.map((r) => r.status).join(', ')
    );
    const stranger = [
      await call('GET', evA.id, otherToken),
      await call('PUT', evA.id, otherToken, say(kimOnA.id, dayA.id, false)),
    ];
    logTest(
      "switch on, a host of event C only, on A's address: GET and PUT 403",
      stranger.every((r) => r.status === 403),
      stranger.map((r) => r.status).join(', ')
    );
    const personWords = 'That person is not on this event';
    const sessionWords = 'That session is not on this event';
    const foreignPerson = await call('PUT', evA.id, hostToken, say(rayOnB.id, dayA.id, false));
    logTest(
      `switch on, the host of A and B: PUT B's person through A's address — 400 "${personWords}"`,
      foreignPerson.status === 400 && foreignPerson.json?.error === personWords,
      `${foreignPerson.status} ${JSON.stringify(foreignPerson.json)}`
    );
    const foreignSession = await call('PUT', evA.id, hostToken, say(kimOnA.id, dayB.id, false));
    logTest(
      `switch on, the host of A and B: PUT A's person with B's session through A's address — 400 "${sessionWords}"`,
      foreignSession.status === 400 && foreignSession.json?.error === sessionWords,
      `${foreignSession.status} ${JSON.stringify(foreignSession.json)}`
    );
    const samePersonOtherRow = await call('PUT', evA.id, hostToken, say(kimOnB.id, dayA.id, false));
    logTest(
      `switch on, the host: the same person's row on B (Kim is on both) through A's address — 400 "${personWords}"`,
      samePersonOtherRow.status === 400 && samePersonOtherRow.json?.error === personWords,
      `${samePersonOtherRow.status} ${JSON.stringify(samePersonOtherRow.json)}`
    );
    const intoC = await call('PUT', evC.id, otherToken, say(kimOnA.id, dayA.id, false));
    logTest(
      `switch on, C's host through C's own address with A's person and A's session — 400 "${personWords}"`,
      intoC.status === 400 && intoC.json?.error === personWords,
      `${intoC.status} ${JSON.stringify(intoC.json)}`
    );
    const ghosts = [
      await call('PUT', evA.id, hostToken, say('no-such-person', dayA.id, false)),
      await call('PUT', evA.id, hostToken, say(kimOnA.id, 'no-such-session', false)),
    ];
    logTest(
      "switch on, the host: a made-up person id, then a made-up session id — 400 with each one's words",
      ghosts[0].status === 400 &&
        ghosts[0].json?.error === personWords &&
        ghosts[1].status === 400 &&
        ghosts[1].json?.error === sessionWords,
      ghosts.map((r) => `${r.status} ${r.json?.error}`).join('; ')
    );
    const read = await call('GET', evA.id, hostToken);
    logTest(
      "switch on, the host's GET on A: only A's own mark, not B's",
      read.status === 200 &&
        JSON.stringify(read.json?.absences) ===
          JSON.stringify([{ personEventId: markA.personEventId, dayId: markA.dayId }]),
      `${read.status} ${JSON.stringify(read.json?.absences)}`
    );
    logTest(
      '  ...CONTROL: no refusal above wrote a mark or a ledger line, on A, B or C',
      (await footprint()) === atStart
    );
    const own = await call('PUT', evA.id, hostToken, say(kimOnA.id, dayA.id, false));
    logTest(
      "  ...CONTROL: the host's PUT on A with A's own person and session, asking for what is already so, answers 200 (and so writes nothing): the refusals above are the checks, not a broken route",
      own.status === 200 &&
        JSON.stringify(own.json) === JSON.stringify(say(kimOnA.id, dayA.id, false)) &&
        (await footprint()) === atStart,
      `${own.status} ${JSON.stringify(own.json)}`
    );
    logTest(
      '  ...CONTROL: the switch is unset again, and the cookie stand-in has stood down (a call outside it reaches the real reader, which needs a request)',
      env[SWITCH] === undefined &&
        (await (async () => {
          try {
            await requireEventRole(evA.id, ['HOST']);
            return false;
          } catch {
            return true;
          }
        })())
    );
  } finally {
    standDown();
    delete process.env[SWITCH];
    await gtc479RemoveOwnRows();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 23: [[GTC-481]] — the guest's own sessions: the new address is closed while the switch
// is off; it takes only a guest's own link; and it changes only that guest's own marks and that
// guest's own dishes, on the event that link opens.
//
// The founder's rulings on the plan, 25 Nov 2026 (docs/tickets/GTC-481.md), ruling 6: "the new
// address /api/p/:token/sessions ... Suite 23 (security 294 to 309, none weakened)"; the brief: "The
// guest's link may change only that guest's own marks ... on that event, never another guest's or
// another event's. Prove it in the security suite: add checks, weaken none." GTC-478's ruling D:
// while GATHER_SESSIONS is off the address answers as before it existed (404).
//
// TWO HALVES, as Suites 21 and 22. Over HTTP to the dev server (switch off): GET and PUT answer 404
// to the guest's own link and to a made-up one, and write nothing. In this process with the switch
// ON for this process only: a made-up link, a host link and a coordinator link 403; a session of
// another event, a made-up session and a missing answer 400, nothing written; the GET shows only this
// event's sessions and this guest's marks; a body naming another guest changes only the link
// holder's mark and dishes; the last session 409; another guest's link cannot undo the mark.
//
// Its own fixture: events A and B of its own (each with a team), sessions lunch and dinner on A and
// one on B; Kim on A and B, Ray on A; Kim's dishes on A's lunch, A's dinner, A's whole event and B's
// session, and Ray's on A's lunch; Ray marked as not at A's dinner (made directly); Kim's guest links
// for A and B, Ray's for A, and Kim's host and coordinator links for A. All removed by name at the
// end, and at the start if a run was cut off. Nothing here can send: the address writes marks,
// answers, a ledger line and an invite-log line. The OutboundMessage count is asserted all the same.
// ─────────────────────────────────────────────────────────────────────────────

const GTC481_TAG = 'gtc481-sec';

async function gtc481RemoveOwnRows() {
  // Its items (their assignments go with them), then its events (their teams, sessions, marks,
  // places, links and ledger rows go with them), then its people and their invite-log lines.
  await prisma.item.deleteMany({ where: { name: { startsWith: GTC481_TAG } } });
  await prisma.event.deleteMany({ where: { name: { startsWith: GTC481_TAG } } });
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC481_TAG } },
    select: { id: true },
  });
  if (people.length > 0) {
    const ids = people.map((p) => p.id);
    await prisma.inviteEvent.deleteMany({ where: { personId: { in: ids } } });
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.person.deleteMany({ where: { id: { in: ids } } });
  }
}

async function testSuite23_GuestSessionsStayTheGuests(fixtures: Fixtures) {
  logSection(
    "Test Suite 23: GTC-481 — the guest's own sessions: closed while the switch is off, own link, own marks and dishes"
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const ROUTE = '../src/app/api/p/[token]/sessions/route';
  const SWITCH = 'GATHER_SESSIONS';
  const notOnEvent = 'That session is not on this event';
  const comingMissing = 'Say whether you can make this session';
  const lastSession = "That's the only session you're down for";

  await gtc481RemoveOwnRows();
  try {
    // ── The fixture ──────────────────────────────────────────────────────────
    const ON = new Date('2026-12-25T00:00:00.000Z');
    const makeEvent = (label: string) =>
      prisma.event.create({
        data: {
          name: `${GTC481_TAG} event ${label}`,
          startDate: ON,
          endDate: new Date('2026-12-26T00:00:00.000Z'),
          status: 'DRAFT',
          hostId: fixtures.host.id,
        },
      });
    const evA = await makeEvent('A');
    const evB = await makeEvent('B');
    const teamA = await prisma.team.create({ data: { name: `${GTC481_TAG} A`, eventId: evA.id } });
    const teamB = await prisma.team.create({ data: { name: `${GTC481_TAG} B`, eventId: evB.id } });
    const kim = await prisma.person.create({ data: { name: `${GTC481_TAG} Kim` } });
    const ray = await prisma.person.create({ data: { name: `${GTC481_TAG} Ray` } });
    const kimOnA = await prisma.personEvent.create({
      data: { personId: kim.id, eventId: evA.id, teamId: teamA.id, role: 'PARTICIPANT' },
    });
    const kimOnB = await prisma.personEvent.create({
      data: { personId: kim.id, eventId: evB.id, teamId: teamB.id, role: 'PARTICIPANT' },
    });
    const rayOnA = await prisma.personEvent.create({
      data: { personId: ray.id, eventId: evA.id, teamId: teamA.id, role: 'PARTICIPANT' },
    });
    const lunchA = await prisma.day.create({
      data: { name: `${GTC481_TAG} lunch`, date: ON, eventId: evA.id },
    });
    const dinnerA = await prisma.day.create({
      data: { name: `${GTC481_TAG} dinner`, date: ON, eventId: evA.id, displayOrder: 1 },
    });
    const dayB = await prisma.day.create({
      data: { name: `${GTC481_TAG} session of B`, date: ON, eventId: evB.id },
    });
    await prisma.sessionAbsence.create({ data: { personEventId: rayOnA.id, dayId: dinnerA.id } });
    const dish = async (teamId: string, personId: string, label: string, dayId: string | null) => {
      const item = await prisma.item.create({
        data: { name: `${GTC481_TAG} ${label}`, teamId, status: 'ASSIGNED', dayId },
      });
      return prisma.assignment.create({ data: { itemId: item.id, personId, response: 'PENDING' } });
    };
    const kimLunch = await dish(teamA.id, kim.id, 'pavlova', lunchA.id);
    const kimDinner = await dish(teamA.id, kim.id, 'ham', dinnerA.id);
    const kimWhole = await dish(teamA.id, kim.id, 'bread', null);
    const kimOnBDish = await dish(teamB.id, kim.id, 'salad', dayB.id);
    const rayLunch = await dish(teamA.id, ray.id, 'trifle', lunchA.id);
    const link = async (personId: string, eventId: string, scope: any, teamId?: string) => {
      const token = randomBytes(32).toString('hex');
      await prisma.accessToken.create({
        data: { token, scope, personId, eventId, ...(teamId ? { teamId } : {}) },
      });
      return token;
    };
    const kimLinkA = await link(kim.id, evA.id, 'PARTICIPANT');
    const rayLinkA = await link(ray.id, evA.id, 'PARTICIPANT');
    const kimHostA = await link(kim.id, evA.id, 'HOST');
    const kimCoordA = await link(kim.id, evA.id, 'COORDINATOR', teamA.id);

    const dishes = [kimLunch, kimDinner, kimWhole, kimOnBDish, rayLunch];
    /** What any of these calls could have written: marks, answers, the ledger, the log, a send. */
    const footprint = async () =>
      JSON.stringify([
        await prisma.sessionAbsence.findMany({
          where: { personEventId: { in: [kimOnA.id, kimOnB.id, rayOnA.id] } },
          orderBy: { id: 'asc' },
          select: { personEventId: true, dayId: true },
        }),
        await prisma.assignment.findMany({
          where: { id: { in: dishes.map((d) => d.id) } },
          orderBy: { id: 'asc' },
          select: { id: true, response: true },
        }),
        await prisma.auditEntry.count({ where: { eventId: { in: [evA.id, evB.id] } } }),
        await prisma.inviteEvent.count({ where: { personId: { in: [kim.id, ray.id] } } }),
        await prisma.outboundMessage.count(),
      ]);
    const atStart = await footprint();
    const outboundAtStart = await prisma.outboundMessage.count();
    const responseOf = async (id: string) =>
      (await prisma.assignment.findUnique({ where: { id }, select: { response: true } }))?.response;

    // ── The HTTP half: the dev server, switch off ─────────────────────────────
    const http = async (method: string, url: string, body?: unknown) => {
      try {
        const res = await fetch(`${BASE}${url}`, {
          method,
          headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return res.status;
      } catch {
        return 0;
      }
    };
    const healthy = (await http('GET', `/api/events/${evA.id}/people`)) === 401;
    const hOff = healthy
      ? [
          await http('GET', `/api/p/${kimLinkA}/sessions`),
          await http('PUT', `/api/p/${kimLinkA}/sessions`, { dayId: lunchA.id, coming: false }),
          await http('GET', '/api/p/gtc481-not-a-real-link/sessions'),
          await http('PUT', '/api/p/gtc481-not-a-real-link/sessions', {
            dayId: lunchA.id,
            coming: false,
          }),
        ]
      : [];
    logTest(
      "switch off: GET and PUT /api/p/:token/sessions answer 404 to the guest's own link and to a made-up one, as before the address existed, and nothing is written",
      healthy && hOff.join(',') === '404,404,404,404' && (await footprint()) === atStart,
      healthy
        ? hOff.join(', ')
        : 'the dev server is not healthy on 3000 (start it with npm run dev)'
    );

    // ── The in-process half: switch on, for this process only ─────────────────
    const env = process.env as Record<string, string | undefined>;
    const call = async (method: 'GET' | 'PUT', token: string, body?: unknown, switchOn = true) => {
      if (switchOn) env[SWITCH] = 'on';
      else delete env[SWITCH];
      try {
        // callRoute's type lists no PUT; it calls mod[method] all the same.
        return await callRoute(ROUTE, method as any, `/api/p/${token}/sessions`, { token }, body);
      } catch (e) {
        return { status: -1, json: { threw: (e as Error).message } };
      } finally {
        delete env[SWITCH];
      }
    };
    const say = (dayId: string, coming: boolean, extra: Record<string, unknown> = {}) => ({
      dayId,
      coming,
      ...extra,
    });

    const shut = [
      await call('GET', kimLinkA, undefined, false),
      await call('PUT', kimLinkA, say(lunchA.id, false), false),
    ];
    logTest(
      "switch unset in this process, the guest's own link: GET and PUT 404, nothing written",
      shut.map((r) => r.status).join(',') === '404,404' && (await footprint()) === atStart,
      shut.map((r) => r.status).join(', ')
    );
    const madeUp = [
      await call('GET', 'gtc481-not-a-real-link'),
      await call('PUT', 'gtc481-not-a-real-link', say(lunchA.id, false)),
    ];
    logTest(
      'switch on, a made-up link: GET and PUT 403',
      madeUp.every((r) => r.status === 403),
      madeUp.map((r) => r.status).join(', ')
    );
    const notGuest = [
      await call('GET', kimHostA),
      await call('PUT', kimHostA, say(lunchA.id, false)),
      await call('GET', kimCoordA),
      await call('PUT', kimCoordA, say(lunchA.id, false)),
    ];
    logTest(
      "switch on, Kim's own HOST link and COORDINATOR link on A: GET and PUT 403 (only a guest's link)",
      notGuest.every((r) => r.status === 403),
      notGuest.map((r) => r.status).join(', ')
    );
    const otherEvent = await call('PUT', kimLinkA, say(dayB.id, false));
    logTest(
      `switch on, Kim's link for A with the session of B (Kim is on B too): 400 "${notOnEvent}"`,
      otherEvent.status === 400 && otherEvent.json?.error === notOnEvent,
      `${otherEvent.status} ${JSON.stringify(otherEvent.json)}`
    );
    const ghost = await call('PUT', kimLinkA, say('no-such-session', false));
    logTest(
      `switch on, Kim's link for A with a made-up session: 400 "${notOnEvent}"`,
      ghost.status === 400 && ghost.json?.error === notOnEvent,
      `${ghost.status} ${JSON.stringify(ghost.json)}`
    );
    const noAnswer = await call('PUT', kimLinkA, { dayId: lunchA.id });
    logTest(
      `switch on, Kim's link for A with no answer: 400 "${comingMissing}"`,
      noAnswer.status === 400 && noAnswer.json?.error === comingMissing,
      `${noAnswer.status} ${JSON.stringify(noAnswer.json)}`
    );
    const read = await call('GET', kimLinkA);
    const shown = (read.json?.sessions ?? []).map((s: any) => `${s.id}:${s.coming}`);
    logTest(
      "switch on, Kim's GET on A: A's two sessions only, both coming (Ray's mark on A's dinner is Ray's, not Kim's; B's session is not shown)",
      read.status === 200 &&
        JSON.stringify(shown) === JSON.stringify([`${lunchA.id}:true`, `${dinnerA.id}:true`]),
      `${read.status} ${JSON.stringify(shown)}`
    );
    logTest(
      '  ...CONTROL: no refusal or read above wrote a mark, an answer, a ledger or log line, or a send',
      (await footprint()) === atStart
    );

    const mine = await call(
      'PUT',
      kimLinkA,
      say(lunchA.id, false, { personEventId: rayOnA.id, personId: ray.id })
    );
    const marksNow = await prisma.sessionAbsence.findMany({
      where: { personEventId: { in: [kimOnA.id, kimOnB.id, rayOnA.id] } },
      orderBy: { dayId: 'asc' },
      select: { personEventId: true, dayId: true },
    });
    const logged = await (async () => {
      for (let i = 0; i < 50; i++) {
        if ((await prisma.inviteEvent.count({ where: { personId: kim.id } })) === 1) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    })();
    logTest(
      "switch on, Kim's link for A, not coming to A's lunch, with Ray's place and id in the body: 200, and the one new mark is Kim's own on A's lunch (Ray's only mark is still his own on A's dinner)",
      mine.status === 200 &&
        marksNow.length === 2 &&
        marksNow.some((m) => m.personEventId === kimOnA.id && m.dayId === lunchA.id) &&
        marksNow.some((m) => m.personEventId === rayOnA.id && m.dayId === dinnerA.id) &&
        logged,
      `${mine.status} ${JSON.stringify(marksNow)}`
    );
    const after = [
      await responseOf(kimLunch.id),
      await responseOf(rayLunch.id),
      await responseOf(kimDinner.id),
      await responseOf(kimWhole.id),
      await responseOf(kimOnBDish.id),
    ];
    logTest(
      "  ...and only Kim's own dish on A's lunch is No: Ray's dish on that session, Kim's on A's dinner, Kim's whole-event dish and Kim's dish on B are unchanged",
      after.join(',') === 'DECLINED,PENDING,PENDING,PENDING,PENDING',
      after.join(', ')
    );
    const beforeLast = await footprint();
    const last = await call('PUT', kimLinkA, say(dinnerA.id, false));
    logTest(
      `switch on, Kim's link for A, not coming to A's dinner, the only session left: 409 "${lastSession}", nothing written`,
      last.status === 409 && last.json?.error === lastSession && (await footprint()) === beforeLast,
      `${last.status} ${JSON.stringify(last.json)}`
    );
    const raysTry = await call('PUT', rayLinkA, say(lunchA.id, true));
    logTest(
      "switch on, Ray's link for A, coming to A's lunch: 200 and nothing written (Ray has no mark there), and Kim's mark on it stays: one guest's link cannot undo another's",
      raysTry.status === 200 && (await footprint()) === beforeLast,
      `${raysTry.status}`
    );
    const back = await call('PUT', kimLinkA, say(lunchA.id, true));
    const kimMarks = await prisma.sessionAbsence.count({ where: { personEventId: kimOnA.id } });
    logTest(
      "  ...CONTROL: Kim's link for A, coming to A's lunch again: 200, Kim's mark gone, Kim's pavlova still No (the address never answers a dish Yes)",
      back.status === 200 && kimMarks === 0 && (await responseOf(kimLunch.id)) === 'DECLINED',
      `${back.status} marks ${kimMarks}`
    );
    logTest(
      '  ...CONTROL: nothing was sent (the OutboundMessage count as found), and the switch is unset again',
      (await prisma.outboundMessage.count()) === outboundAtStart && env[SWITCH] === undefined
    );
  } finally {
    delete process.env[SWITCH];
    await gtc481RemoveOwnRows();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 24: [[GTC-495]] — the host's yes to her own item: the assign route's new PATCH.
//
// The founder's word, 4 Dec 2026 (docs/tickets/GTC-495.md), Zone 6, for this ticket only: "the new
// Suite 24 (about 12 checks, no existing check changed or weakened), the handler count 153 to 154
// with a dated note, and tweaks-guard G19's two fingerprints. Nothing else in Zone 6." R8: "the
// host only, her own item only, after Send only, a yes only; a repeat yes changes nothing."
//
// Over HTTP to the dev server, with real sessions: no session 401; a co-host and a coordinator 403;
// a guest's item, an item nobody holds and another event's item refused; before the send refused;
// anything but a yes refused; each refusal writes nothing. Her yes on her own item after the send
// saves ACCEPTED through the one answer writer, with its one history line; a repeat writes nothing.
// Nothing here sends, queues or mints: the OutboundMessage count and her links are asserted.
//
// Its own fixture: events A (sent) and B (sent) and D (not sent) of its own, each with a team; the
// suite's host (fixtures.user, fixtures.host) as HOST of all three; a co-host and a coordinator of
// A, signed in; a guest on A holding a dish; the host's dishes on A, B and D; one dish on A held by
// nobody. All removed by name at the end, and at the start if a run was cut off.
// ─────────────────────────────────────────────────────────────────────────────

const GTC495_TAG = 'gtc495-sec';
const GTC495_COHOST_EMAIL = 'gtc495-sec-cohost@example.com';
const GTC495_COORD_EMAIL = 'gtc495-sec-coord@example.com';

async function gtc495RemoveOwnRows() {
  await prisma.item.deleteMany({ where: { name: { startsWith: GTC495_TAG } } });
  const events = await prisma.event.findMany({
    where: { name: { startsWith: GTC495_TAG } },
    select: { id: true },
  });
  if (events.length > 0) {
    const ids = events.map((e) => e.id);
    await prisma.auditEntry.deleteMany({ where: { eventId: { in: ids } } });
    await prisma.event.deleteMany({ where: { id: { in: ids } } });
  }
  const people = await prisma.person.findMany({
    where: { name: { startsWith: GTC495_TAG } },
    select: { id: true },
  });
  if (people.length > 0) {
    const ids = people.map((p) => p.id);
    await prisma.auditEntry.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.person.deleteMany({ where: { id: { in: ids } } });
  }
  const users = await prisma.user.findMany({
    where: { email: { in: [GTC495_COHOST_EMAIL, GTC495_COORD_EMAIL] } },
    select: { id: true },
  });
  if (users.length > 0) {
    const ids = users.map((u) => u.id);
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.eventRole.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
}

async function testSuite24_HostsOwnYes(fixtures: Fixtures) {
  logSection(
    "Test Suite 24: GTC-495 — the host's yes to her own item: host only, her own, after the send, a yes only"
  );

  const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
  const HOST_COOKIE = fixtures.user.sessionCookie;
  const notYours = 'That item isn’t yours to answer.';
  const notYet = 'You can answer your own items once the invitations have gone.';
  const yesOnly = 'Only a yes can be saved here.';

  await gtc495RemoveOwnRows();
  try {
    // ── The fixture ──────────────────────────────────────────────────────────
    const ON = new Date('2026-12-25T00:00:00.000Z');
    const SENT = new Date(Date.now() - 3 * 86_400_000);
    const makeEvent = async (label: string, sentAt: Date | null) => {
      const ev = await prisma.event.create({
        data: {
          name: `${GTC495_TAG} event ${label}`,
          startDate: ON,
          endDate: new Date('2026-12-26T00:00:00.000Z'),
          status: sentAt ? 'CONFIRMING' : 'DRAFT',
          sentAt,
          hostId: fixtures.host.id,
        },
      });
      await prisma.eventRole.create({
        data: { userId: fixtures.user.id, eventId: ev.id, role: 'HOST' },
      });
      const team = await prisma.team.create({
        data: { name: `${GTC495_TAG} ${label}`, eventId: ev.id },
      });
      await prisma.personEvent.create({
        data: { personId: fixtures.host.id, eventId: ev.id, role: 'HOST' },
      });
      return { ev, team };
    };
    const { ev: evA, team: teamA } = await makeEvent('A', SENT);
    const { ev: evB, team: teamB } = await makeEvent('B', SENT);
    const { ev: evD, team: teamD } = await makeEvent('D', null);
    const guest = await prisma.person.create({ data: { name: `${GTC495_TAG} Ana` } });
    await prisma.personEvent.create({
      data: { personId: guest.id, eventId: evA.id, teamId: teamA.id, role: 'PARTICIPANT' },
    });
    const dish = async (teamId: string, personId: string | null, label: string) => {
      const item = await prisma.item.create({
        data: {
          name: `${GTC495_TAG} ${label}`,
          teamId,
          status: personId ? 'ASSIGNED' : 'UNASSIGNED',
        },
      });
      const assignment = personId
        ? await prisma.assignment.create({
            data: { itemId: item.id, personId, response: 'PENDING' },
          })
        : null;
      return { item, assignment };
    };
    const hersA = await dish(teamA.id, fixtures.host.id, 'ham');
    const hersB = await dish(teamB.id, fixtures.host.id, 'pavlova');
    const hersD = await dish(teamD.id, fixtures.host.id, 'cake');
    const anasA = await dish(teamA.id, guest.id, 'bread');
    const nobodysA = await dish(teamA.id, null, 'salad');

    const signedIn = async (email: string, role: 'COHOST' | 'COORDINATOR') => {
      const user = await prisma.user.create({ data: { email } });
      const token = randomBytes(32).toString('hex');
      await prisma.session.create({
        data: { userId: user.id, token, expiresAt: new Date(Date.now() + 3_600_000) },
      });
      await prisma.eventRole.create({ data: { userId: user.id, eventId: evA.id, role } });
      return `session=${token}`;
    };
    const COHOST_COOKIE = await signedIn(GTC495_COHOST_EMAIL, 'COHOST');
    const COORD_COOKIE = await signedIn(GTC495_COORD_EMAIL, 'COORDINATOR');

    const allDishes = [hersA, hersB, hersD, anasA].map((d) => d.assignment!.id);
    /** What any of these calls could have written: answers, history, the log, a send, a link. */
    const footprint = async () =>
      JSON.stringify([
        await prisma.assignment.findMany({
          where: { id: { in: allDishes } },
          orderBy: { id: 'asc' },
          select: { id: true, response: true },
        }),
        await prisma.assignment.count({ where: { itemId: nobodysA.item.id } }),
        await prisma.auditEntry.count({ where: { eventId: { in: [evA.id, evB.id, evD.id] } } }),
        await prisma.outboundMessage.count(),
        await prisma.accessToken.count({ where: { personId: fixtures.host.id } }),
      ]);
    const atStart = await footprint();

    const http = async (url: string, cookie: string | null, body: unknown) => {
      try {
        const res = await fetch(`${BASE}${url}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
          body: JSON.stringify(body),
        });
        let error: string | null = null;
        try {
          error = ((await res.json()) as { error?: string })?.error ?? null;
        } catch {
          error = null;
        }
        return { status: res.status, error };
      } catch {
        return { status: 0, error: null };
      }
    };
    const url = (eventId: string, itemId: string) =>
      `/api/events/${eventId}/items/${itemId}/assign`;
    const YES = { response: 'ACCEPTED' };

    let healthy = false;
    try {
      healthy = (await fetch(`${BASE}/api/events/${evA.id}/people`)).status === 401;
    } catch {
      healthy = false;
    }
    logTest(
      `dev server healthy on ${BASE} — a guarded sibling answers 401, not 500 or ECONNREFUSED`,
      healthy,
      'start it with npm run dev'
    );

    const anon = await http(url(evA.id, hersA.item.id), null, YES);
    logTest(
      'PATCH /api/events/:id/items/:itemId/assign with no session answers 401 and writes nothing',
      anon.status === 401 && (await footprint()) === atStart,
      `status ${anon.status}`
    );
    const cohost = await http(url(evA.id, hersA.item.id), COHOST_COOKIE, YES);
    logTest(
      "a co-host of the event cannot press the host's yes: 403, nothing written (R2)",
      cohost.status === 403 && (await footprint()) === atStart,
      `status ${cohost.status}`
    );
    const coord = await http(url(evA.id, hersA.item.id), COORD_COOKIE, YES);
    logTest(
      "a coordinator of the event cannot press the host's yes: 403, nothing written",
      coord.status === 403 && (await footprint()) === atStart,
      `status ${coord.status}`
    );
    const guestsDish = await http(url(evA.id, anasA.item.id), HOST_COOKIE, YES);
    logTest(
      "the host cannot answer a guest's item: 403 with W10, the guest's answer unchanged",
      guestsDish.status === 403 && guestsDish.error === notYours && (await footprint()) === atStart,
      `status ${guestsDish.status}`
    );
    const nobodys = await http(url(evA.id, nobodysA.item.id), HOST_COOKIE, YES);
    logTest(
      'an item nobody holds cannot be answered: 403 with W10, and nobody is assigned to it',
      nobodys.status === 403 && nobodys.error === notYours && (await footprint()) === atStart,
      `status ${nobodys.status}`
    );
    const otherEvent = await http(url(evA.id, hersB.item.id), HOST_COOKIE, YES);
    logTest(
      "event A's address with event B's item (her own) is refused: 400, nothing written",
      otherEvent.status === 400 && (await footprint()) === atStart,
      `status ${otherEvent.status}`
    );
    const early = await http(url(evD.id, hersD.item.id), HOST_COOKIE, YES);
    logTest(
      'before the send her yes is refused: 409 with W11, nothing written (R1)',
      early.status === 409 && early.error === notYet && (await footprint()) === atStart,
      `status ${early.status}`
    );
    const answers = [
      await http(url(evA.id, hersA.item.id), HOST_COOKIE, { response: 'DECLINED' }),
      await http(url(evA.id, hersA.item.id), HOST_COOKIE, { response: 'MAYBE' }),
      await http(url(evA.id, hersA.item.id), HOST_COOKIE, { response: 'PENDING' }),
      await http(url(evA.id, hersA.item.id), HOST_COOKIE, {}),
    ];
    logTest(
      'anything but a yes is refused: No, Maybe, Pending and no answer each 400 with W12, nothing written',
      answers.every((a) => a.status === 400 && a.error === yesOnly) &&
        (await footprint()) === atStart,
      answers.map((a) => a.status).join(', ')
    );
    const yes = await http(url(evA.id, hersA.item.id), HOST_COOKIE, YES);
    const saved = await prisma.assignment.findUnique({ where: { id: hersA.assignment!.id } });
    const lines = await prisma.auditEntry.findMany({
      where: { eventId: evA.id, actionType: 'ACCEPT_ASSIGNMENT', targetId: hersA.assignment!.id },
    });
    logTest(
      'her yes on her own item after the send: 200, ACCEPTED, one history line by her, and nothing else changed',
      yes.status === 200 &&
        saved?.response === 'ACCEPTED' &&
        lines.length === 1 &&
        lines[0].actorId === fixtures.host.id &&
        (await prisma.assignment.findUnique({ where: { id: anasA.assignment!.id } }))?.response ===
          'PENDING',
      `status ${yes.status}`
    );
    const afterYes = await footprint();
    const again = await http(url(evA.id, hersA.item.id), HOST_COOKIE, YES);
    logTest(
      'a repeat yes changes nothing: 200, and no second history line',
      again.status === 200 && (await footprint()) === afterYes,
      `status ${again.status}`
    );
    logTest(
      'nothing was sent, queued or minted: the OutboundMessage count and her links are as at the start',
      JSON.parse(afterYes)[3] === JSON.parse(atStart)[3] &&
        JSON.parse(afterYes)[4] === JSON.parse(atStart)[4]
    );
    const routeSrc = readRoute('src/app/api/events/[id]/items/[itemId]/assign/route.ts');
    logTest(
      "the PATCH is guarded by requireEventRole(eventId, ['HOST']) and writes through recordAssignmentAnswer",
      /export async function PATCH[\s\S]*requireEventRole\(eventId, \['HOST'\]\)[\s\S]*recordAssignmentAnswer\(/.test(
        routeSrc
      )
    );
  } finally {
    await gtc495RemoveOwnRows();
  }
}

async function main() {
  console.log(`${BOLD}${YELLOW}=== Security Validation Test Suite ===${RESET}\n`);
  console.log('Contract under test:');
  console.log('1. Authentication and token scoping on every protected route');
  console.log('2. The send-lock: post-send mutations are ALLOWED, never hard-blocked');
  console.log('3. Zone-7 (SMS opt-out) machinery survives the nudge-predicate inversion\n');

  try {
    console.log(`${YELLOW}Rebuilding fixtures...${RESET}`);
    await cleanup();
    const fixtures = await generateFixtures();

    await testSuite1_AuthGuards();
    await testSuite2_DatabaseIntegrity();
    await testSuite3_LifecyclePredicates(fixtures);
    await testSuite4_TokenAuth(fixtures);
    await testSuite5_SendLock(fixtures);
    await testSuite6_CoordinatorAuthority(fixtures);
    await testSuite7_NoUndoPostSend(fixtures);
    await testSuite8_NudgePredicateAndOptOut(fixtures);
    await testSuite9_FrozenResidue();
    await testSuite10_EventReadAuth(fixtures);
    await testSuite11_DemoSessionScope(fixtures);
    await testSuite12_CronSecretFailsClosed(fixtures);
    await testSuite13_EventListSelect(fixtures);
    await testSuite14_PaymentIsNotIdentity();
    await testSuite15_TnzWebhookFailsClosed();
    await testSuite16_ItemEditStaysInItsEvent(fixtures);
    await testSuite17_PersonRoutesStayInTheirEvent(fixtures);
    await testSuite18_LinkRoutesStayInTheirEvent(fixtures);
    await testSuite19_AnswerAndDayStayInTheirEvent(fixtures);
    await testSuite20_OneAccountPerAddress();
    await testSuite21_SessionRoutesStayInTheirEvent(fixtures);
    await testSuite22_WhoComesStaysInItsEvent(fixtures);
    await testSuite23_GuestSessionsStayTheGuests(fixtures);
    await testSuite24_HostsOwnYes(fixtures);

    console.log(`\n${BOLD}${YELLOW}=== Test Summary ===${RESET}`);
    console.log(`Total tests: ${testsRun}`);
    console.log(`${GREEN}Passed: ${testsPassed}${RESET}`);
    console.log(`${RED}Failed: ${testsFailed}${RESET}`);

    if (testsFailed === 0) {
      console.log(`\n${GREEN}${BOLD}✓ All security tests passed!${RESET}`);
      await prisma.$disconnect();
      process.exit(0);
    } else {
      console.log(`\n${RED}${BOLD}✗ Some security tests failed${RESET}`);
      await prisma.$disconnect();
      process.exit(1);
    }
  } catch (error: any) {
    console.error(`\n${RED}${BOLD}Fatal error:${RESET}`, error.message);
    console.error(error.stack);
    await prisma.$disconnect();
    process.exit(1);
  }
}

main();
