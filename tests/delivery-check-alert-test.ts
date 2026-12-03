/**
 * [[GTC-494]] — THE FAILED-DELIVERY ALERT (option C of the 3 Dec 2026 delivery check).
 * When Gather cannot read what happened to the emails it sent, the founder is emailed once per
 * episode, and the run that opens the episode fails.
 *
 * THE RULINGS (founder, 3 Dec 2026):
 *  1  Only the run that opens an episode fails: success false, an error code, and the
 *     `deliveryCheck` section. Later runs while it stays open return success and say it is open,
 *     since when, and how many checks failed.
 *  2  The email's words: the plan's draft, with its last line ("Until a check succeeds, every run of
 *     the outbound-dispatch cron will report failed.") replaced by "Gather will not email about this
 *     again until a check succeeds and then fails again." — already the line before, so it appears
 *     once.
 *  4  No new key, no new permission and no new read call: one email per episode through the
 *     existing send path.
 *  5  One successful check closes an open episode, even if another check in the same run failed.
 *
 * AND THE CRASH RULING (founder, 3 Dec 2026): *"If the alert step itself crashes, the run does NOT
 * fail."* The verdict is the drain's alone, the `deliveryCheck` section reports the crash with a
 * short reason naming no address, key or email id, and the log gets one line beginning
 * "[DeliveryCheckAlert] step crashed". Except (founder, 3 Dec 2026): *"A crash just after an episode
 * opens: treat that run as the opening run and fail it."* K6 to K8 test each side of that line.
 *
 * THE LAYERS:
 *  U  the rule, pure: what a run's counts say, and which run fails
 *  W  the words, pure
 *  K  a crashed step, with a stand-in database that throws: reported, logged once, never a failed run
 *  S  source: no new call to Resend; the route reads both verdicts; the poll is untouched
 *  P  preconditions: the database is this machine's, the table exists, no episode is open, and the
 *     switch was off when the suite started
 *  E  episodes, on the local database: open, repeat, idle, close, reopen, no address, switch off,
 *     a race
 *  C  control: every row this suite made removed by id, nothing else touched, nothing left the process
 *
 * NOTHING SENDS. `liveBehindTrap` walls the process and opens the switch for this process only.
 * `globalThis.fetch` is this file's stub: Resend's send records the email and answers 200; anything
 * else is counted and refused. The alert address is made up, on the reserved `.test` domain, and is
 * never printed.
 *
 * THE ROUTE IS NOT DRIVEN HERE. Driving a cron route against gather_dev is allowed only in the
 * approved exceptions in GATHER-BUILD-CONSTANTS.md, and `test:cron-health` is the one that drives
 * this route. This suite calls `noteDeliveryCheckRun` and `deliveryCheckStep` directly with a run's
 * counts.
 *
 * Every row written is an alert row this suite's calls made, removed by id. It writes no
 * `OutboundMessage`, and asserts that count unchanged.
 *
 * Run: npm run test:delivery-check-alert
 */

import { readFileSync } from 'fs';
import { join } from 'path';

// Read before anything here touches the environment: P3 asserts the suite was not started live.
const LIVE_AT_START = process.env.GATHER_LIVE_SENDS;

// ── The process, before any module that captures configuration is loaded ─────────────────────
// Made up for this process, on a reserved test domain. Never printed.
const FOUNDER = `delivery-check-alert+${Date.now().toString(36)}@example.test`;
process.env.GATHER_ALERT_EMAIL = FOUNDER;
// A fake key, so the Resend client can be built; the stub below answers every request it makes.
process.env.RESEND_API_KEY = 're_deliverycheck_fake_key_00000000000';

import { liveBehindTrap, trapCount } from './helpers/provider-trap';

const ROOT = join(__dirname, '..');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// The approved words (ruling 2), byte-exact. The "Failing since" line is checked by shape.
const SUBJECT = 'Gather: delivery checks on sent emails are failing';
const TEXT = [
  'Gather asks Resend what happened to each email it sends, so it can record a bounce or a spam report. Those checks are failing.',
  '',
  "While they fail, no bounce and no spam report is recorded. A host's board can show an email as sent when it never arrived, and Gather goes on emailing addresses that bounced or reported spam.",
  '',
  'Failing since: <time>.',
  'Emails affected: 37 sent in the last 24 hours, whose delivery Gather cannot check.',
  '',
  'The reason is in Gather\'s log, on lines that begin "[DeliveryPoll] could not read".',
  '',
  'Gather will not email about this again until a check succeeds and then fails again.',
].join('\n');
const SINCE_LINE = /^Failing since: \S.* \(NZ time\)\.$/m;
const withoutSince = (text: string) =>
  text.replace(/^Failing since: [^\n]*$/m, (line) =>
    SINCE_LINE.test(line) ? 'Failing since: <time>.' : line
  );

let passed = 0;
let failed = 0;
const redAssertions: string[] = [];

function assert(layer: string, label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`\x1b[32m✓\x1b[0m [${layer}] ${label}`);
    passed++;
  } else {
    console.error(`\x1b[31m✗\x1b[0m [${layer}] ${label}${detail ? `\n    ${detail}` : ''}`);
    failed++;
    redAssertions.push(`[${layer}] ${label}`);
  }
}

/** A missing export reads as a failed assertion, not a crashed run — RED and GREEN in one file. */
function ok(fn: () => boolean): boolean {
  try {
    return fn() === true;
  } catch {
    return false;
  }
}

async function safe<T>(fn: () => Promise<T>): Promise<T | { threw: string }> {
  try {
    return await fn();
  } catch (err) {
    return { threw: (err as Error).message.split('\n')[0].slice(0, 200) };
  }
}

function read(rel: string): string {
  try {
    return readFileSync(join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
}

/** Source with comments stripped, so an assertion about CODE cannot be satisfied by prose. */
function code(rel: string): string {
  return read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const show = (v: unknown) => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

/** Is this database URL on this machine? Prints nothing from it. */
function isLocalDatabase(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (
      ['localhost', '127.0.0.1', '::1', '[::1]', ''].includes(u.hostname) ||
      (u.searchParams.get('host') ?? '').startsWith('/')
    );
  } catch {
    return false;
  }
}

/** DATABASE_URL as Prisma will see it: the process's own, else the last line of `.env`. */
function databaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const lines = read('.env')
    .split(/\r?\n/)
    .filter((l) => /^\s*(export\s+)?DATABASE_URL\s*=/.test(l));
  if (!lines.length) return undefined;
  return lines[lines.length - 1]
    .replace(/^\s*(export\s+)?DATABASE_URL\s*=\s*/, '')
    .trim()
    .replace(/^["']|["']$/g, '');
}

// ── Resend, stubbed ───────────────────────────────────────────────────────────────────────────
type Email = { to: string[]; subject: string; text: string };
const emails: Email[] = [];
let otherCalls = 0;

function stubFetch() {
  globalThis.fetch = (async (url: unknown, init?: any) => {
    const u = String(url);
    const method = String(init?.method ?? 'GET').toUpperCase();
    if (/^https:\/\/api\.resend\.com\/emails\/?$/.test(u) && method === 'POST') {
      const body = JSON.parse(init?.body ?? '{}');
      emails.push({ to: [body.to ?? []].flat(), subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `delivery-check-fake-${emails.length}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    otherCalls++;
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
}

/** What may be printed about a row: never an address. */
const rowView = (r: any) => ({
  open: r.openSlot,
  failedChecks: r.failedChecks,
  emailsAffected: r.emailsAffected,
  emailed: r.emailedAt instanceof Date,
  emailError: r.emailError,
  closed: r.closedAt instanceof Date,
});
/** What may be printed about the emails: subjects and how many, never who to. */
const mailView = (list: Email[]) => ({ count: list.length, subjects: list.map((m) => m.subject) });

async function main() {
  const load = async (p: string) => {
    try {
      return await import(p);
    } catch (err) {
      console.error(`\x1b[33m!\x1b[0m ${p} did not load: ${(err as Error).message.split('\n')[0]}`);
      return null;
    }
  };
  const A: any = await load('../src/lib/email-delivery/delivery-check-alert');
  const LS: any = await load('../src/lib/live-sends');

  const counts = (read: number, unreadable: number, mismatched: number) => ({
    read,
    unreadable,
    mismatched,
  });
  const healthOf = (s: unknown) => A.deliveryCheckRunHealth(s).ok;

  // ══ U — the rule, pure ═════════════════════════════════════════════════════════════════════
  assert(
    'U',
    'U1 a run whose checks all failed is FAILING — refused or unreadable, and mismatched, alike',
    ok(
      () =>
        A.judgeDeliveryChecks(counts(0, 1, 0)) === 'FAILING' &&
        A.judgeDeliveryChecks(counts(0, 0, 1)) === 'FAILING' &&
        A.judgeDeliveryChecks(counts(0, 3, 2)) === 'FAILING'
    )
  );
  assert(
    'U',
    'U2 one successful check makes the run WORKING, even beside failed ones (ruling 5)',
    ok(
      () =>
        A.judgeDeliveryChecks(counts(1, 0, 0)) === 'WORKING' &&
        A.judgeDeliveryChecks(counts(1, 4, 1)) === 'WORKING'
    )
  );
  assert(
    'U',
    'U3 nothing asked, or no poll at all, is NOT_TRIED',
    ok(
      () =>
        A.judgeDeliveryChecks(counts(0, 0, 0)) === 'NOT_TRIED' &&
        A.judgeDeliveryChecks(null) === 'NOT_TRIED'
    )
  );
  assert(
    'U',
    'U4 failed checks are the unreadable ones plus the mismatched ones',
    ok(() => A.failedChecksIn(counts(7, 3, 2)) === 5)
  );
  const section = (over: object) => ({
    run: 'FAILING',
    open: true,
    openedThisRun: false,
    closedThisRun: false,
    since: '2026-12-03T01:14:00.000Z',
    failedChecks: 1,
    alert: null,
    ...over,
  });
  assert(
    'U',
    'U5 the run that opens an episode fails (ruling 1), whether its email went or not',
    ok(
      () =>
        healthOf(section({ openedThisRun: true, alert: 'SENT' })) === false &&
        healthOf(section({ openedThisRun: true, alert: 'NOT_SENT' })) === false
    )
  );
  assert(
    'U',
    'U6 every other run is healthy: a later failing run, an idle run with the episode open, a closing run, a quiet one',
    ok(() =>
      [
        section({}),
        section({ run: 'NOT_TRIED' }),
        section({ run: 'WORKING', open: false, closedThisRun: true, since: null, failedChecks: 0 }),
        section({ run: 'NOT_TRIED', open: false, since: null, failedChecks: 0 }),
      ].every((s) => healthOf(s) === true)
    )
  );
  assert(
    'U',
    'U7 a run where the alert step crashed before opening an episode is healthy here, so the run keeps the drain’s verdict (the crash ruling)',
    ok(() => healthOf({ crashed: true, openedThisRun: false, reason: 'x' }) === true)
  );
  assert(
    'U',
    'U8 a run where the step crashed just after opening an episode is the opening run, and fails (ruling 3 of the third round)',
    ok(() => healthOf({ crashed: true, openedThisRun: true, reason: 'x' }) === false)
  );

  // ══ W — the words, pure ════════════════════════════════════════════════════════════════════
  const SINCE = new Date('2026-12-03T01:14:00Z');
  const w: any = ok(() => typeof A.deliveryCheckAlertWords === 'function')
    ? A.deliveryCheckAlertWords(SINCE, 37)
    : { subject: '', text: '' };
  assert('W', 'W1 the subject, byte-exact', w.subject === SUBJECT, show(w.subject));
  assert(
    'W',
    'W2 the text, byte-exact apart from the time (ruling 2)',
    withoutSince(w.text) === TEXT,
    show(w.text)
  );
  const sinceLine = (w.text.match(/^Failing since: [^\n]*$/m) ?? [''])[0];
  assert(
    'W',
    'W3 it says the checks are failing, since when in NZ time, how many emails, and that bounces are not recorded',
    w.text.includes('Those checks are failing.') &&
      /^Failing since: 3 Dec 2026, 2:14[\s ]pm \(NZ time\)\.$/.test(sinceLine) &&
      w.text.includes('Emails affected: 37 sent in the last 24 hours') &&
      w.text.includes('no bounce and no spam report is recorded'),
    show(sinceLine)
  );
  assert(
    'W',
    'W4 it carries no address, no email id and no key',
    !/@/.test(w.subject + w.text) &&
      !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(w.text) &&
      !/\bre_[A-Za-z0-9]/.test(w.text)
  );
  assert(
    'W',
    'W5 the replaced line is gone: nothing says every run will report failed, and "will not email" appears once',
    !/will report failed/.test(w.text) &&
      (w.text.match(/Gather will not email about this again/g) ?? []).length === 1
  );

  // ══ K — a crashed step ═════════════════════════════════════════════════════════════════════
  // A stand-in database whose every call throws, in the shape of a database error: the failed call
  // first, the call's values between, the cause last. The cause names an address, a key, an email
  // id and a database address with a password, as a careless error might. All of them made up.
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const NASTY = [
    'Invalid `prisma.deliveryCheckAlert.create()` invocation:',
    '',
    '  to: someone+crash@example.test',
    '  key: re_crashtest_fake_key_0000000000000000',
    '',
    'The table `public.DeliveryCheckAlert` does not exist in the current database (asked by ' +
      'someone+crash@example.test with re_crashtest_fake_key_0000000000000000 about ' +
      '0b7d6c2e-1f2a-4b3c-8d4e-5f6a7b8c9d0e via ' +
      'postgresql://crash:fake-password@db.example.test:5432/gather).',
  ].join('\n');
  const boom = async () => {
    throw Object.assign(new Error(NASTY), { code: 'P2021' });
  };
  const throwingDb = {
    deliveryCheckAlert: { updateMany: boom, create: boom, update: boom, findUnique: boom },
    outboundMessage: { count: boom },
  };
  const named = (t: string) =>
    /@/.test(t) || /\bre_[A-Za-z0-9]/.test(t) || UUID.test(t) || /fake-password/.test(t);
  const logged: string[] = [];
  const realError = console.error;
  const crashes: any[] = [];
  for (const c of [counts(0, 1, 0), counts(1, 0, 0), counts(0, 0, 0)]) {
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    try {
      crashes.push(await safe(() => A.deliveryCheckStep(throwingDb, c, new Date())));
    } finally {
      console.error = realError;
    }
  }
  assert(
    'K',
    'K1 a step that crashes returns, never throws, and its section says it crashed, with a reason — whether the run was failing, working or idle',
    ok(() =>
      crashes.every(
        (k) =>
          k.crashed === true &&
          typeof k.reason === 'string' &&
          k.reason.length > 0 &&
          k.openedThisRun === false &&
          !('threw' in k) &&
          Object.keys(k).sort().join(',') === 'crashed,openedThisRun,reason'
      )
    ),
    show(crashes.map((k) => Object.keys(k ?? {})))
  );
  const reason: string = ok(() => typeof crashes[0].reason === 'string') ? crashes[0].reason : '';
  assert(
    'K',
    'K2 the reason is one short line: the failed call and its cause, not the values between, naming no address, key, email id or database password',
    reason.length > 0 &&
      reason.length <= 200 &&
      !/\n/.test(reason) &&
      reason.startsWith(
        'Error P2021: Invalid `prisma.deliveryCheckAlert.create()` invocation: … '
      ) &&
      /does not exist in the current database/.test(reason) &&
      !/\bto: /.test(reason) &&
      !named(reason),
    named(reason) ? '(the reason named something it must not; not printed)' : show(reason)
  );
  assert(
    'K',
    'K3 each crash writes exactly one log line, beginning "[DeliveryCheckAlert] step crashed", carrying the same reason and nothing it must not',
    logged.length === 3 &&
      logged.every((l) => l.startsWith('[DeliveryCheckAlert] step crashed')) &&
      logged[0] === `[DeliveryCheckAlert] step crashed: ${reason}` &&
      logged.every((l) => !/\n/.test(l) && !named(l)),
    show({ lines: logged.length, starts: logged.map((l) => l.slice(0, 36)) })
  );
  assert(
    'K',
    'K4 a step that crashed before opening an episode leaves the run’s success as the drain left it: a healthy drain still succeeds, a failed drain still fails',
    ok(() =>
      crashes.every((k) => [true, false].every((drainOk) => (drainOk && healthOf(k)) === drainOk))
    )
  );
  assert(
    'K',
    'K5 a reason that is not an Error, or is very long, is still one short line',
    ok(() => {
      const fromString = A.crashReason('a plain string thrown');
      const long = A.crashReason(new Error('x'.repeat(5000)));
      return (
        fromString === 'Unknown error: a plain string thrown' &&
        long.length === A.PLAIN_LINE_MAX &&
        long.endsWith('…')
      );
    })
  );

  // ── Each side of the line the founder drew: the episode's row written by this run ──
  // Stand-in databases again. The founder's email is not attempted: the address is unset for these
  // calls, so sendFounderAlert returns before any client is made.
  const stepWithLog = async (db: object, c: object) => {
    const lines: string[] = [];
    const savedTo = process.env.GATHER_ALERT_EMAIL;
    delete process.env.GATHER_ALERT_EMAIL;
    console.error = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      return { section: await safe(() => A.deliveryCheckStep(db, c, new Date())), lines };
    } finally {
      console.error = realError;
      process.env.GATHER_ALERT_EMAIL = savedTo;
    }
  };
  let written = 0;
  const writes = async () => {
    written++;
    return { id: 'stand-in-episode' };
  };
  const afterOpen = [
    // The row written, then the database fails while recording the email's outcome.
    await stepWithLog(
      {
        outboundMessage: { count: async () => 0 },
        deliveryCheckAlert: { create: writes, update: boom, updateMany: boom, findUnique: boom },
      },
      counts(0, 1, 0)
    ),
    // The row written and the outcome recorded, then the database fails reading the episode back.
    await stepWithLog(
      {
        outboundMessage: { count: async () => 0 },
        deliveryCheckAlert: {
          create: writes,
          update: async () => ({}),
          updateMany: boom,
          findUnique: boom,
        },
      },
      counts(0, 1, 0)
    ),
  ];
  assert(
    'K',
    'K6 a crash just after this run wrote the episode’s row is the opening run: it says so, and the run fails even with a healthy drain — whether the crash came recording the email or reading the episode back',
    written === 2 &&
      ok(() =>
        afterOpen.every(
          ({ section: k }: any) =>
            k.crashed === true &&
            k.openedThisRun === true &&
            !named(k.reason) &&
            [true, false].every((drainOk) => (drainOk && healthOf(k)) === false)
        )
      ),
    show(
      afterOpen.map(({ section: k }: any) => ({ crashed: k?.crashed, opened: k?.openedThisRun }))
    )
  );
  assert(
    'K',
    'K7 and its one crash line says so: "[DeliveryCheckAlert] step crashed after opening an episode" (beside it, only the line saying the email was not sent, when it came first)',
    afterOpen.every(({ lines }) => {
      const crash = lines.filter((l) => l.startsWith('[DeliveryCheckAlert] step crashed'));
      const others = lines.filter((l) => !l.startsWith('[DeliveryCheckAlert] step crashed'));
      return (
        crash.length === 1 &&
        crash[0].startsWith('[DeliveryCheckAlert] step crashed after opening an episode: ') &&
        others.every((l) =>
          l.startsWith("[DeliveryCheckAlert] the founder's email was not sent: ")
        ) &&
        lines.every((l) => !named(l))
      );
    }),
    show(afterOpen.map(({ lines }) => lines.map((l) => l.slice(0, 60))))
  );
  const alreadyOpen = await stepWithLog(
    {
      outboundMessage: { count: async () => 0 },
      deliveryCheckAlert: {
        create: async () => {
          throw Object.assign(new Error('Unique constraint failed on the fields: (`openSlot`)'), {
            code: 'P2002',
          });
        },
        updateMany: boom,
        update: boom,
        findUnique: boom,
      },
    },
    counts(0, 2, 0)
  );
  assert(
    'K',
    'K8 the other side: a crash while adding to an episode another run opened is not the opening run, so the drain decides — a healthy drain succeeds, a failed one fails',
    ok(
      () =>
        (alreadyOpen.section as any).crashed === true &&
        (alreadyOpen.section as any).openedThisRun === false &&
        [true, false].every((drainOk) => (drainOk && healthOf(alreadyOpen.section)) === drainOk) &&
        alreadyOpen.lines.length === 1 &&
        alreadyOpen.lines[0].startsWith('[DeliveryCheckAlert] step crashed: ')
    ),
    show({
      crashed: (alreadyOpen.section as any)?.crashed,
      opened: (alreadyOpen.section as any)?.openedThisRun,
      lines: alreadyOpen.lines.length,
    })
  );

  // ══ S — source ═════════════════════════════════════════════════════════════════════════════
  const MODULE = 'src/lib/email-delivery/delivery-check-alert.ts';
  const ROUTE = 'src/app/api/cron/outbound-dispatch/route.ts';
  const mod = code(MODULE);
  const route = code(ROUTE);
  const tnz = code('src/lib/sms/tnz-account-alert.ts');
  assert(
    'S',
    'S1 the alert calls Resend nowhere itself (ruling 4): no client, no send, no read — it sends through sendFounderAlert',
    mod.length > 0 &&
      !/getResendClient\(|\.emails\.(send|get)\(|from ['"]resend['"]/.test(mod) &&
      /sendFounderAlert\(/.test(mod)
  );
  assert(
    'S',
    'S2 the alert never reads the address, or any setting: it stays inside sendFounderAlert',
    mod.length > 0 && !/GATHER_ALERT_EMAIL|process\.env/.test(mod)
  );
  assert(
    'S',
    'S3 the route notes the run after the poll and before the verdict, only through the crash-safe step, and success and status both come from one runOk that reads the drain and the delivery check',
    ok(() => {
      const poll = route.indexOf('pollOnce(');
      const note = route.indexOf('deliveryCheckStep(prisma, checkCounts)');
      const verdict = route.indexOf('sendRunHealth(');
      return (
        poll > 0 &&
        note > poll &&
        verdict > note &&
        !/noteDeliveryCheckRun\(/.test(route) &&
        /const runOk = health\.ok && deliveryCheckRunHealth\(deliveryCheck\)\.ok;/.test(route) &&
        /success: runOk,/.test(route) &&
        /status: runOk \? 200 : 500/.test(route) &&
        /\bdeliveryCheck,\n/.test(route)
      );
    })
  );
  assert(
    'S',
    'S4 the poll does not know the alert exists: delivery-poll.ts names none of it',
    ok(() => {
      const poll = code('src/lib/email-delivery/delivery-poll.ts');
      return poll.length > 0 && !/delivery-check-alert|DeliveryCheck|deliveryCheckAlert/.test(poll);
    })
  );
  assert(
    'S',
    "S5 the TNZ alert's file still holds the one send, and the TNZ alert sends through it with its own words",
    (tnz.match(/\.emails\.send\(/g) ?? []).length === 1 &&
      /export async function sendFounderAlert\(/.test(tnz) &&
      /sendFounderAlert\(tnzAlertWords\(kind, now\)\)/.test(tnz)
  );

  // ══ P — preconditions ══════════════════════════════════════════════════════════════════════
  const local = isLocalDatabase(databaseUrl());
  assert('P', 'P0 the database is on this machine (nothing from its address printed)', local);
  if (!local) {
    finish();
    return;
  }

  let closeGate = liveBehindTrap();
  stubFetch();
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  const db = prisma as any;
  const table = () => db.deliveryCheckAlert;

  let snapshot = false;
  let before = new Set<string>();
  const ours = async (): Promise<any[]> => {
    if (!snapshot || !table()) return [];
    const rows = await table().findMany({ orderBy: { firstFailedAt: 'asc' } });
    return rows.filter((r: any) => !before.has(r.id));
  };
  const clearOurs = async () => {
    const ids = (await ours()).map((r) => r.id);
    if (ids.length) await table().deleteMany({ where: { id: { in: ids } } });
  };
  const founderEmails = () => emails.filter((e) => e.to.length === 1 && e.to[0] === FOUNDER);
  let outboundBefore = -1;

  try {
    assert(
      'P',
      'P1 PRECONDITION: the DeliveryCheckAlert table is in the database client (the migration applied, the client regenerated)',
      !!table()
    );
    if (!table())
      throw new Error('P1 failed — apply the migration and regenerate the client first');
    const existing = await table().findMany({ select: { id: true, openSlot: true } });
    before = new Set(existing.map((r: any) => r.id));
    snapshot = true;
    const openAlready = existing.filter((r: any) => r.openSlot !== null).length;
    assert(
      'P',
      'P2 PRECONDITION: no delivery-check episode is open',
      openAlready === 0,
      show({ openAlready })
    );
    if (openAlready !== 0) {
      throw new Error('P2 failed — the alert is account-wide, so this suite stops here');
    }
    assert(
      'P',
      'P3 GATHER_LIVE_SENDS was unset when the suite started (only liveBehindTrap opened it)',
      LIVE_AT_START === undefined
    );
    outboundBefore = await prisma.outboundMessage.count();

    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() + ms);
    const iso = (d: Date) => d.toISOString();
    const affectedAt = (t: Date) =>
      prisma.outboundMessage.count({
        where: {
          channel: 'EMAIL',
          deliveryPollDoneAt: null,
          providerMessageId: { not: null },
          acceptedAt: { gte: new Date(t.getTime() - 24 * HOUR) },
        },
      });
    const note = (c: object | null, t: Date): Promise<any> =>
      safe(() => A.noteDeliveryCheckRun(prisma, c, t));

    // ══ E — episodes ═════════════════════════════════════════════════════════════════════════
    const m1 = emails.length;
    const e1 = await note(counts(0, 1, 0), now);
    const rows1 = await ours();
    const affected1 = await affectedAt(now);
    const mail1 = founderEmails()[0];
    assert(
      'E',
      'E1 one failed check opens one episode and sends one email, to the alert address only, in the approved words',
      rows1.length === 1 &&
        rows1[0].openSlot === 'OPEN' &&
        rows1[0].failedChecks === 1 &&
        rows1[0].firstFailedAt.getTime() === now.getTime() &&
        rows1[0].emailsAffected === affected1 &&
        rows1[0].emailedAt instanceof Date &&
        rows1[0].emailError === null &&
        emails.length === m1 + 1 &&
        founderEmails().length === 1 &&
        mail1?.subject === SUBJECT &&
        ok(() => mail1.text === A.deliveryCheckAlertWords(now, affected1).text),
      show({ rows: rows1.map(rowView), mail: mailView(emails.slice(m1)) })
    );
    assert(
      'E',
      'E2 the opening run fails, and its section says open, since when, 1 failed check, and the email sent',
      ok(
        () =>
          e1.run === 'FAILING' &&
          e1.openedThisRun === true &&
          e1.open === true &&
          e1.since === iso(now) &&
          e1.failedChecks === 1 &&
          e1.alert === 'SENT' &&
          healthOf(e1) === false
      ),
      show(e1)
    );

    const e3a = await note(counts(0, 2, 0), at(2 * MINUTE));
    const e3b = await note(counts(0, 0, 1), at(4 * MINUTE));
    const rows3 = await ours();
    assert(
      'E',
      'E3 more failing runs keep the same episode, send no more email, and return success; the count rises',
      rows3.length === 1 &&
        rows3[0].id === rows1[0]?.id &&
        rows3[0].openSlot === 'OPEN' &&
        rows3[0].failedChecks === 4 &&
        rows3[0].lastFailedAt.getTime() === at(4 * MINUTE).getTime() &&
        founderEmails().length === 1 &&
        emails.length === m1 + 1 &&
        ok(
          () =>
            [e3a, e3b].every(
              (s) => s.openedThisRun === false && s.alert === null && healthOf(s) === true
            ) &&
            e3b.open === true &&
            e3b.since === iso(now) &&
            e3b.failedChecks === 4
        ),
      show({ rows: rows3.map(rowView), a: e3a, b: e3b })
    );

    const e4a = await note(counts(0, 0, 0), at(6 * MINUTE));
    const e4b = await note(null, at(8 * MINUTE));
    const rows4 = await ours();
    assert(
      'E',
      'E4 a run with nothing to check (or no poll at all) leaves the episode open and returns success, still saying since when and how many',
      rows4.length === 1 &&
        rows4[0].openSlot === 'OPEN' &&
        rows4[0].failedChecks === 4 &&
        founderEmails().length === 1 &&
        ok(() =>
          [e4a, e4b].every(
            (s) =>
              s.run === 'NOT_TRIED' &&
              s.open === true &&
              s.since === iso(now) &&
              s.failedChecks === 4 &&
              s.alert === null &&
              healthOf(s) === true
          )
        ),
      show({ rows: rows4.map(rowView), a: e4a, b: e4b })
    );

    const e5 = await note(counts(1, 2, 0), at(10 * MINUTE));
    const rows5 = await ours();
    assert(
      'E',
      'E5 a successful check closes the episode, even with failed checks beside it (ruling 5); the run is healthy',
      rows5.length === 1 &&
        rows5[0].openSlot === null &&
        rows5[0].closedAt instanceof Date &&
        rows5[0].closedAt.getTime() === at(10 * MINUTE).getTime() &&
        rows5[0].failedChecks === 4 &&
        founderEmails().length === 1 &&
        ok(
          () =>
            e5.run === 'WORKING' &&
            e5.closedThisRun === true &&
            e5.open === false &&
            e5.since === null &&
            e5.failedChecks === 0 &&
            healthOf(e5) === true
        ),
      show({ rows: rows5.map(rowView), section: e5 })
    );
    const e5b = await note(counts(2, 0, 0), at(11 * MINUTE));
    assert(
      'E',
      'E6 a successful check with nothing open closes nothing and changes nothing',
      ok(() => e5b.closedThisRun === false && e5b.open === false && healthOf(e5b) === true) &&
        (await ours()).length === 1,
      show(e5b)
    );

    const e7 = await note(counts(0, 3, 0), at(12 * MINUTE));
    const rows7 = await ours();
    const open7 = rows7.filter((r) => r.openSlot === 'OPEN');
    assert(
      'E',
      'E7 a later failure opens a new episode and sends a new email; that opening run fails',
      rows7.length === 2 &&
        open7.length === 1 &&
        open7[0].id !== rows1[0]?.id &&
        open7[0].failedChecks === 3 &&
        open7[0].firstFailedAt.getTime() === at(12 * MINUTE).getTime() &&
        founderEmails().length === 2 &&
        ok(
          () =>
            e7.openedThisRun === true &&
            e7.alert === 'SENT' &&
            e7.since === iso(at(12 * MINUTE)) &&
            healthOf(e7) === false
        ),
      show({ rows: rows7.map(rowView), section: e7, mail: mailView(founderEmails()) })
    );

    // ── No address ──
    await clearOurs();
    delete process.env.GATHER_ALERT_EMAIL;
    const m8 = emails.length;
    const e8 = await note(counts(0, 1, 0), at(14 * MINUTE));
    const e8b = await note(counts(0, 1, 0), at(16 * MINUTE));
    process.env.GATHER_ALERT_EMAIL = FOUNDER;
    const rows8 = await ours();
    assert(
      'E',
      'E8 GATHER_ALERT_EMAIL missing: the episode opens, no email is sent, the recorded reason names the setting and no address, and the run fails',
      rows8.length === 1 &&
        rows8[0].openSlot === 'OPEN' &&
        rows8[0].emailedAt === null &&
        /GATHER_ALERT_EMAIL/.test(rows8[0].emailError ?? '') &&
        !/@/.test(rows8[0].emailError ?? '') &&
        emails.length === m8 &&
        ok(() => e8.openedThisRun === true && e8.alert === 'NOT_SENT' && healthOf(e8) === false),
      show({ rows: rows8.map(rowView), section: e8 })
    );
    assert(
      'E',
      'E9 and the next failing run in that episode sends nothing and is healthy: one attempt per episode',
      emails.length === m8 &&
        rows8[0]?.failedChecks === 2 &&
        ok(() => e8b.openedThisRun === false && e8b.alert === null && healthOf(e8b) === true),
      show(e8b)
    );

    // ── Switch off ──
    await clearOurs();
    closeGate();
    const m10 = emails.length;
    const o10 = otherCalls;
    const e10 = await note(counts(0, 1, 0), at(18 * MINUTE));
    closeGate = liveBehindTrap();
    const rows10 = await ours();
    assert(
      'E',
      'E10 live switch off: no request, the email recorded as not sent because live sending is off, and the run fails',
      rows10.length === 1 &&
        rows10[0].emailedAt === null &&
        ok(() => rows10[0].emailError === LS.LIVE_SENDS_OFF) &&
        emails.length === m10 &&
        otherCalls === o10 &&
        ok(() => e10.alert === 'NOT_SENT' && healthOf(e10) === false),
      show({ rows: rows10.map(rowView), section: e10 })
    );

    // ── A race ──
    await clearOurs();
    const m11 = emails.length;
    const [r11a, r11b] = await Promise.all([
      note(counts(0, 2, 0), at(20 * MINUTE)),
      note(counts(0, 3, 0), at(20 * MINUTE)),
    ]);
    const rows11 = await ours();
    assert(
      'E',
      "E11 two runs at the same instant: one episode, one email, one failed run, and both runs' failures counted",
      rows11.length === 1 &&
        rows11[0].openSlot === 'OPEN' &&
        rows11[0].failedChecks === 5 &&
        emails.length === m11 + 1 &&
        ok(
          () =>
            [r11a, r11b].filter((r) => r.openedThisRun === true).length === 1 &&
            [r11a, r11b].filter((r) => healthOf(r) === false).length === 1
        ),
      show({ rows: rows11.map(rowView), a: r11a, b: r11b })
    );
  } catch (err) {
    console.error(`\x1b[31m!\x1b[0m stopped: ${(err as Error).message.split('\n')[0]}`);
    failed++;
    redAssertions.push(`stopped: ${(err as Error).message.split('\n')[0]}`);
  } finally {
    await clearOurs().catch(() => {});
    if (snapshot) {
      const rows = await table().findMany({ select: { id: true } });
      const left = rows.filter((r: any) => !before.has(r.id)).length;
      const kept = [...before].every((id) => rows.some((r: any) => r.id === id));
      const outboundAfter = await prisma.outboundMessage.count();
      assert(
        'C',
        `C1 every alert row this suite made is removed by id, the rows that were there before are untouched, and no OutboundMessage was written (${left} left)`,
        left === 0 && kept && outboundAfter === outboundBefore
      );
    }
    assert(
      'C',
      'C2 nothing left the process: no request but Resend sends reached the stub, and the trap counted none',
      otherCalls === 0 && trapCount() === 0,
      show({ otherCalls, trapped: trapCount() })
    );
    closeGate();
    await prisma.$disconnect();
  }
  finish();
}

function finish() {
  console.log(`\n  ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error(`\n\x1b[31mRED — ${failed} assertion(s) failed:\x1b[0m`);
    for (const r of redAssertions) console.error(`  ✗ ${r}`);
    process.exit(1);
  }
  console.log(
    '\x1b[32mGREEN — when Gather cannot read what happened to its emails, the founder hears once.\x1b[0m'
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
