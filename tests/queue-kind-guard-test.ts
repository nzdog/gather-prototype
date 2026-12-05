/**
 * GTC-496 — Gather copes with a message kind it does not know: the queue and the delivery check.
 *
 * Founder's word, 5 Dec 2026, 16:16 NZ: "agreed, claim a ticket" (ruling X of GTC-493's plan
 * addendum: the queue guard as its own small ticket, merged and deployed before GTC-493), and his
 * later word the same evening that this ticket carries the delivery check's fix too. Both are
 * verbatim in docs/tickets/GTC-496.md, with the proof on a throwaway copy.
 *
 * THE RULE:
 *  1. A waiting row whose kind this code does not know is never loaded, sent or changed, and never
 *     fails a run. It waits for code that knows it.
 *  2. A row whose kind this code knows but has no branch to send is held back, never sent as an
 *     invitation.
 *  3. Every row the queue sent before is sent as before.
 *  4. The delivery check's five writes read back only the row's id, so an already-sent email of a
 *     kind this code does not know cannot stop the check.
 *
 * A gate suite cannot add a kind to gather_dev's enum, so rules 1 and 4 for a truly unknown kind
 * are proved on a throwaway copy (the ticket). Here they are held by structure: the kinds are
 * asked of the database (S1), and the writes read back only the id (P1, P2).
 *
 * THE LAYERS:
 *  K. the kinds — which the queue sends, which it holds back, and every writer of queue rows
 *  F. the two finders on a fixture — a held-back kind is never returned
 *  D. the drain, guarded (Q-J) — an invitation, a follow-on and a retry go; the held-back rows are
 *     untouched; the opt-out and the block still hold
 *  P. the delivery check's writes — the id only, and they still write what they wrote
 *  S. structure
 *  Z. nothing left the process; every row removed by id
 *
 * NOTHING IS SENT. `liveBehindTrap` walls the process and a fetch stub answers the email service;
 * no text provider is configured. No cron route is called: `drainOnce` runs only after this file
 * counts zero drain rows outside its own event (Q-J), and the delivery check is called one row at a
 * time (`pollOne`), on this file's rows only. Every row is this file's own, removed by id.
 *
 * Run: npm run test:queue-kind-guard
 */

import { PrismaClient, $Enums } from '@prisma/client';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { liveBehindTrap, trapCount } from './helpers/provider-trap';

const prisma = new PrismaClient();
const ROOT = join(__dirname, '..');
const TAG = 'GTC496';
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const DISPATCH = 'src/lib/press/dispatch.ts';
const POLL = 'src/lib/email-delivery/delivery-poll.ts';

let passed = 0;
let failed = 0;
const red: string[] = [];
function assert(layer: string, label: string, condition: boolean, detail?: unknown) {
  if (condition) {
    console.log(`\x1b[32m✓\x1b[0m [${layer}] ${label}`);
    passed++;
  } else {
    const d = detail === undefined ? '' : `\n    ${JSON.stringify(detail)}`;
    console.error(`\x1b[31m✗\x1b[0m [${layer}] ${label}${d}`);
    failed++;
    red.push(`[${layer}] ${label}`);
  }
}
const read = (rel: string) =>
  existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : '';
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
/** The body of the function whose declaration starts with `head`, to its closing brace. */
function fnBody(src: string, head: string): string {
  const at = src.indexOf(head);
  if (at < 0) return '';
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  return '';
}
/** Each call's argument text, for every `<receiver>.outboundMessage.<method>(` in the source. */
function callsOf(src: string, method: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\.outboundMessage\\.${method}\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) {
        out.push(src.slice(open + 1, i));
        break;
      }
    }
  }
  return out;
}
const sorted = (a: readonly string[]) => [...a].sort();
const same = (a: readonly string[], b: readonly string[]) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
/** NZ noon-ish, so quiet hours never decide an assertion. */
function nzNoon(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

// ── The email service, stubbed. ────────────────────────────────────────────────
const realFetch = globalThis.fetch;
let sent: { to: string[]; subject?: string; text?: string }[] = [];
let readBody: Record<string, unknown> | null = null;
let otherCalls = 0;
function stub() {
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: string }) => {
    const u = String(url);
    if (u.includes('resend')) {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST') {
        const body = JSON.parse(init?.body ?? '{}');
        sent.push({ to: [body.to ?? []].flat(), subject: body.subject, text: body.text });
        return new Response(JSON.stringify({ id: `${TAG}-sent-${sent.length}-${Date.now()}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const asked = decodeURIComponent((u.match(/\/emails\/([^/?]+)/) ?? [])[1] ?? '');
      if (readBody === null) {
        return new Response(
          JSON.stringify({ statusCode: 401, name: 'restricted_api_key', message: 'send only' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ...readBody, id: asked }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    otherCalls++;
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
}

const created = {
  users: [] as string[],
  people: [] as string[],
  events: [] as string[],
  items: [] as string[],
  teams: [] as string[],
  blocked: [] as string[],
};

const KNOWN_DRAINED = ['ASK', 'CHASE_FIRST', 'CHASE_SECOND', 'CHASE_MORE'];
const KNOWN_HELD_BACK = ['COORDINATOR_BRIEF', 'DECIDE_BY_FOLLOWUP', 'THANK_YOU', 'HOST_NUDGE'];

async function main() {
  liveBehindTrap(); // [[GTC-274]] the gate opened for this process only, behind the trap
  process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
  process.env.RESEND_API_KEY = `re_${TAG}_sentinel_key_000000000000`;
  process.env.UNSUBSCRIBE_TOKEN_SECRET = process.env.UNSUBSCRIBE_TOKEN_SECRET || `${TAG}-secret`;
  for (const k of [
    'TNZ_AUTH_TOKEN',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_PHONE_NUMBER',
  ])
    delete process.env[k];

  const DIS: any = await import('../src/lib/press/dispatch').catch(() => ({}));
  const PO: any = await import('../src/lib/email-delivery/delivery-poll').catch(() => ({}));
  const SH: any = await import('../src/lib/send-health').catch(() => ({}));
  const dispatchSrc = stripComments(read(DISPATCH));
  const pollSrc = stripComments(read(POLL));

  // ══ K — the kinds ═════════════════════════════════════════════════════════════════════════
  console.log('\n── K — the kinds the queue sends, the kinds it holds back, and who writes rows');
  const known = Object.values($Enums.OutboundKind) as string[];
  const drained: string[] = Array.isArray(DIS.DRAINED_KINDS) ? DIS.DRAINED_KINDS : [];
  const heldBack: Record<string, string> =
    DIS.HELD_BACK_KINDS && typeof DIS.HELD_BACK_KINDS === 'object' ? DIS.HELD_BACK_KINDS : {};
  assert(
    'K',
    'K1 the queue sends exactly four kinds: the invitation and the three follow-on kinds',
    same(drained, KNOWN_DRAINED),
    drained
  );
  assert(
    'K',
    'K2 it holds back exactly four, each with its reason: the coordinator brief, the decide-by follow-up, the thank-you and the host’s own nudge',
    same(Object.keys(heldBack), KNOWN_HELD_BACK) &&
      Object.values(heldBack).every((why) => typeof why === 'string' && why.length > 10),
    heldBack
  );
  assert(
    'K',
    'K3 TRIPWIRE: this code knows exactly 8 kinds, and the two lists cover all of them once. A kind added later turns this red until somebody decides whether the queue sends it',
    known.length === 8 &&
      same([...drained, ...Object.keys(heldBack)], known) &&
      !drained.some((k) => k in heldBack),
    known
  );
  const WRITERS = [
    'scripts/backfill-gtc322.ts',
    'src/lib/press/dispatch.ts',
    'src/lib/press/press.ts',
    'src/lib/press/resend.ts',
    'src/lib/sms/nudge-sender.ts',
    'src/lib/sms/text-send-record.ts',
  ];
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel, out);
      else if (/\.tsx?$/.test(e.name)) out.push(rel);
    }
    return out;
  };
  const writers = [...walk('src'), ...walk('scripts')].filter((f) =>
    /\.outboundMessage\.(create|createMany)\(/.test(stripComments(read(f)))
  );
  assert(
    'K',
    'K4 every writer of queue rows is one of the six read for this ticket (a new writer turns this red until its kind is checked against the two lists)',
    same(writers, WRITERS),
    writers
  );
  const tsr = stripComments(read('src/lib/sms/text-send-record.ts'));
  const opened = callsOf(tsr, 'create');
  assert(
    'K',
    'K5 the decide-by follow-up, the thank-you and the host’s nudge are records, not queue entries: openTextSend writes its row already attempted, and claimTextRetry writes its row attempted or withheld',
    opened.length === 2 &&
      /attemptedAt: now,/.test(opened[0]) &&
      /withheldAt: now, withheldWhy: why \} : \{ attemptedAt: now, attemptCount: 1 \}/.test(
        opened[1]
      ),
    opened.map((c) => c.slice(0, 200))
  );
  const retryWriters = [...walk('src'), ...walk('scripts')].filter(
    (f) => f !== DISPATCH && /nextAttemptAt/.test(stripComments(read(f)))
  );
  assert(
    'K',
    'K6 only the queue reads or writes the retry time, so no other door can make a row of another kind due',
    retryWriters.length === 0 && /nextAttemptAt: args\.at/.test(dispatchSrc),
    retryWriters
  );

  // ══ The fixture ═══════════════════════════════════════════════════════════════════════════
  const now = nzNoon();
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const mail = (l: string) => `${TAG.toLowerCase()}-${l}-${stamp}@example.test`;
  const user = await prisma.user.create({ data: { email: mail('host') } });
  created.users.push(user.id);
  const person = async (label: string) => {
    const p = await prisma.person.create({
      data: { name: `${label} ${TAG}`, email: mail(label.toLowerCase()) },
    });
    created.people.push(p.id);
    return p;
  };
  const hostP = await prisma.person.create({
    data: { name: `Kate ${TAG}`, email: user.email, userId: user.id },
  });
  created.people.push(hostP.id);
  const endDate = new Date(now.getTime() + 30 * DAY);
  const event = await prisma.event.create({
    data: {
      name: `${TAG} Christmas`,
      startDate: endDate,
      endDate,
      hostId: hostP.id,
      status: 'CONFIRMING',
      sentAt: new Date(now.getTime() - 10 * DAY),
    },
  });
  created.events.push(event.id);
  await prisma.eventRole.create({ data: { eventId: event.id, userId: user.id, role: 'HOST' } });
  await prisma.personEvent.create({
    data: { personId: hostP.id, eventId: event.id, role: 'HOST' },
  });
  const team = await prisma.team.create({ data: { name: `${TAG} Mains`, eventId: event.id } });
  created.teams.push(team.id);

  const guest = async (label: string, invitedDaysAgo: number | null) => {
    const p = await person(label);
    const at = invitedDaysAgo === null ? null : new Date(now.getTime() - invitedDaysAgo * DAY);
    const pe = await prisma.personEvent.create({
      data: { personId: p.id, eventId: event.id, role: 'PARTICIPANT', sentAt: at },
    });
    const item = await prisma.item.create({
      data: { name: `${label}'s dish`, teamId: team.id, status: 'ASSIGNED' },
    });
    created.items.push(item.id);
    await prisma.assignment.create({
      data: { itemId: item.id, personId: p.id, response: 'PENDING' },
    });
    await prisma.accessToken.create({
      data: {
        token: `${TAG}-${stamp}-${pe.id}`,
        scope: 'PARTICIPANT',
        eventId: event.id,
        personId: p.id,
        expiresAt: endDate,
      },
    });
    if (at) {
      await prisma.outboundMessage.create({
        data: {
          eventId: event.id,
          personEventId: pe.id,
          kind: 'ASK',
          channel: 'EMAIL',
          attemptedAt: at,
          attemptCount: 1,
          acceptedAt: at,
          provider: 'resend',
          providerMessageId: `${TAG}-ask-${pe.id}`,
          createdAt: at,
          deliveryPollDoneAt: at,
        },
      });
    }
    return { personId: p.id, peId: pe.id, email: p.email! };
  };
  const ann = await guest('Ann', null); // a late arrival: her invitation waits
  const ben = await guest('Ben', 5); // invited five days ago: a follow-on waits
  const cat = await guest('Cat', 5); // invited five days ago: the held-back rows are hers
  const dan = await guest('Dan', null); // his invitation failed once and waits for its retry
  const eve = await guest('Eve', null); // her address bounced: her invitation must be withheld
  const gus = await guest('Gus', null); // he said no emails for this event: likewise
  await (prisma as any).emailBlock.create({
    data: { address: eve.email.toLowerCase(), reason: 'BOUNCED' },
  });
  created.blocked.push(eve.email.toLowerCase());
  await prisma.emailOptOut.create({ data: { personId: gus.personId, eventId: event.id } });

  const waiting = (peId: string, kind: string, minutesAgo: number) =>
    prisma.outboundMessage.create({
      data: {
        eventId: event.id,
        personEventId: peId,
        kind: kind as any,
        channel: 'EMAIL',
        createdAt: new Date(now.getTime() - minutesAgo * MIN),
      },
    });
  const retrying = (peId: string, kind: string) =>
    prisma.outboundMessage.create({
      data: {
        eventId: event.id,
        personEventId: peId,
        kind: kind as any,
        channel: 'EMAIL',
        createdAt: new Date(now.getTime() - 30 * MIN),
        attemptedAt: new Date(now.getTime() - 20 * MIN),
        attemptCount: 1,
        nextAttemptAt: new Date(now.getTime() - 1 * MIN),
        provider: 'resend',
        providerError: 'busy',
      },
    });
  // Every held-back row is OLDER than the rows the queue sends, so it is met first.
  const heldRows = [];
  for (const kind of KNOWN_HELD_BACK) heldRows.push(await waiting(cat.peId, kind, 90));
  const heldRetry = await retrying(cat.peId, 'THANK_YOU');
  const annAsk = await waiting(ann.peId, 'ASK', 10);
  const benNext = await waiting(ben.peId, 'CHASE_FIRST', 10);
  const danRetry = await retrying(dan.peId, 'ASK');
  const eveAsk = await waiting(eve.peId, 'ASK', 10);
  const gusAsk = await waiting(gus.peId, 'ASK', 10);
  const heldIds = [...heldRows.map((r) => r.id), heldRetry.id];
  const rowsNow = async (ids: string[]) =>
    JSON.stringify(
      await prisma.outboundMessage.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })
    );
  const heldBefore = await rowsNow(heldIds);

  // ══ F — the finders ════════════════════════════════════════════════════════════════════════
  console.log('\n── F — the two finders on this file’s rows');
  const mine = (rows: { id: string; eventId: string }[]) =>
    rows.filter((r) => r.eventId === event.id).map((r) => r.id);
  const never = DIS.findNeverAttempted ? mine(await DIS.findNeverAttempted(prisma, 500)) : [];
  const due = DIS.findDueForRetry ? mine(await DIS.findDueForRetry(prisma, 500, now)) : [];
  assert(
    'F',
    'CONTROL: the held-back rows exist and are waiting (never attempted, not withheld), four never tried and one due for its retry',
    (await prisma.outboundMessage.count({
      where: { id: { in: heldRows.map((r) => r.id) }, attemptedAt: null, withheldAt: null },
    })) === 4 &&
      (await prisma.outboundMessage.count({
        where: { id: heldRetry.id, nextAttemptAt: { lte: now } },
      })) === 1
  );
  assert(
    'F',
    'F1 the never-tried finder returns this file’s invitations and its follow-on, and none of the four held-back kinds',
    same(never, [annAsk.id, benNext.id, eveAsk.id, gusAsk.id]),
    never
  );
  assert(
    'F',
    'F2 the retry finder returns the invitation’s retry and not the held-back thank-you’s',
    same(due, [danRetry.id]),
    due
  );

  // ══ D — the drain, guarded (Q-J) ═══════════════════════════════════════════════════════════
  console.log('\n── D — the drain, guarded');
  const outside = await prisma.outboundMessage.count({
    where: {
      eventId: { notIn: created.events },
      OR: [
        { attemptedAt: null, withheldAt: null },
        { nextAttemptAt: { not: null, lte: new Date() } },
      ],
    },
  });
  assert(
    'D',
    "D0 PRECONDITION (Q-J): zero drain rows, of any kind, outside this file's event — else the drain is not driven",
    outside === 0,
    `${outside} outside`
  );
  stub();
  let result: any = null;
  if (outside === 0 && DIS.drainOnce) result = await DIS.drainOnce(prisma, 500, now);
  const row = (id: string) => prisma.outboundMessage.findUnique({ where: { id } });
  const to = (email: string) => sent.filter((s) => s.to.includes(email));
  const subject = `${TAG} Christmas — from Kate`;
  const annRow = await row(annAsk.id);
  assert(
    'D',
    'D1 the waiting invitation went: accepted, and the email service got her invitation',
    !!annRow?.acceptedAt && to(ann.email).length === 1 && to(ann.email)[0].subject === subject,
    { accepted: annRow?.acceptedAt, emails: to(ann.email).length }
  );
  const benRow = await row(benNext.id);
  assert(
    'D',
    'D2 the waiting follow-on went: accepted, one email to him with the invitation’s subject, not a second invitation',
    !!benRow?.acceptedAt &&
      to(ben.email).length === 1 &&
      to(ben.email)[0].subject === subject &&
      /again/i.test(to(ben.email)[0].text ?? ''),
    { accepted: benRow?.acceptedAt, emails: to(ben.email).map((s) => (s.text ?? '').slice(0, 60)) }
  );
  const danRow = await row(danRetry.id);
  assert(
    'D',
    'D3 the invitation waiting for its retry went: accepted on its second attempt',
    !!danRow?.acceptedAt && danRow.attemptCount === 2 && to(dan.email).length === 1,
    { accepted: danRow?.acceptedAt, attempts: danRow?.attemptCount }
  );
  assert(
    'D',
    'D4 every held-back row, the four waiting and the one due for its retry, is exactly as it was: never claimed, never changed',
    (await rowsNow(heldIds)) === heldBefore
  );
  assert('D', 'D5 nothing went to the guest whose rows were held back', to(cat.email).length === 0);
  const eveRow = await row(eveAsk.id);
  const gusRow = await row(gusAsk.id);
  assert(
    'D',
    'D6 ZONE 9 HOLDS: the invitation to a bounced address is withheld EMAIL_BLOCKED, and the one to a guest who said no emails is withheld EMAIL_OPTED_OUT; neither address got anything',
    eveRow?.withheldWhy === 'EMAIL_BLOCKED' &&
      gusRow?.withheldWhy === 'EMAIL_OPTED_OUT' &&
      to(eve.email).length === 0 &&
      to(gus.email).length === 0,
    { eve: eveRow?.withheldWhy, gus: gusRow?.withheldWhy }
  );
  const health = result && SH.sendRunHealth ? SH.sendRunHealth(result.tally) : null;
  assert(
    'D',
    'D7 the run is healthy: three sends got out on the email channel, and the run’s verdict is ok',
    !!health && health.ok === true && result.sent === 3,
    { sent: result?.sent, withheld: result?.withheld, health }
  );

  // ══ P — the delivery check's writes ════════════════════════════════════════════════════════
  console.log('\n── P — the delivery check reads back only the id');
  const updates = callsOf(pollSrc, 'update');
  assert(
    'P',
    'P1 the delivery check has exactly five writes of one row, and each reads back only the id: `select: { id: true }` and no other select',
    updates.length === 5 &&
      updates.every(
        (c) => (c.match(/select:/g) ?? []).length === 1 && /select: \{ id: true \}/.test(c)
      ),
    updates.map((c) => c.replace(/\s+/g, ' ').slice(0, 120))
  );
  const rowReturning = ['create', 'upsert', 'findUnique', 'findFirst', 'findMany', 'delete']
    .flatMap((m) => callsOf(pollSrc, m))
    .filter((c) => !/select:/.test(c));
  assert(
    'P',
    'P2 and nothing else in the file reads a whole row of this table back: every other call that returns rows names what it reads',
    rowReturning.length === 0 && callsOf(pollSrc, 'findMany').length >= 2,
    rowReturning
  );
  const pollRow = async (label: string) => {
    const r = await prisma.outboundMessage.create({
      data: {
        eventId: event.id,
        personEventId: cat.peId,
        kind: 'ASK',
        channel: 'EMAIL',
        attemptedAt: new Date(now.getTime() - 60 * MIN),
        attemptCount: 1,
        acceptedAt: new Date(now.getTime() - 60 * MIN),
        provider: 'resend',
        providerMessageId: `${TAG}-${label}-${stamp}`,
        createdAt: new Date(now.getTime() - 60 * MIN),
      },
    });
    return {
      id: r.id,
      providerMessageId: r.providerMessageId,
      acceptedAt: r.acceptedAt,
      deliveryCheckedAt: r.deliveryCheckedAt,
    };
  };
  const delivered = await pollRow('delivered');
  readBody = { object: 'email', to: [cat.email], last_event: 'delivered' };
  const one = PO.pollOne ? await PO.pollOne(prisma, delivered, now) : null;
  const deliveredAfter = await row(delivered.id);
  assert(
    'P',
    'P3 a read result is still written as before: the email is recorded as delivered and checked',
    one?.read === 1 &&
      deliveredAfter?.deliveryState === 'PROVIDER_REPORTS_DELIVERED' &&
      !!deliveredAfter?.deliveryCheckedAt,
    { one, state: deliveredAfter?.deliveryState }
  );
  const refused = await pollRow('refused');
  readBody = null;
  const two = PO.pollOne ? await PO.pollOne(prisma, refused, now) : null;
  const refusedAfter = await row(refused.id);
  assert(
    'P',
    'P4 a refused read is still written as before: checked, no state, not finished',
    two?.unreadable === 1 &&
      !!refusedAfter?.deliveryCheckedAt &&
      refusedAfter?.deliveryState === null &&
      refusedAfter?.deliveryPollDoneAt === null,
    { two, state: refusedAfter?.deliveryState }
  );

  // ══ S — structure ══════════════════════════════════════════════════════════════════════════
  console.log('\n── S — structure');
  const neverBody = fnBody(dispatchSrc, 'export async function findNeverAttempted(');
  const dueBody = fnBody(dispatchSrc, 'export async function findDueForRetry(');
  assert(
    'S',
    'S1 both finders ask the DATABASE for the kinds the queue sends, so a row of any other kind is never returned and never read',
    [neverBody, dueBody].every(
      (b) =>
        b.indexOf('where:') > 0 &&
        b.indexOf('kind: DRAINED_KIND') > b.indexOf('where:') &&
        b.indexOf('orderBy:') > b.indexOf('kind: DRAINED_KIND')
    ) && /const DRAINED_KIND = \{ in: DRAINED_KINDS \}/.test(dispatchSrc),
    { never: neverBody.length, due: dueBody.length }
  );
  assert(
    'S',
    'S2 the list is every kind this code knows minus the held-back ones, built from the generated enum, never spelled out',
    /Object\.values\(\$Enums\.OutboundKind\)\.filter\(\s*\(kind\) => !\(kind in HELD_BACK_KINDS\)\s*\)/.test(
      dispatchSrc
    )
  );
  const drain = fnBody(dispatchSrc, 'export async function drainOnce(');
  const branch = drain.indexOf('await drainChaseRow(');
  const fence = drain.indexOf("if (row.kind !== 'ASK') continue;");
  const firstGate = drain.indexOf('preview.hostList.find(');
  assert(
    'S',
    'S3 only an invitation reaches the invitation’s path: the fence sits after the follow-on branch and before the first gate',
    branch > 0 && fence > branch && firstGate > fence,
    { branch, fence, firstGate }
  );
  assert(
    'S',
    'S4 (Q-J) the constants file lists test:queue-kind-guard among the dispatcher callers, guarded, with its precondition',
    /test:queue-kind-guard[^\n]*guarded[^\n]*zero/i.test(read('GATHER-BUILD-CONSTANTS.md'))
  );

  // ══ Z ═════════════════════════════════════════════════════════════════════════════════════
  assert(
    'Z',
    "Z1 NOTHING LEFT THE PROCESS: no trap hit, no request but the stub's",
    trapCount() === 0 && otherCalls === 0,
    { trap: trapCount(), other: otherCalls }
  );
}

main()
  .catch((e) => {
    assert(
      '!',
      `the suite ran to completion (threw: ${String((e as Error).message).slice(0, 300)})`,
      false
    );
  })
  .finally(async () => {
    globalThis.fetch = realFetch;
    const del = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        console.error('cleanup:', String((e as Error).message).split('\n')[0]);
      }
    };
    const ev = { in: created.events };
    await del(() =>
      (prisma as any).emailBlock.deleteMany({ where: { address: { in: created.blocked } } })
    );
    await del(() => prisma.emailOptOut.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.outboundMessage.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.inviteEvent.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.auditEntry.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.assignment.deleteMany({ where: { itemId: { in: created.items } } }));
    await del(() => prisma.item.deleteMany({ where: { id: { in: created.items } } }));
    await del(() => prisma.accessToken.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.personEvent.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.team.deleteMany({ where: { id: { in: created.teams } } }));
    await del(() => prisma.eventRole.deleteMany({ where: { eventId: ev } }));
    await del(() => prisma.event.deleteMany({ where: { id: ev } }));
    await del(() => prisma.person.deleteMany({ where: { id: { in: created.people } } }));
    await del(() => prisma.user.deleteMany({ where: { id: { in: created.users } } }));
    const left = await prisma.outboundMessage.count({ where: { eventId: ev } }).catch(() => -1);
    const leftPeople = await prisma.person
      .count({ where: { id: { in: created.people } } })
      .catch(() => -1);
    assert('Z', 'Z2 every row this run made is removed, by id', left === 0 && leftPeople === 0, {
      left,
      leftPeople,
    });
    await prisma.$disconnect();
    console.log(`\nTotal tests: ${passed + failed}   Passed: ${passed}   Failed: ${failed}`);
    if (failed > 0) {
      console.log('\nRED:');
      for (const r of red) console.log(`  ${r}`);
    }
    process.exit(failed > 0 ? 1 : 0);
  });
