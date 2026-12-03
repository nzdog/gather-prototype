import type { PrismaClient } from '@prisma/client';
import { sendFounderAlert } from '@/lib/sms/tnz-account-alert';
import { POLL_STOP_AFTER_MS, type PollResult } from './delivery-poll';

/**
 * THE FAILED-DELIVERY ALERT — THE FOUNDER'S EMAIL WHEN GATHER CANNOT READ WHAT HAPPENED TO THE
 * EMAILS IT SENT. [[GTC-494]], option C of the 3 Dec 2026 delivery check.
 *
 * ── WHY IT EXISTS ─────────────────────────────────────────────────────────────
 *
 * `pollOnce` in `./delivery-poll.ts` asks Resend about each accepted email, so a bounce blocks the
 * address and a spam report opts the guest out of the event. When Resend will not answer, `pollOne`
 * logs "[DeliveryPoll] could not read", counts the row `unreadable` and moves on. Nobody heard: the
 * cron run's verdict read the drain alone ([[GTC-339]]), so a production whose Resend key can only
 * send answered success while no bounce and no spam report was recorded.
 *
 * ⚠ `delivery-poll.ts` IS NOT TOUCHED. This reads the counts `pollOnce` already returns. How
 * `deliveryState` is set, and every request the poll makes, stay exactly as they were.
 *
 * ── WHAT ONE RUN SAYS ABOUT THE CHECKS — `judgeDeliveryChecks` ─────────────────
 *
 *   - FAILING: at least one check failed and none succeeded.
 *   - WORKING: at least one check succeeded. It closes an open episode even if another check in the
 *     same run failed. Founder ruling, 3 Dec 2026: *"One successful check closes an open episode,
 *     even if another check in the same run failed."* One success shows the checks can work.
 *   - NOT_TRIED: nothing was due a check, or the poll did not run. Nothing changes: an open episode
 *     stays open, because nothing has shown the problem is fixed.
 *
 * A failed check is `unreadable` (Resend refused, or its answer could not be read) or `mismatched`
 * (Resend answered about a different email). In all three no delivery state is written, so no bounce
 * is recorded.
 *
 * ── ONE EPISODE, ONE EMAIL ────────────────────────────────────────────────────
 *
 * The shape of [[GTC-290]]'s `noteTnzSightings`. One `DeliveryCheckAlert` row per episode; its
 * `openSlot` is UNIQUE and holds "OPEN" only while the episode is open. INSERTING THE ROW IS THE
 * CLAIM, so two overlapping runs cannot both open one and cannot both email. The email goes after
 * the insert, once: a failure is kept in `emailError` (never the address) and not retried.
 *
 * ── WHICH RUN FAILS — `deliveryCheckRunHealth` ────────────────────────────────
 *
 * Founder ruling, 3 Dec 2026: *"Only the run that opens an episode fails … Runs that come after,
 * while the episode stays open, still return success. Their deliveryCheck section says the episode
 * is open, since when, and how many checks failed."* The reason given: a run failing every two
 * minutes would send about 720 failure emails a day, and the scheduler may switch the job off after
 * repeated failures, which would stop invitation sending too.
 *
 * ── A STEP THAT CRASHES — `deliveryCheckStep` ─────────────────────────────────
 *
 * Founder ruling, 3 Dec 2026: *"If the alert step itself crashes, the run does NOT fail."* The run's
 * verdict is the drain's alone; the `deliveryCheck` section says the step crashed, with a short
 * reason that names no address, key or email id (`crashReason`); and the server log gets one line
 * beginning "[DeliveryCheckAlert] step crashed". The reason given: a step that broke on every run
 * would fail every run, which is the EasyCron risk again. So the only run this feature ever fails
 * is the run that opens an episode, including when its email cannot be sent.
 *
 * ⚠ AND A CRASH JUST AFTER AN EPISODE OPENS IS STILL THE OPENING RUN. Founder ruling, 3 Dec 2026:
 * *"A crash just after an episode opens: treat that run as the opening run and fail it. Any other
 * crash in the alert step still leaves the run's success to the drain alone, as ruled before."* The
 * line is the insert: once this run's row is written, `openedThisRun` is set on the run's
 * `DeliveryCheckProgress` before anything else can throw, and the crash section carries it.
 *
 * ── WHAT IT IS NOT ────────────────────────────────────────────────────────────
 *
 * Not mail to a guest: it names no guest, address, event or email id, and carries no footer, for the
 * reason ruling 6 of [[GTC-296]] exempts account mail. It sends through `sendFounderAlert`, the TNZ
 * alert's one send, so the live switch stops it everywhere but production and the code gains no new
 * call to Resend.
 */

/** The value `openSlot` holds while an episode is open. */
export const DELIVERY_CHECK_OPEN = 'OPEN';

export type DeliveryCheckRun = 'FAILING' | 'WORKING' | 'NOT_TRIED';
export type DeliveryCheckAlertOutcome = 'SENT' | 'NOT_SENT';

/** The three counts of one poll this reads. `pollOnce`'s result, or its cron body, carries them. */
export type DeliveryCheckCounts = Pick<PollResult, 'read' | 'unreadable' | 'mismatched'>;

/** What the cron route puts on the wire as `deliveryCheck`. */
export interface DeliveryCheckSection {
  /** What this run's checks showed. */
  run: DeliveryCheckRun;
  /** Is an episode open after this run? */
  open: boolean;
  /** This run opened the episode. The one run that fails. */
  openedThisRun: boolean;
  /** A check succeeded in this run and closed the open episode. */
  closedThisRun: boolean;
  /** The open episode's first failed check. Null when none is open. */
  since: string | null;
  /** Failed checks counted in the open episode so far. 0 when none is open. */
  failedChecks: number;
  /** The opening run only: whether the founder's email went. Null on every other run. */
  alert: DeliveryCheckAlertOutcome | null;
}

/**
 * The step itself threw. Reported; it fails the run only if this run had already opened the episode
 * (see the header).
 */
export interface DeliveryCheckCrash {
  crashed: true;
  /** This run wrote the episode's row before the crash: it is the opening run, and fails. */
  openedThisRun: boolean;
  /** One short line naming no address, key or email id — `crashReason`. */
  reason: string;
}

/** How far one run got. `noteDeliveryCheckRun` marks it; `deliveryCheckStep` reads it after a crash. */
export interface DeliveryCheckProgress {
  openedThisRun: boolean;
}

/** The longest reason `plainLine` returns, in characters. */
export const PLAIN_LINE_MAX = 200;

/**
 * A REASON, MADE SAFE TO SHOW: one line, at most `PLAIN_LINE_MAX` characters, with every web
 * address, email address, email id (a UUID, as Resend's are) and key-like string replaced. Used for
 * the crash's reason and for the reason a founder's email was not sent.
 */
export function plainLine(text: string): string {
  const line = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, '[web address]')
    .replace(/[^\s@<>()[\]"'`,;:]+@[^\s@<>()[\]"'`,;:]+/g, '[address]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[email id]')
    .replace(/\bre_[A-Za-z0-9_]+/g, '[key]')
    .replace(/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}/g, '[key]');
  return line.length > PLAIN_LINE_MAX ? `${line.slice(0, PLAIN_LINE_MAX - 1)}…` : line;
}

/**
 * Why the step crashed, as `plainLine` allows: the error's kind, its code if it has one, and the
 * first and last lines of its message. A database error puts the call that failed on its first line
 * and the cause on its last; the lines between can list the call's values, and are left out.
 */
export function crashReason(error: unknown): string {
  try {
    const kind = error instanceof Error ? error.name : 'Unknown error';
    const code = (error as { code?: unknown } | null)?.code;
    const message = error instanceof Error ? String(error.message ?? '') : String(error);
    const lines = message
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const words = lines.length > 1 ? `${lines[0]} … ${lines[lines.length - 1]}` : (lines[0] ?? '');
    return plainLine(`${kind}${typeof code === 'string' ? ` ${code}` : ''}: ${words}`);
  } catch {
    return 'Unknown error';
  }
}

/** How many checks in this run failed. */
export function failedChecksIn(counts: DeliveryCheckCounts): number {
  return counts.unreadable + counts.mismatched;
}

/** FAILING, WORKING or NOT_TRIED — see the header. `null` is a poll that did not run. */
export function judgeDeliveryChecks(counts: DeliveryCheckCounts | null): DeliveryCheckRun {
  if (!counts) return 'NOT_TRIED';
  if (counts.read > 0) return 'WORKING';
  if (failedChecksIn(counts) > 0) return 'FAILING';
  return 'NOT_TRIED';
}

/**
 * The founder's words, approved 3 Dec 2026. The "Failing since" time is New Zealand's.
 *
 * ⚠ THE DRAFT'S LAST LINE IS GONE. The ruling replaced "Until a check succeeds, every run of the
 * outbound-dispatch cron will report failed." with "Gather will not email about this again until a
 * check succeeds and then fails again." — which was already the line before it, so the sentence
 * appears once.
 */
export function deliveryCheckAlertWords(
  since: Date,
  emailsAffected: number
): { subject: string; text: string } {
  const seen = new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(since);
  return {
    subject: 'Gather: delivery checks on sent emails are failing',
    text: [
      'Gather asks Resend what happened to each email it sends, so it can record a bounce or a spam report. Those checks are failing.',
      '',
      "While they fail, no bounce and no spam report is recorded. A host's board can show an email as sent when it never arrived, and Gather goes on emailing addresses that bounced or reported spam.",
      '',
      `Failing since: ${seen} (NZ time).`,
      `Emails affected: ${emailsAffected} sent in the last 24 hours, whose delivery Gather cannot check.`,
      '',
      'The reason is in Gather\'s log, on lines that begin "[DeliveryPoll] could not read".',
      '',
      'Gather will not email about this again until a check succeeds and then fails again.',
    ].join('\n'),
  };
}

/**
 * "Emails affected": accepted emails still inside their 24-hour checking window, whatever they last
 * read as. While the checks fail, a bounce on any of them would go unrecorded. Read-only.
 */
export async function countEmailsAffected(db: PrismaClient, now: Date): Promise<number> {
  return db.outboundMessage.count({
    where: {
      channel: 'EMAIL',
      deliveryPollDoneAt: null,
      providerMessageId: { not: null },
      acceptedAt: { gte: new Date(now.getTime() - POLL_STOP_AFTER_MS) },
    },
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2002';
}

/**
 * ONE RUN'S COUNTS, NOTED. Closes the open episode if a check worked; opens one and emails once if
 * checks failed and none is open; adds to the open one if one is. Then says what is open.
 *
 * ⚠ THE COUNT IS TAKEN BEFORE THE INSERT, so a count that throws leaves no half-opened episode: the
 * step crashes before opening anything, and the next failing run tries again from nothing.
 *
 * `progress.openedThisRun` is set the moment the insert succeeds, before the email or anything else
 * that can throw, so a crash after that point is still known to be the opening run's.
 */
export async function noteDeliveryCheckRun(
  db: PrismaClient,
  counts: DeliveryCheckCounts | null,
  now: Date = new Date(),
  progress: DeliveryCheckProgress = { openedThisRun: false }
): Promise<DeliveryCheckSection> {
  const run = judgeDeliveryChecks(counts);
  let openedThisRun = false;
  let closedThisRun = false;
  let alert: DeliveryCheckAlertOutcome | null = null;

  if (run === 'WORKING') {
    const { count } = await db.deliveryCheckAlert.updateMany({
      where: { openSlot: DELIVERY_CHECK_OPEN },
      data: { openSlot: null, closedAt: now },
    });
    closedThisRun = count > 0;
  }

  if (run === 'FAILING' && counts) {
    const failed = failedChecksIn(counts);
    const emailsAffected = await countEmailsAffected(db, now);
    let episodeId: string | null = null;
    try {
      const row = await db.deliveryCheckAlert.create({
        data: {
          openSlot: DELIVERY_CHECK_OPEN,
          firstFailedAt: now,
          lastFailedAt: now,
          failedChecks: failed,
          emailsAffected,
        },
        select: { id: true },
      });
      episodeId = row.id;
      progress.openedThisRun = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // One is open already: count this run's failures into it, and send nothing.
      await db.deliveryCheckAlert.updateMany({
        where: { openSlot: DELIVERY_CHECK_OPEN },
        data: { lastFailedAt: now, failedChecks: { increment: failed } },
      });
    }
    if (episodeId !== null) {
      openedThisRun = true;
      const sent = await sendFounderAlert(deliveryCheckAlertWords(now, emailsAffected));
      // Resend's own reason can name an address, so what is kept and logged goes through plainLine.
      const why = sent.ok ? null : plainLine(sent.error);
      await db.deliveryCheckAlert.update({
        where: { id: episodeId },
        data: why === null ? { emailedAt: new Date() } : { emailError: why },
      });
      if (why !== null) {
        console.error(`[DeliveryCheckAlert] the founder's email was not sent: ${why}`);
      }
      alert = sent.ok ? 'SENT' : 'NOT_SENT';
    }
  }

  const open = await db.deliveryCheckAlert.findUnique({
    where: { openSlot: DELIVERY_CHECK_OPEN },
    select: { firstFailedAt: true, failedChecks: true },
  });
  return {
    run,
    open: open !== null,
    openedThisRun,
    closedThisRun,
    since: open ? open.firstFailedAt.toISOString() : null,
    failedChecks: open ? open.failedChecks : 0,
    alert,
  };
}

/**
 * THE ROUTE'S ONE CALL: `noteDeliveryCheckRun`, with a crash caught, reported and never thrown.
 * See "A STEP THAT CRASHES" in the header.
 */
export async function deliveryCheckStep(
  db: PrismaClient,
  counts: DeliveryCheckCounts | null,
  now: Date = new Date()
): Promise<DeliveryCheckSection | DeliveryCheckCrash> {
  const progress: DeliveryCheckProgress = { openedThisRun: false };
  try {
    return await noteDeliveryCheckRun(db, counts, now, progress);
  } catch (error) {
    const reason = crashReason(error);
    console.error(
      progress.openedThisRun
        ? `[DeliveryCheckAlert] step crashed after opening an episode: ${reason}`
        : `[DeliveryCheckAlert] step crashed: ${reason}`
    );
    return { crashed: true, openedThisRun: progress.openedThisRun, reason };
  }
}

/**
 * The delivery check's half of the run's verdict: it fails only the run that opened an episode,
 * whether or not the step then crashed. Every other run is healthy here — an episode still open,
 * and a step that crashed before opening one, included — so the run's verdict is then the drain's
 * alone. Both shapes carry `openedThisRun`, so one rule reads both.
 */
export function deliveryCheckRunHealth(section: DeliveryCheckSection | DeliveryCheckCrash): {
  ok: boolean;
} {
  return { ok: section.openedThisRun !== true };
}
