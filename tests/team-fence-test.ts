/**
 * [[GTC-492]] — A GUEST'S TEAM NEVER STOPS THE HOST OR A CO-HOST GIVING THEM A DISH.
 *
 * Found on production, 29 Nov 2026: in "Who's on what" the founder picked a guest on the Sides &
 * Salads team and tapped a dish in Entree & Starters; the screen said "That didn't save. Try
 * again." every time. Every guest on that event was on a team (Auto-Assign's even spread fits),
 * and `mayHoldRow` (src/lib/assignment/same-team.ts) fenced a guest on a team to that team's
 * section whoever placed them. The founder's rulings, verbatim: "That's a bug we need to fix. Take
 * the teams out of it all together" (12:13), then "A" (12:15): the fence only. On the plan (about
 * 12:55): "All as recommended (Recommended)", so coordinators stay as they are (Q1) and the proof
 * is this one suite (Q4). docs/tickets/GTC-492.md holds them all.
 *
 *   A  the rule as a pure function: who may hold which row, placed by whom
 *   B  an event already in this state, spread by the REAL Auto-Assign route over HTTP
 *   C  the host and a co-host over HTTP: give, move, share, a child with a job, the history
 *   D  coordinators unchanged: a coordinator session on the host's routes, and the coordinator link
 *   E  the board's reassign picker on the event's own board read, and the route agreeing with it
 *   F  no stored data changed, after the send the why is kept, and nothing is sent
 *   G  the files: only the rule file changed in src, and only by its one condition and notes
 *
 * Needs the dev server on localhost:3000 (layers B to E). Every row it makes is made here and is
 * removed by id in `finally`. The provider trap is installed, and nothing here names a sender.
 *
 * Run: npm run test:team-fence
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { prisma } from '../src/lib/prisma';
import { installProviderTrap, trapCount } from './helpers/provider-trap';

const ROOT = process.cwd();
const BASE = process.env.SECURITY_TEST_BASE_URL ?? 'http://localhost:3000';
const TAG = `GTC492-${Date.now()}`;
const DAY = 24 * 60 * 60 * 1000;
/** origin/main when GTC-492 began: the merge of pull request #132 (the GTC-487 and GTC-488 close). */
const GTC492_BASE = 'd89f5db';
/**
 * ⚠ [[GTC-494]] (3 Dec 2026, the founder's word: "yes to the others", option A for the older
 * checks: each allows this ticket's files by exact path, every other file guarded as now). Layer G
 * reads the working folder against d89f5db. GTC-494 changes the outbound-dispatch cron route (a
 * run fails when it opens a delivery-check episode), shares the TNZ alert's one send to the
 * founder, adds the failed-delivery alert's module under src/lib/email-delivery, adds the
 * DeliveryCheckAlert table (its model in the schema and its one migration), and adds its own test
 * script after this suite's line, all on purpose. G1, G4, G5 and G6 name those files out by exact
 * path, and each must be unchanged from d89f5db to 623119f (GTC-494's base, main with this ticket
 * merged). G7 allows exactly GTC-494's one script line and the comma it gives this suite's line.
 * Every other file and line still reads the working folder.
 */
const GTC494_AT = '623119f';
const GTC494_FILES = [
  'prisma/schema.prisma',
  'prisma/migrations/20261203010034_gtc494_delivery_check_alert/migration.sql',
  'src/app/api/cron/outbound-dispatch/route.ts',
  'src/lib/email-delivery/delivery-check-alert.ts',
  'src/lib/sms/tnz-account-alert.ts',
];
const GTC494_SCRIPT = '+    "test:delivery-check-alert": "tsx tests/delivery-check-alert-test.ts"';
/**
 * ⚠ [[GTC-495]] (4 Dec 2026, the founder's word before its build commit: "The commit's files:
 * accepted as you list them. List f less strip.ts, plus the eight older test files holding the
 * moved checks, and those moves"; option A, as GTC-494's were).
 * GTC-495 changes nine source files on purpose (the host answers for her own items on the board
 * after the send: the colour rule, the top line, the replay, the board's actions, her room and the
 * key's sixth row, the assign route's new PATCH), and adds its own test script after GTC-494's,
 * which gives GTC-494's line its comma. G1, G4 and G6 name those nine files out by exact path, and
 * each must be unchanged from d89f5db to 38fabf3 (GTC-495's base). G7 allows exactly GTC-495's one
 * script line and the comma it gives GTC-494's. Every other file and line still reads the working
 * folder.
 */
const GTC495_AT = '38fabf3';
const GTC495_FILES = [
  'src/app/api/events/[id]/items/[itemId]/assign/route.ts',
  'src/components/glance/GlanceBoard.tsx',
  'src/components/glance/GlanceLive.tsx',
  'src/components/glance/HostOwnItems.tsx',
  'src/components/glance/own-items.ts',
  'src/lib/glance/actions.ts',
  'src/lib/glance/read.ts',
  'src/lib/glance/replay.ts',
  'src/lib/glance/state.ts',
];
const GTC495_SCRIPT =
  '+    "test:host-own-items": "tsx --tsconfig tests/tsconfig.json tests/host-own-items-test.tsx"';
/**
 * ⚠ [[GTC-496]] (5 Dec 2026, the founder's word: the older checks moved "as at GTC-494: dated
 * notes, nothing weakened"; then "team-fence G7 may move as GTC-494 and GTC-495 moved it: GTC-496's
 * one script line allowed, once, with the comma it gives GTC-495's line. Any other change to
 * package.json still turns G7 red"; then "the four checks I already allowed may name this file as
 * well"). GTC-496 changes the send queue (it loads only the kinds it sends) and the delivery check
 * (its five writes read back only the id), and adds its own test script after GTC-495's, which
 * gives GTC-495's line its comma, all on purpose. G1 and G6 name the two files out by exact path,
 * and both must be unchanged from d89f5db to da20193 (GTC-496's base, main at the merge of pull
 * request #138); G4 and G5 are not moved. G7 allows exactly GTC-496's one script line and the comma
 * it gives GTC-495's. Every other file and line still reads the working folder.
 */
const GTC496_AT = 'da20193';
const GTC496_FILES = ['src/lib/email-delivery/delivery-poll.ts', 'src/lib/press/dispatch.ts'];
const GTC496_SCRIPT =
  '+    "test:queue-kind-guard": "tsx --tsconfig tests/tsconfig.json tests/queue-kind-guard-test.ts"';
const RULE = 'src/lib/assignment/same-team.ts';
const SENTENCE = 'Person must be in the same team as the item';

const realFetch = globalThis.fetch;

let passed = 0;
let failed = 0;
const red: string[] = [];
function assert(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`\x1b[32m✓\x1b[0m ${label}`);
    passed++;
  } else {
    console.error(`\x1b[31m✗\x1b[0m ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
    red.push(label);
  }
}
function section(title: string) {
  console.log(`\n\x1b[1m\x1b[33m${title}\x1b[0m`);
}
function ok(fn: () => boolean): boolean {
  try {
    return fn();
  } catch {
    return false;
  }
}
function read(rel: string): string {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
}
const git = (args: string[]) =>
  spawnSync('git', ['--literal-pathspecs', ...args], { cwd: ROOT, encoding: 'utf8' });
const lines = (s: string | null | undefined) => (s ?? '').split('\n').filter((l) => l !== '');

async function main() {
  const createdEventIds: string[] = [];
  const createdPersonIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    const R = await import('../src/lib/assignment/same-team');

    // ══ LAYER A — the rule, pure ═══════════════════════════════════════════════════════
    section('Layer A — who may hold which row, placed by whom (pure)');
    const HOST = 'the-host';
    const onX = { personId: 'g-x', role: 'PARTICIPANT', teamId: 'team-x' };
    const onY = { personId: 'g-y', role: 'PARTICIPANT', teamId: 'team-y' };
    const coordOnY = { personId: 'c-y', role: 'COORDINATOR', teamId: 'team-y' };
    const noTeam = { personId: 'g-0', role: 'PARTICIPANT', teamId: null };
    const hostRow = { personId: HOST, role: 'HOST', teamId: null };
    const dishX = { kind: 'ITEM', teamId: 'team-x' };
    const jobT = { kind: 'TASK', teamId: 'team-jobs' };

    assert(
      'A1 GTC-492: the host may give a guest on one team a dish on another team',
      R.mayHoldRow(onY, dishX, 'HOST', HOST) === true
    );
    assert('A2 GTC-492: and so may a co-host', R.mayHoldRow(onY, dishX, 'COHOST', HOST) === true);
    assert(
      'A3 GTC-492: a person who coordinates another team is a guest to the host: she may give them the dish',
      R.mayHoldRow(coordOnY, dishX, 'HOST', HOST) === true
    );
    assert(
      "A4 CONTROL: a guest on the dish's own team, placed by the host (unchanged)",
      R.mayHoldRow(onX, dishX, 'HOST', HOST) === true
    );
    assert(
      'A5 CONTROL: a guest on no team, placed by the host (GTC-355 Q1, unchanged)',
      R.mayHoldRow(noTeam, dishX, 'HOST', HOST) === true
    );
    assert(
      'A6 CONTROL: the host picking for herself, and a co-host picking her (GTC-256, unchanged)',
      R.mayHoldRow(hostRow, dishX, 'HOST', HOST) === true &&
        R.mayHoldRow(hostRow, dishX, 'COHOST', HOST) === true
    );
    assert(
      'A7 Q1: a coordinator still may not place a guest on another team (unchanged)',
      R.mayHoldRow(onY, dishX, 'COORDINATOR', HOST) === false
    );
    assert(
      "A8 Q1: a coordinator may place a guest on the dish's own team (unchanged)",
      R.mayHoldRow(onX, dishX, 'COORDINATOR', HOST) === true
    );
    assert(
      'A9 Q1: a coordinator may not place a guest on no team, nor the host (unchanged)',
      R.mayHoldRow(noTeam, dishX, 'COORDINATOR', HOST) === false &&
        R.mayHoldRow(hostRow, dishX, 'COORDINATOR', HOST) === false
    );
    assert(
      'A10 CONTROL: a job is open to everyone, whoever places them (GTC-171, unchanged)',
      ['HOST', 'COHOST', 'COORDINATOR'].every(
        (role) => R.mayHoldRow(onY, jobT, role, HOST) === true
      )
    );
    assert(
      'A11 CONTROL: the opening is host authority by name: any other actor role still meets the fence',
      R.mayHoldRow(onY, dishX, 'GUEST', HOST) === false &&
        R.mayHoldRow(onY, dishX, '', HOST) === false
    );
    assert(
      'A12 CONTROL: the refusal is worded as before, and isHostSelfPick answers as before',
      R.SAME_TEAM_ERROR === SENTENCE &&
        R.isHostSelfPick(onY, 'HOST', HOST) === false &&
        R.isHostSelfPick(hostRow, 'COORDINATOR', HOST) === false &&
        R.isHostSelfPick(hostRow, 'COHOST', HOST) === true
    );

    // ══ The fixture ═════════════════════════════════════════════════════════════════
    installProviderTrap();
    const trapBefore = trapCount();
    const now = new Date();

    const mkUser = async (who: string) => {
      const u = await prisma.user.create({ data: { email: `${TAG}-${who}@example.com` } });
      createdUserIds.push(u.id);
      return u;
    };
    const hostUser = await mkUser('host');
    const cohostUser = await mkUser('cohost');
    const coordUser = await mkUser('coord');
    const mkSession = async (userId: string) => {
      const token = randomBytes(24).toString('hex');
      await prisma.session.create({
        data: { userId, token, expiresAt: new Date(now.getTime() + DAY) },
      });
      return { Cookie: `session=${token}`, 'Content-Type': 'application/json' };
    };
    const COOKIE = await mkSession(hostUser.id);
    const COOKIE_COHOST = await mkSession(cohostUser.id);
    const COOKIE_COORD = await mkSession(coordUser.id);

    const mkPerson = async (name: string, userId?: string) => {
      const p = await prisma.person.create({
        data: {
          name: `${TAG} ${name}`,
          email: `${TAG}-${name.toLowerCase()}@example.com`,
          ...(userId ? { userId } : {}),
        },
      });
      createdPersonIds.push(p.id);
      return p;
    };
    const host = await mkPerson('Host', hostUser.id);
    const cohost = await mkPerson('Cohost', cohostUser.id);
    const coordinatorPerson = await mkPerson('Coord', coordUser.id);

    const ev = await prisma.event.create({
      data: {
        name: `${TAG} teams`,
        startDate: new Date(now.getTime() + 30 * DAY),
        endDate: new Date(now.getTime() + 30 * DAY + 6 * 60 * 60 * 1000),
        hostId: host.id,
        coHostId: cohost.id,
        status: 'DRAFT',
      },
    });
    createdEventIds.push(ev.id);
    await prisma.eventRole.create({ data: { userId: hostUser.id, eventId: ev.id, role: 'HOST' } });
    await prisma.eventRole.create({
      data: { userId: cohostUser.id, eventId: ev.id, role: 'COHOST' },
    });
    // A coordinator event role, made by hand as test:share-a-dish makes one: nothing in the app
    // writes one (GTC-492 C3), so this is the only way to ask the host's routes as a coordinator.
    await prisma.eventRole.create({
      data: { userId: coordUser.id, eventId: ev.id, role: 'COORDINATOR' },
    });

    const team = (name: string) =>
      prisma.team.create({ data: { eventId: ev.id, name: `${TAG} ${name}`, source: 'GENERATED' } });
    const entree = await team('Entree & Starters');
    const mains = await team('Mains');
    const sides = await team('Sides & Salads');
    const jobs = await team('Set up');
    const FOOD = [entree.id, mains.id, sides.id];

    const hostHh = await prisma.household.create({ data: { eventId: ev.id } });
    const guestHh = await prisma.household.create({ data: { eventId: ev.id } });
    const member = async (
      personId: string,
      householdId: string,
      over: Record<string, unknown> = {}
    ) =>
      prisma.personEvent.create({
        data: {
          personId,
          eventId: ev.id,
          role: 'PARTICIPANT',
          householdId,
          householdRole: 'GUEST',
          teamId: null,
          ...over,
        } as any,
      });
    await member(host.id, hostHh.id, { role: 'HOST', householdRole: 'PRIMARY_CONTACT' });
    await member(cohost.id, hostHh.id, { role: 'HOST', householdRole: 'PARTNER' });
    await member(coordinatorPerson.id, guestHh.id, { householdRole: 'PRIMARY_CONTACT' });
    const guests: { id: string; name: string }[] = [{ id: coordinatorPerson.id, name: '' }];
    for (const name of ['Ari', 'Bea', 'Cal', 'Dee', 'Eli']) {
      const p = await mkPerson(name);
      await member(p.id, guestHh.id);
      guests.push({ id: p.id, name: p.name });
    }
    const kid = await mkPerson('Kid');
    await member(kid.id, guestHh.id, { householdRole: 'CHILD', isYoungPerson: true });
    guests.push({ id: kid.id, name: kid.name });
    guests[0].name = coordinatorPerson.name;

    let order = 0;
    const dish = async (teamId: string, name: string, holder?: string) => {
      order++;
      const it = await prisma.item.create({
        data: {
          teamId,
          name: `${TAG} ${name}`,
          kind: 'ITEM',
          source: 'GENERATED',
          displayOrder: order,
        },
      });
      if (holder) {
        await prisma.assignment.create({ data: { itemId: it.id, personId: holder } });
        await prisma.item.update({ where: { id: it.id }, data: { status: 'ASSIGNED' } });
      }
      return it;
    };
    // Each food section needs a dish before Auto-Assign will place anyone there (GTC-171).
    const platter = await dish(entree.id, 'Antipasto platter');
    await dish(mains.id, 'Roast lamb');
    await dish(sides.id, 'Potato salad');
    await prisma.item.create({
      data: { teamId: jobs.id, name: `${TAG} Put out chairs`, kind: 'TASK', source: 'GENERATED' },
    });

    async function call(method: string, rel: string, body?: unknown, headers = COOKIE) {
      const res = await realFetch(`${BASE}${rel}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      let json: any = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      return { status: res.status, json };
    }
    const assignPath = (itemId: string) => `/api/events/${ev.id}/items/${itemId}/assign`;
    const sharePath = (itemId: string) => `/api/events/${ev.id}/items/${itemId}/share`;
    const holderOf = async (itemId: string) =>
      (await prisma.assignment.findUnique({ where: { itemId } }))?.personId ?? null;

    // ══ LAYER B — an event already in this state ════════════════════════════════════
    section('Layer B — the guests spread onto teams by the real Auto-Assign route');
    const unauth = await call('POST', assignPath(platter.id), { personId: guests[1].id }, {
      'Content-Type': 'application/json',
    } as any).catch(() => ({ status: 0, json: null }));
    assert(
      'B0 the dev server is healthy: the assign route answers 401 with no sign-in',
      unauth.status === 401,
      `status ${unauth.status}`
    );
    const spread = await call('POST', `/api/events/${ev.id}/people/auto-assign`, {});
    assert(
      'B1 Auto-Assign answers 200, as the button on the old dashboard does',
      spread.status === 200 && spread.json?.success !== false,
      `status ${spread.status} ${spread.json?.error ?? ''}`
    );
    const after = await prisma.personEvent.findMany({
      where: { eventId: ev.id },
      select: { personId: true, role: true, teamId: true },
      orderBy: { personId: 'asc' },
    });
    const teamOf = new Map(after.map((m) => [m.personId, m.teamId]));
    assert(
      'B2 every guest (the child and the coordinator among them) is now on a food team; the host and co-host on none',
      guests.every((g) => FOOD.includes(teamOf.get(g.id) ?? '')) &&
        teamOf.get(host.id) === null &&
        teamOf.get(cohost.id) === null,
      JSON.stringify(after.map((m) => [m.role, m.teamId ? 'team' : 'none']))
    );
    const sizes = FOOD.map((t) => guests.filter((g) => teamOf.get(g.id) === t).length).sort();
    assert(
      'B3 the even spread: two or three guests a section, seven in all',
      JSON.stringify(sizes) === JSON.stringify([2, 2, 3]),
      JSON.stringify(sizes)
    );
    assert(
      'B4 nobody holds a dish yet',
      (await prisma.assignment.count({ where: { item: { team: { eventId: ev.id } } } })) === 0
    );
    // The snapshot F1 and F2 compare with: every membership's team and role, and the teams.
    const snapMembers = JSON.stringify(after);
    const snapTeams = JSON.stringify(
      await prisma.team.findMany({
        where: { eventId: ev.id },
        select: { id: true, name: true, coordinatorId: true },
        orderBy: { id: 'asc' },
      })
    );
    const on = (teamId: string) => guests.filter((g) => teamOf.get(g.id) === teamId);
    const notOn = (teamId: string) => guests.filter((g) => (teamOf.get(g.id) ?? '') !== teamId);
    const sidesGuest =
      on(sides.id).find((g) => g.id !== kid.id && g.id !== coordinatorPerson.id) ?? on(sides.id)[0];

    // ══ LAYER C — the host and a co-host ════════════════════════════════════════════
    section('Layer C — the host and a co-host give dishes across sections, over HTTP');
    const c1 = await call('POST', assignPath(platter.id), { personId: sidesGuest.id });
    assert(
      'C1 THE BUG: the host gives a guest on the Sides & Salads team the Entree platter: 200, and the guest holds it',
      c1.status === 200 && (await holderOf(platter.id)) === sidesGuest.id,
      `status ${c1.status} ${c1.json?.error ?? ''}`
    );
    const created = await prisma.auditEntry.findFirst({
      where: { eventId: ev.id, targetType: 'Assignment', actionType: 'CREATE_ASSIGNMENT' },
      orderBy: { sequence: 'desc' },
    });
    assert(
      'C2 the history records the give, with the guest named and the host as the one who gave it',
      ok(
        () =>
          (created?.after as any)?.personId === sidesGuest.id &&
          (created?.after as any)?.personName === sidesGuest.name &&
          created?.actorKind === 'HOST'
      )
    );

    const mainsGuest = on(mains.id).find((g) => g.id !== kid.id) ?? on(mains.id)[0];
    const entreeGuest = on(entree.id).find((g) => g.id !== kid.id) ?? on(entree.id)[0];
    const moveDish = await dish(mains.id, 'Roast potatoes', mainsGuest.id);
    const c3 = await call('POST', assignPath(moveDish.id), { personId: entreeGuest.id });
    assert(
      'C3 the host moves a Mains dish from a Mains guest to an Entree guest: 200',
      c3.status === 200 && (await holderOf(moveDish.id)) === entreeGuest.id,
      `status ${c3.status} ${c3.json?.error ?? ''}`
    );
    const moved = await prisma.auditEntry.findFirst({
      where: { eventId: ev.id, targetType: 'Assignment', actionType: 'MOVE_ASSIGNMENT' },
      orderBy: { sequence: 'desc' },
    });
    assert(
      'C4 the history records the move, from the one guest to the other',
      ok(
        () =>
          (moved?.before as any)?.personId === mainsGuest.id &&
          (moved?.after as any)?.personId === entreeGuest.id
      )
    );

    const cohostDish = await dish(sides.id, 'Coleslaw');
    const c5 = await call(
      'POST',
      assignPath(cohostDish.id),
      { personId: mainsGuest.id },
      COOKIE_COHOST
    );
    const cohostEntry = await prisma.auditEntry.findFirst({
      where: { eventId: ev.id, targetType: 'Assignment', actionType: 'CREATE_ASSIGNMENT' },
      orderBy: { sequence: 'desc' },
    });
    assert(
      'C5 a co-host gives a Mains guest a Sides dish: 200, and the history names a co-host',
      c5.status === 200 &&
        (await holderOf(cohostDish.id)) === mainsGuest.id &&
        cohostEntry?.actorKind === 'COHOST',
      `status ${c5.status} ${c5.json?.error ?? ''}`
    );

    const kidTeam = teamOf.get(kid.id) as string;
    const kidOther = FOOD.find((t) => t !== kidTeam) as string;
    const kidDish = await dish(kidOther, 'Bread rolls');
    const c6 = await call('POST', assignPath(kidDish.id), { personId: kid.id });
    assert(
      "C6 a child with a job, on one team, given another section's dish by the host: 200 (GTC-207: no child gate)",
      c6.status === 200 && (await holderOf(kidDish.id)) === kid.id,
      `status ${c6.status} ${c6.json?.error ?? ''}`
    );

    const ownDish = await dish(sides.id, 'Green salad');
    const c7 = await call('POST', assignPath(ownDish.id), { personId: sidesGuest.id });
    assert(
      "C7 CONTROL: a guest given their own team's dish: 200, as before",
      c7.status === 200 && (await holderOf(ownDish.id)) === sidesGuest.id,
      `status ${c7.status}`
    );

    const shareDishRow = await dish(entree.id, 'Dip', entreeGuest.id);
    const sharer = notOn(entree.id).find((g) => g.id !== kid.id) as { id: string; name: string };
    const c8 = await call('POST', sharePath(shareDishRow.id), { personId: sharer.id });
    const copyId: string | null = c8.json?.copyItemId ?? null;
    const copy = copyId
      ? await prisma.item.findUnique({ where: { id: copyId }, include: { assignment: true } })
      : null;
    assert(
      "C8 the host shares an Entree dish with a guest on another team: 200; the copy sits in the dish's own section, held by that guest",
      c8.status === 200 &&
        copy !== null &&
        copy.teamId === entree.id &&
        copy.assignment?.personId === sharer.id &&
        (await holderOf(shareDishRow.id)) === entreeGuest.id,
      `status ${c8.status} ${c8.json?.error ?? ''}`
    );

    // ══ LAYER D — coordinators unchanged ═══════════════════════════════════════════
    section('Layer D — coordinators, unchanged (Q1)');
    const coordDish = await dish(entree.id, 'Olives');
    const d1 = await call(
      'POST',
      assignPath(coordDish.id),
      { personId: sidesGuest.id },
      COOKIE_COORD
    );
    assert(
      "D1 a coordinator's session on the host's assign route, a guest on another team: 400 and the sentence",
      d1.status === 400 && d1.json?.error === SENTENCE,
      `status ${d1.status} ${d1.json?.error ?? ''}`
    );
    assert(
      'D2 and that refusal wrote nothing: the dish has no holder',
      (await holderOf(coordDish.id)) === null
    );
    const coordShare = await dish(entree.id, 'Crackers', entreeGuest.id);
    const d3 = await call(
      'POST',
      sharePath(coordShare.id),
      { personId: sidesGuest.id },
      COOKIE_COORD
    );
    assert(
      "D3 a coordinator's session on the share route, a guest on another team: 400, code SAME_TEAM",
      d3.status === 400 && d3.json?.code === 'SAME_TEAM',
      `status ${d3.status} ${d3.json?.code ?? ''}`
    );
    const linkTeam = teamOf.get(coordinatorPerson.id) as string;
    const linkToken = randomBytes(24).toString('hex');
    await prisma.accessToken.create({
      data: {
        token: linkToken,
        scope: 'COORDINATOR',
        personId: coordinatorPerson.id,
        eventId: ev.id,
        teamId: linkTeam,
        expiresAt: new Date(now.getTime() + DAY),
      },
    });
    const linkDish = await dish(linkTeam, 'Cheese board');
    const outsider = notOn(linkTeam)[0];
    const insider = on(linkTeam).find((g) => g.id !== coordinatorPerson.id) ?? on(linkTeam)[0];
    const linkPath = `/api/c/${linkToken}/items/${linkDish.id}/assign`;
    const json = { 'Content-Type': 'application/json' } as any;
    const d4 = await call('POST', linkPath, { personId: outsider.id }, json);
    assert(
      "D4 the coordinator's own link: a guest on another team is refused, 400 and the sentence",
      d4.status === 400 && d4.json?.error === SENTENCE && (await holderOf(linkDish.id)) === null,
      `status ${d4.status} ${d4.json?.error ?? ''}`
    );
    const d5 = await call('POST', linkPath, { personId: insider.id }, json);
    assert(
      "D5 CONTROL: the link gives the dish to a guest on the coordinator's own team: 200",
      d5.status === 200 && (await holderOf(linkDish.id)) === insider.id,
      `status ${d5.status} ${d5.json?.error ?? ''}`
    );

    // ══ LAYER E — the board's reassign picker ═══════════════════════════════════════
    section("Layer E — the board's reassign picker, on the event's own board read");
    const G = await import('../src/lib/glance/read');
    const A = await import('../src/lib/glance/actions');
    const glance = await G.readEventGlance(prisma, ev.id, new Date());
    // The pool exactly as GlanceBoard's `assignablePool` builds it (not exported there).
    const pool = [...glance.households.flatMap((h: any) => h.members), ...glance.unhoused].map(
      (p: any) => ({
        personId: p.personId,
        name: p.name,
        role: p.role,
        teamId: p.teamId,
        state: p.state,
      })
    );
    assert(
      'E1 the board lists everyone on the event, each with their team',
      pool.length === guests.length + 2 &&
        guests.every((g) => pool.some((p) => p.personId === g.id && p.teamId === teamOf.get(g.id)))
    );
    const boardDish = await dish(sides.id, 'Pasta salad', sidesGuest.id);
    const exclude = [sidesGuest.id, host.id]; // as PersonSurface passes them: the holder's panel, the host
    const offered = A.reassignCandidates(
      pool,
      { kind: 'ITEM', teamId: sides.id },
      'HOST',
      host.id,
      exclude
    );
    const want = pool
      .filter((p) => !exclude.includes(p.personId))
      .map((p) => p.personId)
      .sort();
    assert(
      'E2 GTC-492: as the host, the picker offers everyone but the holder and the host, whatever their team',
      JSON.stringify(offered.map((p: any) => p.personId).sort()) === JSON.stringify(want),
      `${offered.length} offered of ${want.length}`
    );
    let accepted = 0;
    for (const p of offered) {
      const r = await call('POST', assignPath(boardDish.id), { personId: p.personId });
      if (r.status === 200 && (await holderOf(boardDish.id)) === p.personId) accepted++;
    }
    assert(
      'E3 every name the picker offers the host, the route accepts (the picker offers no name the route refuses)',
      offered.length > 0 && accepted === offered.length,
      `${accepted} of ${offered.length}`
    );
    const coordOffered = A.reassignCandidates(
      pool,
      { kind: 'ITEM', teamId: sides.id },
      'COORDINATOR',
      host.id,
      exclude
    );
    assert(
      "E4 Q1 CONTROL: as a coordinator the picker offers only the dish's own team (unchanged)",
      coordOffered.length > 0 && coordOffered.every((p: any) => p.teamId === sides.id),
      JSON.stringify(coordOffered.map((p: any) => (p.teamId === sides.id ? 'own' : 'other')))
    );

    // ══ LAYER F — no data changed; after the send; nothing sent ═════════════════════
    section('Layer F — no stored data changed, the why after the send, nothing sent');
    const nowMembers = JSON.stringify(
      await prisma.personEvent.findMany({
        where: { eventId: ev.id },
        select: { personId: true, role: true, teamId: true },
        orderBy: { personId: 'asc' },
      })
    );
    assert(
      "F1 after every call above, each membership's team and role are exactly as Auto-Assign left them",
      nowMembers === snapMembers
    );
    const nowTeams = JSON.stringify(
      await prisma.team.findMany({
        where: { eventId: ev.id },
        select: { id: true, name: true, coordinatorId: true },
        orderBy: { id: 'asc' },
      })
    );
    assert('F2 and the teams are exactly as they were', nowTeams === snapTeams);
    await prisma.event.update({
      where: { id: ev.id },
      data: { sentAt: new Date(), status: 'CONFIRMING' },
    });
    const lateDish = await dish(mains.id, 'Pavlova');
    const why = `${TAG} she offered to bring it`;
    const f3 = await call('POST', assignPath(lateDish.id), {
      personId: sidesGuest.id,
      reason: why,
    });
    const lateEntry = await prisma.auditEntry.findFirst({
      where: { eventId: ev.id, targetType: 'Assignment', reason: why },
    });
    assert(
      "F3 after the invitations have gone, the host gives a guest another section's dish with a why: 200, and the history keeps the why",
      f3.status === 200 && (await holderOf(lateDish.id)) === sidesGuest.id && lateEntry !== null,
      `status ${f3.status} ${f3.json?.error ?? ''}`
    );
    const outbound = await prisma.outboundMessage.count({ where: { eventId: ev.id } });
    const invites = await prisma.inviteEvent.count({ where: { eventId: ev.id } });
    assert(
      'F4 nothing left the process, and the event has no OutboundMessage and no InviteEvent',
      trapCount() === trapBefore && trapCount() === 0 && outbound === 0 && invites === 0,
      `trap ${trapCount()}, outbound ${outbound}, invites ${invites}`
    );
  } catch (err) {
    assert('the suite ran to completion', false, String(err));
  } finally {
    for (const eventId of createdEventIds) {
      await prisma.auditEntry.deleteMany({ where: { eventId } }).catch(() => {});
      await prisma.assignment.deleteMany({ where: { item: { team: { eventId } } } });
      await prisma.item.deleteMany({ where: { team: { eventId } } });
      await prisma.accessToken.deleteMany({ where: { eventId } });
      await prisma.personEvent.deleteMany({ where: { eventId } });
      await prisma.team.deleteMany({ where: { eventId } });
      await prisma.household.deleteMany({ where: { eventId } });
      await prisma.eventRole.deleteMany({ where: { eventId } });
      await prisma.event.delete({ where: { id: eventId } }).catch(() => {});
    }
    if (createdPersonIds.length) {
      await prisma.person.deleteMany({ where: { id: { in: createdPersonIds } } });
    }
    if (createdUserIds.length) {
      await prisma.person.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.session.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  }

  // ══ LAYER G — the files ═════════════════════════════════════════════════════════
  section('Layer G — the files, against main as this ticket began (d89f5db)');
  const baseOk = git(['cat-file', '-e', `${GTC492_BASE}^{commit}`]).status === 0;
  // [[GTC-494]]: its files named out by exact path, each unchanged from d89f5db to 623119f; see the
  // note at GTC494_AT.
  const gtc494Ok =
    git(['cat-file', '-e', `${GTC494_AT}^{commit}`]).status === 0 &&
    git(['diff', '--quiet', GTC492_BASE, GTC494_AT, '--', ...GTC494_FILES]).status === 0;
  // [[GTC-495]]: its nine files named out the same way, each unchanged d89f5db to 38fabf3.
  const gtc495Ok =
    git(['cat-file', '-e', `${GTC495_AT}^{commit}`]).status === 0 &&
    git(['diff', '--quiet', GTC492_BASE, GTC495_AT, '--', ...GTC495_FILES]).status === 0;
  const notGtc494 = (f: string) => !GTC494_FILES.includes(f) && !GTC495_FILES.includes(f);
  /** True when nothing under `paths` differs from d89f5db in the working folder, GTC-494's files aside. */
  const quietButGtc494 = (paths: string[]) => {
    const r = git(['diff', '--name-only', GTC492_BASE, '--', ...paths]);
    return r.status === 0 && lines(r.stdout).filter(notGtc494).length === 0;
  };
  const changedSrc = lines(git(['diff', '--name-only', GTC492_BASE, '--', 'src']).stdout).filter(
    notGtc494
  );
  const looseSrc = lines(git(['ls-files', '--others', '--exclude-standard', 'src']).stdout);
  // [[GTC-496]]: its two files named out of G1 and G6 only, each unchanged d89f5db to da20193.
  const gtc496Ok =
    git(['cat-file', '-e', `${GTC496_AT}^{commit}`]).status === 0 &&
    git(['diff', '--quiet', GTC492_BASE, GTC496_AT, '--', ...GTC496_FILES]).status === 0;
  const notGtc496 = (f: string) => !GTC496_FILES.includes(f);
  const quietButGtc494And496 = (paths: string[]) => {
    const r = git(['diff', '--name-only', GTC492_BASE, '--', ...paths]);
    return r.status === 0 && lines(r.stdout).filter(notGtc494).filter(notGtc496).length === 0;
  };
  assert(
    'G1 the one source file changed is the rule file; nothing new or loose under src',
    baseOk &&
      gtc494Ok &&
      gtc495Ok &&
      gtc496Ok &&
      JSON.stringify(changedSrc.filter(notGtc496)) === JSON.stringify([RULE]) &&
      looseSrc.length === 0,
    JSON.stringify({ changedSrc, looseSrc })
  );
  const ruleDiff = lines(git(['diff', '-U0', '--no-color', GTC492_BASE, '--', RULE]).stdout);
  const removed = ruleDiff
    .filter((l) => l.startsWith('-') && !l.startsWith('---'))
    .map((l) => l.slice(1));
  const addedRule = ruleDiff
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
  const OLD = [
    '  // Exception 3 — GTC-355 Q1. A person on no team, placed by host authority.',
    "  if (subject.teamId === null && (actorRole === 'HOST' || actorRole === 'COHOST')) return true;",
  ];
  const NEW = [
    '  // Exception 3 — GTC-355 Q1, widened by GTC-492. Anyone, placed by host authority.',
    "  if (actorRole === 'HOST' || actorRole === 'COHOST') return true;",
  ];
  const isNote = (l: string) => /^ \*( |$)/.test(l) || l === ' *';
  assert(
    'G2 the rule file changed by its one condition: exactly the two old lines out, the two new lines in, and every other added line a note',
    JSON.stringify(removed) === JSON.stringify(OLD) &&
      NEW.every((l) => addedRule.filter((a) => a === l).length === 1) &&
      addedRule.filter((l) => !NEW.includes(l)).every(isNote),
    JSON.stringify({ removed: removed.length, added: addedRule.length })
  );
  const ruleNow = read(RULE);
  assert(
    "G3 the rule file's notes carry the founder's ruling verbatim and name GTC-492",
    ruleNow.includes("That's a bug we need to fix. Take the teams out") &&
      ruleNow.includes('of it all together') &&
      ruleNow.includes('GTC-492')
  );
  const routes = (ref: string | null) =>
    lines(
      ref
        ? git(['ls-tree', '-r', '--name-only', ref, '--', 'src/app']).stdout
        : git(['ls-files', 'src/app']).stdout
    )
      .filter((f) => /\/route\.tsx?$/.test(f))
      .sort();
  assert(
    'G4 no route file changed and none added',
    routes(null).length > 100 &&
      JSON.stringify(routes(null)) === JSON.stringify(routes(GTC492_BASE)) &&
      gtc494Ok &&
      gtc495Ok &&
      quietButGtc494(['src/app/api'])
  );
  assert(
    'G5 no migration and no schema change',
    gtc494Ok &&
      quietButGtc494(['prisma']) &&
      lines(git(['ls-files', '--others', '--exclude-standard', 'prisma']).stdout).length === 0
  );
  assert(
    'G6 the message rules, the send, the ledger, the share helper, the board and the screens are as at d89f5db',
    gtc494Ok &&
      gtc495Ok &&
      gtc496Ok &&
      quietButGtc494And496([
        'src/lib/eligibility',
        'src/lib/messages',
        'src/lib/sms',
        'src/lib/press',
        'src/lib/preflight',
        'src/lib/ledger.ts',
        'src/lib/moment3',
        'src/lib/glance',
        'src/components',
        'src/app',
      ])
  );
  const pkgDiff = lines(
    git(['diff', '-U0', '--no-color', GTC492_BASE, '--', 'package.json']).stdout
  ).filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
  // [[GTC-494]]: its one script line allowed, at most once, and with it the comma it gives this
  // suite's line; see the note at GTC494_AT. Any other change to package.json still turns G7 red.
  const TEAM_FENCE_LINE = '+    "test:team-fence": "tsx tests/team-fence-test.ts"';
  // [[GTC-495]]: its one script line allowed, at most once, and with it the comma it gives
  // GTC-494's line; see the note at GTC495_AT.
  // [[GTC-496]]: its one script line allowed, at most once, and with it the comma it gives
  // GTC-495's line; see the note at GTC496_AT.
  const gtc496Lines = pkgDiff.filter((l) => l === GTC496_SCRIPT).length;
  const gtc495Lines = pkgDiff.filter(
    (l) => l === GTC495_SCRIPT || (gtc496Lines === 1 && l === `${GTC495_SCRIPT},`)
  ).length;
  const gtc494Lines = pkgDiff.filter(
    (l) => l === GTC494_SCRIPT || (gtc495Lines === 1 && l === `${GTC494_SCRIPT},`)
  ).length;
  const pkgOwn = pkgDiff.filter(
    (l) =>
      l !== GTC494_SCRIPT &&
      l !== GTC495_SCRIPT &&
      l !== GTC496_SCRIPT &&
      !(gtc495Lines === 1 && l === `${GTC494_SCRIPT},`) &&
      !(gtc496Lines === 1 && l === `${GTC495_SCRIPT},`)
  );
  assert(
    'G7 package.json gains exactly one line, the script, and the line before it gains its comma',
    gtc494Lines <= 1 &&
      gtc495Lines <= 1 &&
      gtc496Lines <= 1 &&
      pkgOwn.length === 3 &&
      pkgOwn.includes(gtc494Lines === 1 ? `${TEAM_FENCE_LINE},` : TEAM_FENCE_LINE),
    JSON.stringify(pkgDiff)
  );
  assert(
    'G8 no added source line says remind, chase or GTC-302, nor names an opt-out or block',
    !addedRule.some((l) =>
      /remind|chase|GTC-302|SmsOptOut|smsOptedOut|opt-out-service|EmailOptOut|EmailBlock|messaging_?undecided/i.test(
        l
      )
    )
  );

  await prisma.$disconnect();
  console.log('\n\x1b[1m\x1b[33m=== Summary ===\x1b[0m');
  console.log(`Total: ${passed + failed}`);
  console.log(`\x1b[32mPassed: ${passed}\x1b[0m`);
  console.log(`\x1b[31mFailed: ${failed}\x1b[0m`);
  if (failed > 0) {
    console.error('\nRED:');
    for (const r of red) console.error(`  ${r.split(' ')[0]}`);
    process.exit(1);
  }
  process.exit(0);
}

main();
