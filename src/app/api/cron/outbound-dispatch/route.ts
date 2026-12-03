// GET/POST /api/cron/outbound-dispatch
//
// GTC-189 slice 5c, FIRST HALF — the press's drain, and it drains nothing yet.
//
// ⚠ THIS ROUTE NOW DRAINS. Slice 5c's first half deliberately did not: a claim with no transport
// behind it turns every row it touches into a crashed attempt by the schema's own definition, so
// the claim went live in the same commit as the thing that can finish a row — this one.
//
// `drainOnce` in src/lib/press/dispatch.ts runs the order that is a ruling: GATES, then QUIET
// HOURS, then CLAIM, then SEND. It calls the REAL senders — no seam, no fake, no NODE_ENV branch
// (founder Q7) — so in this environment every send is refused and every row reaches an end state
// saying so. That is the state slice 7's fourth red has to read, and a fake would have hidden it.
//
// ⚠ AND NO INLINE DRAIN AT THE PRESS, which is the other half of the same ruling (2026-09-19): a
// request that can be killed halfway is not one act with no recall. The press writes the rows and
// this route drains them, and nothing drains them synchronously.
//
// Schedule: every 2 minutes, in vercel.json. ⚠ A PROPOSAL WITH NO MEASUREMENT BEHIND IT. The other
// three crons run at 10 and 15 minutes, which does not serve Hinge §7's "one act, one sentence,
// one handover" — the first guest would read her message twelve minutes after the host pressed.
// No accepted send's latency has ever been observed in this environment ([[GTC-247]]), so if one
// ever is and two is wrong, it is one number to change.
//
// Security: requires CRON_SECRET header or query param. GTC-270: an UNSET secret refuses every
// caller.

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { DRAIN_BATCH, drainOnce, enrolMiniSends } from '@/lib/press/dispatch';
import { pollOnce } from '@/lib/email-delivery/delivery-poll';
import {
  deliveryCheckRunHealth,
  deliveryCheckStep,
  type DeliveryCheckCounts,
} from '@/lib/email-delivery/delivery-check-alert';
import { sendRunHealth } from '@/lib/send-health';
import { cronSecretAccepted, isCronSecretConfigured } from '../cron-secret';
import { withoutRecipientNames } from '../cron-response';

// GTC-270: read at module scope — see the note in ../nudges/route.ts.
const CRON_SECRET = process.env.CRON_SECRET;

async function handleRequest(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const secretParam = request.nextUrl.searchParams.get('secret');
  const providedSecret = authHeader?.replace('Bearer ', '') || secretParam;

  /*
   * TWO REFUSALS, DELIBERATELY SEPARATE, AND BOTH WRITTEN OUT HERE RATHER THAN BEHIND A HELPER.
   *
   * A deployment that never configured the secret is an operator error worth an error-level log,
   * and a caller probing the endpoint is not. Both answer 401 identically on the wire.
   *
   * ⚠ THE `if`s STAY IN THIS FILE BY MEASUREMENT, NOT BY TASTE. `../cron-secret.ts` records it:
   * GTC-268's route scanner classifies a handler from the `if` CONDITIONS inside it, follows local
   * helpers and does NOT follow imports. A helper that swallowed the whole check was run against
   * the scanner and reported all six cron handlers as "no credential of any kind" — a worse verdict
   * than the fail-open it replaced.
   */
  if (!isCronSecretConfigured(CRON_SECRET)) {
    console.error('[Cron OutboundDispatch] CRON_SECRET is not configured — refusing every caller.');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!cronSecretAccepted(CRON_SECRET, providedSecret)) {
    console.warn('[Cron OutboundDispatch] Unauthorized access attempt');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    /*
     * GTC-189 slice 5e — THE MINI-SEND SWEEP RUNS FIRST, so a person added since the last tick is
     * drained in this one. "Mini-sends reuse the dispatcher" (the build shape) means exactly this:
     * the sweep makes the row and everything after it is the drain below, with no branch anywhere.
     *
     * ⚠ IT ONLY TOUCHES EVENTS THE NEW PRESS HAS WRITTEN ASK ROWS FOR. An event pressed before
     * slice 5 has `Event.sentAt` set and no rows, and keyed on `sentAt` alone this sweep would
     * enrol its whole guest list and the drain would invite all of them a second time. See
     * `enrolMiniSends`.
     */
    const enrol = await enrolMiniSends(prisma, DRAIN_BATCH);
    const { tally, ...drain } = await drainOnce(prisma, DRAIN_BATCH);
    const result = { ...drain, ...enrol };

    /*
     * GTC-289 phase 4 — THE DELIVERY POLL RIDES THIS TICK, AFTER THE DRAIN.
     *
     * ⚠ WHY A THIRD JOB HERE RATHER THAN A SECOND CRON ROUTE, and the reason is this file's own
     * auth block: GTC-270's shape has to be WRITTEN OUT IN EACH ROUTE, because GTC-268's scanner
     * reads the `if` conditions and does not follow imports. A second cron route therefore means a
     * second copy of the refusals — and a duplicated auth block is a place where one copy drifts.
     * One route, one secret, one pinned route count.
     *
     * ⚠ AND THE ORDER IS THE POINT. The drain is the time-sensitive half — she pressed and she is
     * watching — and a delivery outcome is watched by nobody. So the drain runs first and the poll
     * takes what is left of the tick, with a batch a quarter of the drain's for the same reason.
     *
     * ⚠ AND A POLL THAT THROWS MUST NOT MAKE A WORKING DRAIN LOOK FAILED. The drain's rows are
     * already committed by the time this runs, so a throw here would 500 a tick that did its job.
     * The reason is carried in the response instead of being swallowed — record inside, decide
     * outside. (A poll that RUNS but cannot read is a different thing, judged below by the
     * failed-delivery alert.)
     */
    let poll: object = { skipped: true };
    let checkCounts: DeliveryCheckCounts | null = null;
    try {
      const counted = withoutRecipientNames(await pollOnce(prisma));
      checkCounts = counted;
      poll = counted;
    } catch (pollError) {
      const message = pollError instanceof Error ? pollError.message : 'Unknown error';
      console.error('[Cron OutboundDispatch] delivery poll failed:', message);
      poll = { failed: true, error: message };
    }

    /*
     * [[GTC-494]] — THE FAILED-DELIVERY ALERT (option C of the 3 Dec 2026 delivery check).
     * `deliveryCheckStep` reads the poll's counts: the first run whose checks all failed opens an
     * episode and emails the founder once; a run with a successful check closes it. A poll that threw
     * passes no counts, and changes nothing.
     *
     * ⚠ THIS REVERSES [[GTC-289]] AND [[GTC-339]]'S "THE POLL IS NOT AN INPUT", ON PURPOSE. Founder
     * ruling, 3 Dec 2026: *"Only the run that opens an episode fails: success false, with an error
     * code and the deliveryCheck section. Runs that come after, while the episode stays open, still
     * return success."* A run failing every two minutes would send about 720 failure emails a day,
     * and the scheduler may switch the job off after repeated failures, stopping invitations too.
     *
     * ⚠ AND A STEP THAT CRASHES DOES NOT FAIL THE RUN. Founder ruling, 3 Dec 2026: *"If the alert
     * step itself crashes, the run does NOT fail."* `deliveryCheckStep` catches it, reports it in the
     * `deliveryCheck` section and logs one line beginning "[DeliveryCheckAlert] step crashed"; the
     * verdict below is then the drain's alone. A step broken on every run would otherwise fail every
     * run, which is the scheduler risk again. The one exception, also ruled 3 Dec 2026: a crash just
     * after this run opened an episode is the opening run, and fails.
     */
    const deliveryCheck = await deliveryCheckStep(prisma, checkCounts);

    /*
     * [[GTC-339]] — THE DRAIN'S VERDICT IS DERIVED FROM THE DRAIN, PER CHANNEL, NEVER ASSERTED. This
     * route answered 200 with `success: true` however many of its sends failed. Founder ruling Q1:
     * the drain fails when, on either channel, it had sends to make and none got out
     * (`sendRunHealth`). It still reads the drain's tally alone, and stays on the wire as `health`.
     *
     * The RUN's verdict is the drain's AND the delivery check's (`deliveryCheckRunHealth` in
     * `src/lib/email-delivery/delivery-check-alert.ts`), and the delivery check fails only the run
     * that opened an episode. 500, as the nudges route and this route's own error path use, so
     * alerting needs no change.
     */
    const health = sendRunHealth(tally);
    const runOk = health.ok && deliveryCheckRunHealth(deliveryCheck).ok;

    // GTC-270 finding 2: every cron route puts the same shape on the wire, so a later `errors`
    // array added to this dispatcher cannot leak a recipient by default.
    return NextResponse.json(
      {
        success: runOk,
        ...withoutRecipientNames(result),
        health: { ...tally, failedChannels: health.failedChannels },
        poll,
        deliveryCheck,
      },
      { status: runOk ? 200 : 500 }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[Cron OutboundDispatch] Error:', errorMessage);
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleRequest(request);
}

export async function POST(request: NextRequest) {
  return handleRequest(request);
}
