/**
 * [[GTC-495]] — THE HOST ANSWERS FOR HER OWN ITEMS ON THE BOARD: Yes or Take me off it.
 *
 * The founder's design answers (3 Dec 2026): "Yes and Hand back" (renamed "Take me off it" on
 * 4 Dec), "Back to unassigned", "After she presses Send", "Yes, existing events too". His rulings
 * on 4 Dec: W1 to W12, R1 to R12, and "In the new suite, pin that taking the host off sends and
 * queues nothing." The whole record is docs/tickets/GTC-495.md.
 *
 * LAYERS:
 *  P  the colour rule, pure: before the send as today; after it her rows are amber or green only;
 *     guests unchanged.
 *  T  the top line: her amber counted in none of its parts, her green settled.
 *  W  the words, W1 to W12, exactly; the five key rows untouched; "hand back" nowhere she reads.
 *  R  her room and her strip, rendered: her own board after the send only; a co-host's board and
 *     the board before the send as today.
 *  A  the requests: a PATCH and the existing DELETE on the one assign address; still four
 *     addresses; the route's refusal shown as the route's.
 *  S  the route, read: PATCH for the host only, through the one answer writer.
 *  H  over HTTP to the dev server, with real sessions: an already-sent event reads amber at once
 *     with nothing written; the co-host refused; her yes saved and recorded; the refusals; taking
 *     her off a shared dish, a session dish and a critical one; nothing sent, queued or minted.
 *  X  the replay: her own strip never plays; a guest's still does.
 *  E  every screen agrees: the fridge list, the pop-up and the strip.
 *  D  /demo: the sample is never marked sent, so its host stays as today.
 *
 * Run: npm run test:host-own-items   (requires `npm run dev` on localhost:3000)
 * Destructive to its own created rows only; cleans up in finally.
 */

import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const prisma = new PrismaClient();
const TAG = 'GTC495own';
const BASE = process.env.GLANCE_TEST_BASE_URL ?? 'http://localhost:3000';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ROOT = join(__dirname, '..');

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

/** A check that throws is a red check, never a crashed suite. */
function ok(fn: () => boolean): boolean {
  try {
    return fn() === true;
  } catch {
    return false;
  }
}

function code(rel: string): string {
  try {
    return readFileSync(join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
}

/** Every .ts and .tsx file under a folder, for the structural checks. */
function sourcesUnder(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[] = [];
    try {
      names = readdirSync(join(ROOT, dir));
    } catch {
      return;
    }
    for (const n of names) {
      const p = `${dir}/${n}`;
      if (statSync(join(ROOT, p)).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(n)) out.push(p);
    }
  };
  walk(rel);
  return out;
}

async function main() {
  const createdEventIds: string[] = [];
  const createdPersonIds: string[] = [];
  const createdUserIds: string[] = [];

  // Every module is loaded inside a guard: a module that does not exist yet reads as red checks.
  let S: any = {};
  let ST: any = {};
  let OI: any = {};
  let HO: any = {};
  let A: any = {};
  let R: any = {};
  let RP: any = {};
  let GB: any = {};
  let RD: any = {};
  let PR: any = {};
  for (const [name, load] of [
    ['state', async () => (S = await import('../src/lib/glance/state'))],
    ['strip', async () => (ST = await import('../src/components/glance/strip'))],
    ['own-items', async () => (OI = await import('../src/components/glance/own-items'))],
    ['HostOwnItems', async () => (HO = await import('../src/components/glance/HostOwnItems'))],
    ['actions', async () => (A = await import('../src/lib/glance/actions'))],
    ['read', async () => (R = await import('../src/lib/glance/read'))],
    ['replay', async () => (RP = await import('../src/lib/glance/replay'))],
    ['GlanceBoard', async () => (GB = await import('../src/components/glance/GlanceBoard'))],
    ['reading', async () => (RD = await import('../src/components/glance/reading'))],
    ['print', async () => (PR = await import('../src/lib/print/item-list'))],
  ] as const) {
    try {
      await load();
    } catch (err) {
      console.error(
        `\x1b[31m!\x1b[0m module ${name} failed to load: ${String((err as Error).message).split('\n')[0]}`
      );
    }
  }

  try {
    // ══ P — the colour rule, pure ═══════════════════════════════════════════════════════════
    const NOW = new Date('2026-12-04T12:00:00.000Z');
    const sent = {
      status: 'CONFIRMING' as const,
      sentAt: new Date(NOW.getTime() - 10 * DAY),
      endDate: new Date(NOW.getTime() + 130 * HOUR),
      decideByOffsetHours: null,
      nudgePace: null,
    };
    const notSent = { ...sent, status: 'DRAFT' as const, sentAt: null };
    const liveItem = { dropOffAt: null, decideByOffsetHours: null };
    const expiredItem = { dropOffAt: null, decideByOffsetHours: 200 };
    const host = { isHost: true, exhaustion: null };
    const guest = { isHost: false, exhaustion: null };
    const row = (response: string, item: any = liveItem) => ({
      response,
      item,
      critical: false,
      itemId: `i-${response}`,
      assignmentId: `a-${response}`,
      name: 'n',
    });
    const itemState = (response: string, ctx: any, ev: any, item: any = liveItem) =>
      S.deriveItemState(row(response, item), ev, ctx, NOW);
    const person = (ctx: any, items: any[], ev: any, extra: any = {}) =>
      S.derivePersonState(
        { ...ctx, nudgeMark: null, attendanceAnswer: null, items, ...extra },
        ev,
        NOW
      );

    assert(
      'P',
      'CONTROL: before the send her rows read as today — PENDING green (the pick is the decision), DECLINED red',
      ok(() => {
        const p = itemState('PENDING', host, notSent);
        const d = itemState('DECLINED', host, notSent);
        return p.state === 'GREEN' && p.reason === 'ACCEPTED' && d.state === 'RED';
      })
    );
    assert(
      'P',
      'after the send her unanswered row is AMBER, waiting for her yes (HOST_TO_ANSWER) — R1',
      ok(() => {
        const r = itemState('PENDING', host, sent);
        return r.state === 'AMBER' && r.reason === 'HOST_TO_ANSWER';
      })
    );
    assert(
      'P',
      'after the send her yes is GREEN',
      ok(() => itemState('ACCEPTED', host, sent).state === 'GREEN')
    );
    assert(
      'P',
      'after the send an older No or Maybe on her row reads AMBER, to be answered again — R4',
      ok(
        () =>
          itemState('DECLINED', host, sent).reason === 'HOST_TO_ANSWER' &&
          itemState('MAYBE', host, sent).reason === 'HOST_TO_ANSWER' &&
          itemState('DECLINED', host, sent).state === 'AMBER'
      )
    );
    assert(
      'P',
      'after the send NO red source reaches her rows: decide-by, delivery, exhaustion, a reply, unreachable, opted out — R5',
      ok(() =>
        [
          itemState('MAYBE', host, sent, expiredItem),
          itemState('PENDING', { ...host, delivery: { failure: 'NOT_DELIVERED' } }, sent),
          itemState('PENDING', { ...host, exhaustion: { exhausted: true } }, sent),
          itemState('PENDING', { ...host, reply: { ended: true } }, sent),
          itemState('PENDING', { ...host, chase: { standing: 'CHASE_UNREACHABLE' } }, sent),
          itemState('PENDING', { ...host, chase: { standing: 'EMAIL_OPTED_OUT' } }, sent),
        ].every((r: any) => r.state === 'AMBER' && r.reason === 'HOST_TO_ANSWER')
      )
    );
    assert(
      'P',
      'CONTROL: guests are untouched after the send — PENDING amber (AWAITING_REPLY), DECLINED red, a delivery failure red',
      ok(
        () =>
          itemState('PENDING', guest, sent).reason === 'AWAITING_REPLY' &&
          itemState('DECLINED', guest, sent).state === 'RED' &&
          itemState('PENDING', { ...guest, delivery: { failure: 'NOT_DELIVERED' } }, sent).state ===
            'RED'
      )
    );
    assert(
      'P',
      'hostAnswersHere: the host only, and only when the event has a send time (null and missing both read as not sent)',
      ok(
        () =>
          S.hostAnswersHere({ isHost: true }, sent) === true &&
          S.hostAnswersHere({ isHost: true }, notSent) === false &&
          S.hostAnswersHere({ isHost: true }, { ...sent, sentAt: undefined }) === false &&
          S.hostAnswersHere({ isHost: false }, sent) === false
      )
    );
    assert(
      'P',
      'her strip after the send: amber while any row waits, green once all have her yes, green holding nothing',
      ok(() => {
        const a = person(host, [row('ACCEPTED'), row('PENDING')], sent);
        const g = person(host, [row('ACCEPTED')], sent);
        const empty = person(host, [], sent);
        return (
          a.state === 'AMBER' &&
          JSON.stringify(a.reasons) === '["HOST_TO_ANSWER"]' &&
          g.state === 'GREEN' &&
          empty.state === 'GREEN'
        );
      })
    );
    assert(
      'P',
      'her strip is only ever amber or green after the send: a No on her row, the mark and paused nudges do not turn it red or grey',
      ok(() =>
        [
          person(host, [row('DECLINED'), row('ACCEPTED')], sent),
          person(host, [row('PENDING')], sent, { nudgeMark: 'DONT_CHASE' }),
          person({ ...host, chase: { standing: 'PACE_OFF' } }, [row('PENDING')], sent),
        ].every((p: any) => p.state === 'AMBER')
      )
    );
    assert(
      'P',
      'CONTROL: before the send her strip reads as today — green holding a PENDING row, red holding a No',
      ok(
        () =>
          person(host, [row('PENDING')], notSent).state === 'GREEN' &&
          person(host, [row('DECLINED')], notSent).state === 'RED'
      )
    );

    // ══ T — the top line ════════════════════════════════════════════════════════════════════
    const hostAmber = { state: 'AMBER', reasons: ['HOST_TO_ANSWER'], isHost: true };
    const hostGreen = { state: 'GREEN', reasons: ['ACCEPTED'], isHost: true };
    const guestAmber = { state: 'AMBER', reasons: ['AWAITING_REPLY'], isHost: false };
    assert(
      'T',
      'her amber is counted in none of the three parts; a guest’s amber still is — R3',
      ok(() => {
        const s = S.summarisePeople(S.summaryStatesOf([hostAmber, guestAmber]));
        return s.needYou === 0 && s.withGather === 1 && s.settled === 0;
      })
    );
    assert(
      'T',
      'her green counts as settled, as before',
      ok(() => S.summarisePeople(S.summaryStatesOf([hostGreen])).settled === 1)
    );
    assert(
      'T',
      'THE RULED GAP: with only her amber the line reads "Nothing needs you." (recorded in the ticket)',
      ok(
        () =>
          ST.summaryClauses(S.summarisePeople(S.summaryStatesOf([hostAmber]))).lead ===
          'Nothing needs you.'
      )
    );

    // ══ W — the words, as ruled ═════════════════════════════════════════════════════════════
    assert(
      'W',
      'W1 "Yes", W2 "Take me off it", W4 "Waiting for your yes" and "Confirmed"',
      OI.OWN_YES === 'Yes' &&
        OI.OWN_TAKE_OFF === 'Take me off it' &&
        OI.OWN_STATUS_WAITING === 'Waiting for your yes' &&
        OI.OWN_STATUS_DONE === 'Confirmed'
    );
    assert(
      'W',
      'W5 "I don’t message you about your own items, so answer them here."',
      OI.OWN_WHY_HERE === 'I don’t message you about your own items, so answer them here.'
    );
    assert(
      'W',
      'W6 and W7, as the presses say them: "Saved. The board is catching up." and "It’s unassigned now. The board is catching up."',
      OI.OWN_SAVED === 'Saved. The board is catching up.' &&
        OI.OWN_TAKEN_OFF === 'It’s unassigned now. The board is catching up.' &&
        A.CATCH_UP_NOTE === 'The board is catching up.'
    );
    assert(
      'W',
      'W8, the key’s sixth row in amber: "Yours is amber until you’ve said yes to your own items."',
      OI.OWN_KEY_ROW?.state === 'AMBER' &&
        OI.OWN_KEY_ROW?.words === 'Yours is amber until you’ve said yes to your own items.'
    );
    assert(
      'W',
      'W10, W11 and W12, the route’s refusals',
      OI.OWN_NOT_YOURS === 'That item isn’t yours to answer.' &&
        OI.OWN_NOT_YET === 'You can answer your own items once the invitations have gone.' &&
        OI.OWN_YES_ONLY === 'Only a yes can be saved here.'
    );
    assert(
      'W',
      'CONTROL: the five ruled key rows are untouched (amber still "I’m looking after them: I’ve asked, and I’ll follow up.")',
      ok(
        () =>
          ST.COLOUR_KEY.length === 5 &&
          ST.COLOUR_KEY[1].state === 'AMBER' &&
          ST.COLOUR_KEY[1].words === 'I’m looking after them: I’ve asked, and I’ll follow up.'
      )
    );

    // ══ R — her room and her strip, rendered ════════════════════════════════════════════════
    const item = (over: any) => ({
      itemId: 'it',
      assignmentId: 'as',
      name: 'Pavlova',
      critical: false,
      kind: 'ITEM',
      teamId: 'tm',
      quantityAmount: null,
      quantityUnit: null,
      quantityUnitCustom: null,
      state: 'AMBER',
      reason: 'HOST_TO_ANSWER',
      decideByAt: null,
      ...over,
    });
    const strip = (over: any) => ({
      personEventId: 'pe',
      personId: 'p',
      name: 'Kate',
      isHost: false,
      householdRole: 'PRIMARY_CONTACT',
      nudgeMark: null,
      attendanceAnswer: null,
      state: 'AMBER',
      reasons: ['AWAITING_REPLY'],
      items: [],
      nextNudgeAt: null,
      ...over,
    });
    const kate = strip({
      personEventId: 'pe-kate',
      personId: 'p-kate',
      name: 'Kate',
      isHost: true,
      reasons: ['HOST_TO_ANSWER'],
      items: [
        item({ itemId: 'i-ham', name: 'Ham', critical: true }),
        item({ itemId: 'i-pav', name: 'Pavlova', state: 'GREEN', reason: 'ACCEPTED' }),
      ],
    });
    const ana = strip({
      personEventId: 'pe-ana',
      personId: 'p-ana',
      name: 'Ana',
      items: [item({ itemId: 'i-bread', name: 'Bread', reason: 'AWAITING_REPLY' })],
    });
    const glance = (who: any) => ({
      eventId: 'ev',
      hostPersonId: 'p-kate',
      asOf: NOW.toISOString(),
      summary: { needYou: 0, withGather: 1, settled: 0 },
      households: [
        {
          householdId: 'hh-kate',
          primaryContactName: 'Kate',
          isHostHousehold: true,
          members: [who],
        },
        {
          householdId: 'hh-ana',
          primaryContactName: 'Ana',
          isHostHousehold: false,
          members: [ana],
        },
      ],
      unhoused: [],
      unassignedCritical: [],
      unassignedOrdinaryCount: 0,
    });
    const board = (actorRole: string, afterPress: boolean, who: any = kate) => {
      try {
        return renderToStaticMarkup(
          createElement(GB.default, {
            glance: glance(who),
            eventName: `${TAG} board`,
            actorRole,
            eventDate: 'Thursday 25 December',
            stickyReversals: [],
            now: NOW,
            afterPress,
          })
        );
      } catch (err) {
        console.error(
          `\x1b[31m!\x1b[0m the board threw: ${String((err as Error).message).split('\n')[0]}`
        );
        return '';
      }
    };
    const stripOf = (html: string, personEventId: string) => {
      const at = html.indexOf(`data-person-event-id="${personEventId}"`);
      if (at < 0) return '';
      const open = html.lastIndexOf('<', at);
      return html.slice(open, html.indexOf('>', at) + 1);
    };
    const hostBoard = board('HOST', true);
    const cohostBoard = board('COHOST', true);
    const beforeBoard = board('HOST', false);

    assert(
      'R',
      'on her own board after the send her strip opens HER room (data-strip-own), amber, in her "You" card',
      ok(() => {
        const s = stripOf(hostBoard, 'pe-kate');
        return (
          /data-strip-own=""/.test(s) &&
          !/data-strip-reading/.test(s) &&
          /data-strip-state="AMBER"/.test(s) &&
          s.includes(ST.STRIP_TONE.AMBER.className)
        );
      })
    );
    assert(
      'R',
      'CONTROL: a guest’s amber strip on the same board still opens the ordinary reading room',
      ok(() => {
        const s = stripOf(hostBoard, 'pe-ana');
        return /data-strip-reading=""/.test(s) && !/data-strip-own/.test(s);
      })
    );
    assert(
      'R',
      'W8 shows as a sixth key row on her own board after the send, beside the five ruled rows — R12',
      ok(
        () =>
          (hostBoard.match(/data-colour-key-row=/g) ?? []).length === 5 &&
          /data-colour-key-own=""/.test(hostBoard) &&
          hostBoard.includes('Yours is amber until you’ve said yes to your own items.')
      )
    );
    assert(
      'R',
      'a co-host’s board: the same amber, the ordinary read-only room, no key row for it — R2 (a ruled gap)',
      ok(() => {
        const s = stripOf(cohostBoard, 'pe-kate');
        return (
          /data-strip-reading=""/.test(s) &&
          /data-strip-state="AMBER"/.test(s) &&
          !/data-strip-own/.test(cohostBoard) &&
          !/data-colour-key-own/.test(cohostBoard)
        );
      })
    );
    assert(
      'R',
      'before the send nothing changes: no room of her own and no sixth key row — R1',
      ok(
        () =>
          beforeBoard.length > 0 &&
          !/data-strip-own/.test(beforeBoard) &&
          !/data-colour-key-own/.test(beforeBoard)
      )
    );
    const panel = (rows: any[], note: any = null) => {
      try {
        return renderToStaticMarkup(
          createElement(HO.OwnItemsPanel, {
            name: 'Kate',
            rows,
            busy: null,
            note,
            onYes: () => {},
            onTakeOff: () => {},
            onClose: () => {},
          })
        );
      } catch {
        return '';
      }
    };
    const kateRows = ok(() => Array.isArray(OI.ownRowsOf(kate))) ? OI.ownRowsOf(kate) : [];
    const amberPanel = panel(kateRows);
    assert(
      'R',
      'her room, amber: her name, "Waiting for your yes", W5, and each item with "Yes" and "Take me off it"',
      ok(
        () =>
          amberPanel.includes('>Kate<') &&
          amberPanel.includes('Waiting for your yes') &&
          amberPanel.includes('I don’t message you about your own items, so answer them here.') &&
          (amberPanel.match(/data-own-press="yes"/g) ?? []).length === 2 &&
          (amberPanel.match(/>Take me off it</g) ?? []).length === 2 &&
          (amberPanel.match(/>Yes</g) ?? []).length === 2
      )
    );
    assert(
      'R',
      'a row she has said yes to keeps both buttons, with Yes marked (as on the guest page)',
      ok(
        () =>
          /data-own-row="i-pav" data-own-yes="yes"/.test(amberPanel) &&
          /data-own-row="i-ham" data-own-yes="no"/.test(amberPanel) &&
          (amberPanel.match(/aria-pressed="true"/g) ?? []).length === 1
      )
    );
    const greenPanel = panel(
      kateRows.map((r: any) => ({ ...r, yes: true })),
      { ok: true, text: 'Saved. The board is catching up.' }
    );
    assert(
      'R',
      'her room, all yes: "Confirmed", no W5, and the press’s own words (W6)',
      ok(
        () =>
          greenPanel.includes('Confirmed') &&
          !greenPanel.includes('I don’t message you') &&
          greenPanel.includes('Saved. The board is catching up.')
      )
    );
    assert(
      'R',
      'her room holding nothing says the existing "Bringing nothing."',
      ok(() => panel([]).includes('Bringing nothing.'))
    );
    assert(
      'R',
      'nothing she reads says "hand back", and her room never says the guests’ "No answer yet"',
      ok(
        () =>
          [hostBoard, amberPanel, greenPanel].every(
            (h) => h.length > 0 && !/hand(ed)? ?back/i.test(stripTags(h))
          ) && !amberPanel.includes('No answer yet')
      )
    );

    // ══ A — the requests ════════════════════════════════════════════════════════════════════
    assert(
      'A',
      'Yes is a PATCH of {response: ACCEPTED} to the one assign address — R8',
      ok(() => {
        const r = A.ownYesRequest('e1', { itemId: 'i1' });
        return (
          r.url === '/api/events/e1/items/i1/assign' &&
          r.method === 'PATCH' &&
          JSON.stringify(r.body) === '{"response":"ACCEPTED"}'
        );
      })
    );
    assert(
      'A',
      'Take me off it is the same address’s existing DELETE, with no reason (no why box) — R7',
      ok(() => {
        const r = A.takeMeOffRequest('e1', { itemId: 'i1' });
        return (
          r.url === '/api/events/e1/items/i1/assign' &&
          r.method === 'DELETE' &&
          JSON.stringify(r.body) === '{}'
        );
      })
    );
    // Comments stripped first, exactly as tests/glance-actions-test.ts reads the same file.
    const actionsSrc = code('src/lib/glance/actions.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert(
      'A',
      'the board still names exactly four /api/ addresses, the assign one among them',
      ok(() => {
        const paths = [...actionsSrc.matchAll(/`\/api\/[^`]*`/g)].map((m) => m[0]);
        return paths.length === 4 && paths.some((p) => /items\/\$\{[^}]+\}\/assign/.test(p));
      })
    );
    const spy = (status: number, body: unknown) => {
      const calls: Array<{ url: string; method: string }> = [];
      const fetchImpl = async (url: string, init: any) => {
        calls.push({ url, method: init?.method });
        return new Response(JSON.stringify(body), { status });
      };
      return { calls, fetchImpl };
    };
    const yesSpy = spy(200, { success: true });
    const offSpy = spy(200, { success: true });
    const refusedSpy = spy(403, { error: 'That item isn’t yours to answer.' });
    let yesOut: any = null;
    let offOut: any = null;
    let refusedOut: any = null;
    try {
      yesOut = await A.answerOwnItem(
        'e1',
        { itemId: 'i1', name: 'Ham' },
        { fetchImpl: yesSpy.fetchImpl }
      );
      offOut = await A.takeMeOff(
        'e1',
        { itemId: 'i1', name: 'Ham' },
        { fetchImpl: offSpy.fetchImpl }
      );
      refusedOut = await A.answerOwnItem(
        'e1',
        { itemId: 'i1', name: 'Ham' },
        { fetchImpl: refusedSpy.fetchImpl }
      );
    } catch {
      /* the checks below read as red */
    }
    assert(
      'A',
      'a yes makes one PATCH, says W6 and asks the board to catch up; Take me off it one DELETE, says W7',
      ok(
        () =>
          yesSpy.calls.length === 1 &&
          yesSpy.calls[0].method === 'PATCH' &&
          yesOut.ok === true &&
          yesOut.note === 'Saved. The board is catching up.' &&
          yesOut.movedBoard === true &&
          offSpy.calls.length === 1 &&
          offSpy.calls[0].method === 'DELETE' &&
          offOut.note === 'It’s unassigned now. The board is catching up.'
      )
    );
    assert(
      'A',
      'the route’s refusal is shown as the route’s own words (W10)',
      ok(() => refusedOut.ok === false && refusedOut.error === 'That item isn’t yours to answer.')
    );
    const roomSrc = code('src/components/glance/HostOwnItems.tsx');
    assert(
      'A',
      'her room names no address of its own, presses through the board’s actions, and asks for the refresh — R9',
      roomSrc.length > 0 &&
        !/\/api\//.test(roomSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')) &&
        /answerOwnItem/.test(roomSrc) &&
        /takeMeOff/.test(roomSrc) &&
        /dispatchEvent\(new Event\(GLANCE_REFRESH_EVENT\)\)/.test(roomSrc)
    );

    // ══ S — the route, read ═════════════════════════════════════════════════════════════════
    const routeSrc = code('src/app/api/events/[id]/items/[itemId]/assign/route.ts');
    const patchSrc = routeSrc.slice(routeSrc.indexOf('export async function PATCH'));
    assert(
      'S',
      'the assign route has a PATCH for the host only; its POST and DELETE keep host, co-host and coordinator',
      /export async function PATCH/.test(routeSrc) &&
        /requireEventRole\(eventId, \['HOST'\]\)/.test(patchSrc) &&
        (routeSrc.match(/requireEventRole\(eventId, \['HOST', 'COHOST', 'COORDINATOR'\]\)/g) ?? [])
          .length === 2
    );
    assert(
      'S',
      'her yes is written by the one answer writer, recordAssignmentAnswer, and the refusals are W10 to W12',
      /recordAssignmentAnswer\(/.test(patchSrc) &&
        /OWN_NOT_YOURS/.test(patchSrc) &&
        /OWN_NOT_YET/.test(patchSrc) &&
        /OWN_YES_ONLY/.test(patchSrc)
    );
    assert(
      'S',
      'route-classifications.json lists PATCH for the assign route, still a session route',
      ok(() => {
        const list = JSON.parse(code('route-classifications.json'));
        const entry = list.find(
          (r: any) => r.filePath === 'src/app/api/events/[id]/items/[itemId]/assign/route.ts'
        );
        return (
          JSON.stringify(entry.methods) === '["POST","DELETE","PATCH"]' &&
          entry.authType === 'SESSION'
        );
      })
    );

    // ══ H — over HTTP, with real sessions ═══════════════════════════════════════════════════
    let probe = 0;
    try {
      probe = (await fetch(`${BASE}/api/events/none/glance`)).status;
    } catch {
      probe = 0;
    }
    assert(
      'H',
      `the dev server is healthy on ${BASE} — the glance route answers 401`,
      probe === 401
    );

    const now = new Date();
    const stamp = Date.now();
    const session = async (label: string) => {
      const user = await prisma.user.create({
        data: { email: `${TAG}-${label}-${stamp}@example.com` },
      });
      createdUserIds.push(user.id);
      const token = randomBytes(24).toString('hex');
      await prisma.session.create({
        data: { userId: user.id, token, expiresAt: new Date(now.getTime() + DAY) },
      });
      return { user, cookie: `session=${token}` };
    };
    const hostS = await session('host');
    const coS = await session('cohost');
    const hostPerson = await prisma.person.create({
      data: {
        name: `${TAG} Kate`,
        email: `${TAG}-kate-${stamp}@example.com`,
        userId: hostS.user.id,
      },
    });
    const ana2 = await prisma.person.create({
      data: { name: `${TAG} Ana`, email: `${TAG}-ana-${stamp}@example.com` },
    });
    createdPersonIds.push(hostPerson.id, ana2.id);

    const makeEvent = async (label: string, sentAt: Date | null) => {
      const ev = await prisma.event.create({
        data: {
          name: `${TAG} ${label}`,
          startDate: new Date(now.getTime() + 100 * HOUR),
          endDate: new Date(now.getTime() + 130 * HOUR),
          hostId: hostPerson.id,
          status: sentAt ? 'CONFIRMING' : 'DRAFT',
          sentAt,
        },
      });
      createdEventIds.push(ev.id);
      await prisma.eventRole.create({
        data: { userId: hostS.user.id, eventId: ev.id, role: 'HOST' },
      });
      await prisma.eventRole.create({
        data: { userId: coS.user.id, eventId: ev.id, role: 'COHOST' },
      });
      const team = await prisma.team.create({ data: { eventId: ev.id, name: `${TAG} Mains` } });
      const hh = await prisma.household.create({ data: { eventId: ev.id } });
      await prisma.personEvent.create({
        data: {
          personId: hostPerson.id,
          eventId: ev.id,
          role: 'HOST',
          householdId: hh.id,
          householdRole: 'PRIMARY_CONTACT',
        },
      });
      await prisma.personEvent.create({
        data: { personId: ana2.id, eventId: ev.id, role: 'PARTICIPANT', teamId: team.id, sentAt },
      });
      return { ev, team };
    };
    // Sent three days ago, before this ticket: the already-sent case (R1, "existing events too").
    const { ev, team } = await makeEvent('sent', new Date(now.getTime() - 3 * DAY));
    const { ev: draft, team: draftTeam } = await makeEvent('draft', null);
    const day = await prisma.day.create({
      data: { name: `${TAG} lunch`, date: new Date(now.getTime() + 110 * HOUR), eventId: ev.id },
    });
    const give = async (
      teamId: string,
      personId: string,
      name: string,
      response: any,
      extra: any = {}
    ) => {
      const it = await prisma.item.create({
        data: { teamId, name: `${TAG} ${name}`, kind: 'ITEM', status: 'ASSIGNED', ...extra },
      });
      const as = await prisma.assignment.create({ data: { itemId: it.id, personId, response } });
      return { it, as };
    };
    const ham = await give(team.id, hostPerson.id, 'Ham', 'PENDING', { critical: true });
    const salad = await give(team.id, hostPerson.id, 'Salad', 'DECLINED');
    // A shared dish is one copy per person (GTC-472): her share and Ana's.
    const trifleHers = await give(team.id, hostPerson.id, 'Trifle', 'PENDING', {
      quantityAmount: 1,
      quantityUnit: 'L',
    });
    const trifleAnas = await give(team.id, ana2.id, 'Trifle', 'ACCEPTED', {
      quantityAmount: 1,
      quantityUnit: 'L',
    });
    const lunchDish = await give(team.id, hostPerson.id, 'Rolls', 'PENDING', { dayId: day.id });
    const anaBread = await give(team.id, ana2.id, 'Bread', 'PENDING');
    const draftDish = await give(draftTeam.id, hostPerson.id, 'Cake', 'PENDING');

    const counts = async () =>
      JSON.stringify([
        await prisma.outboundMessage.count(),
        await prisma.accessToken.count({ where: { personId: hostPerson.id } }),
        await prisma.inviteEvent.count({ where: { personId: hostPerson.id } }),
      ]);
    const sentAtStart = await counts();
    const auditCount = () => prisma.auditEntry.count({ where: { eventId: ev.id } });
    const responses = async () =>
      JSON.stringify(
        await prisma.assignment.findMany({
          where: { item: { team: { eventId: ev.id } } },
          orderBy: { id: 'asc' },
          select: { id: true, response: true },
        })
      );

    const kateOn = (g: any) =>
      [...g.households.flatMap((h: any) => h.members), ...g.unhoused].find(
        (p: any) => p.personId === hostPerson.id
      );
    const before = await responses();
    const auditBefore = await auditCount();
    const g0 = await R.readEventGlance(prisma, ev.id, now);
    assert(
      'H',
      'an event sent before this ticket reads her AMBER at once, waiting for her yes, and reading it writes nothing — R1',
      ok(() => {
        const k = kateOn(g0);
        return k.state === 'AMBER' && k.reasons.includes('HOST_TO_ANSWER');
      }) &&
        (await responses()) === before &&
        (await auditCount()) === auditBefore
    );
    assert(
      'H',
      'the top line leaves her amber out: Ana’s amber is the one "I’m looking after", and she is not "settled" — R3',
      ok(() => g0.summary.withGather === 1 && g0.summary.needYou === 0 && g0.summary.settled === 0)
    );

    const http = async (method: string, url: string, cookie: string | null, body?: unknown) => {
      try {
        const res = await fetch(`${BASE}${url}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        let json: any = null;
        try {
          json = await res.json();
        } catch {
          json = null;
        }
        return { status: res.status, json };
      } catch {
        return { status: 0, json: null };
      }
    };
    const assignUrl = (eventId: string, itemId: string) =>
      `/api/events/${eventId}/items/${itemId}/assign`;
    const YES = { response: 'ACCEPTED' };

    const poll = await http('GET', `/api/events/${ev.id}/glance`, hostS.cookie);
    assert(
      'H',
      'the board’s poll reads the same rule: her strip amber in the live payload — R9',
      ok(() => kateOn(poll.json).state === 'AMBER')
    );

    const coYes = await http('PATCH', assignUrl(ev.id, ham.it.id), coS.cookie, YES);
    assert(
      'H',
      'a co-host cannot press her yes: 403, and her row is unchanged — R2',
      coYes.status === 403 && (await responses()) === before
    );

    const yes1 = await http('PATCH', assignUrl(ev.id, ham.it.id), hostS.cookie, YES);
    const hamAfter = await prisma.assignment.findUnique({ where: { id: ham.as.id } });
    const yesLines = await prisma.auditEntry.findMany({
      where: { eventId: ev.id, actionType: 'ACCEPT_ASSIGNMENT', targetId: ham.as.id },
    });
    assert(
      'H',
      'her yes is saved in the field that already holds answers, and her history reads "ACCEPT ASSIGNMENT", "Accepted <item>", by her',
      yes1.status === 200 &&
        hamAfter?.response === 'ACCEPTED' &&
        yesLines.length === 1 &&
        yesLines[0].details === `Accepted ${TAG} Ham` &&
        yesLines[0].actorId === hostPerson.id
    );
    const auditAfterYes = await auditCount();
    const yes2 = await http('PATCH', assignUrl(ev.id, ham.it.id), hostS.cookie, YES);
    assert(
      'H',
      'a repeat yes changes nothing: 200 and no second history line',
      yes2.status === 200 && (await auditCount()) === auditAfterYes
    );

    const beforeRefusals = await responses();
    const no = await http('PATCH', assignUrl(ev.id, salad.it.id), hostS.cookie, {
      response: 'DECLINED',
    });
    const notHers = await http('PATCH', assignUrl(ev.id, anaBread.it.id), hostS.cookie, YES);
    const tooEarly = await http('PATCH', assignUrl(draft.id, draftDish.it.id), hostS.cookie, YES);
    assert(
      'H',
      'the refusals, each in its ruled words and writing nothing: anything but a yes (W12), a guest’s item (W10), before the send (W11)',
      no.status === 400 &&
        no.json?.error === 'Only a yes can be saved here.' &&
        notHers.status === 403 &&
        notHers.json?.error === 'That item isn’t yours to answer.' &&
        tooEarly.status === 409 &&
        tooEarly.json?.error === 'You can answer your own items once the invitations have gone.' &&
        (await responses()) === beforeRefusals &&
        (await prisma.assignment.findUnique({ where: { id: draftDish.as.id } }))?.response ===
          'PENDING'
    );

    const offShared = await http('DELETE', assignUrl(ev.id, trifleHers.it.id), hostS.cookie, {});
    const hersNow = await prisma.item.findUnique({
      where: { id: trifleHers.it.id },
      include: { assignment: true },
    });
    const anasNow = await prisma.item.findUnique({
      where: { id: trifleAnas.it.id },
      include: { assignment: true },
    });
    assert(
      'H',
      'Take me off it on a shared dish: only her share leaves her, keeping its amount; Ana keeps hers; nothing re-split — R7',
      offShared.status === 200 &&
        hersNow !== null &&
        hersNow.assignment === null &&
        hersNow.quantityAmount === 1 &&
        anasNow?.assignment?.personId === ana2.id &&
        anasNow?.assignment?.response === 'ACCEPTED' &&
        anasNow?.quantityAmount === 1
    );
    const offLunch = await http('DELETE', assignUrl(ev.id, lunchDish.it.id), hostS.cookie, {});
    const lunchNow = await prisma.item.findUnique({
      where: { id: lunchDish.it.id },
      include: { assignment: true },
    });
    assert(
      'H',
      'Take me off it on a session dish: unassigned, and still in its session — R7',
      offLunch.status === 200 && lunchNow?.assignment === null && lunchNow?.dayId === day.id
    );
    const offLines = await prisma.auditEntry.findMany({
      where: { eventId: ev.id, actionType: 'DELETE_ASSIGNMENT' },
    });
    assert(
      'H',
      'each take-off is in her history as today’s DELETE ASSIGNMENT, by her, with no reason asked — W9',
      offLines.length === 2 &&
        offLines.every((l) => l.reason === null && l.actorId === hostPerson.id)
    );

    await http('PATCH', assignUrl(ev.id, salad.it.id), hostS.cookie, YES);
    const g1 = await R.readEventGlance(prisma, ev.id, now);
    assert(
      'H',
      'once every item still hers has her yes (an older No included), her strip is GREEN and counts as settled',
      ok(() => kateOn(g1).state === 'GREEN' && g1.summary.settled >= 1)
    );
    assert(
      'H',
      'CONTROL: Ana is untouched — her bread still amber, her trifle share still hers',
      ok(() => {
        const a = [...g1.households.flatMap((h: any) => h.members), ...g1.unhoused].find(
          (p: any) => p.personId === ana2.id
        );
        return a.state === 'AMBER' && a.items.length === 2;
      })
    );

    const offCritical = await http('DELETE', assignUrl(ev.id, ham.it.id), hostS.cookie, {});
    const g2 = await R.readEventGlance(prisma, ev.id, now);
    assert(
      'H',
      'Take me off it on a critical item: it shows in the critical line on the next read — R7 (the live refresh waits, a ruled gap)',
      offCritical.status === 200 &&
        ok(() => g2.unassignedCritical.some((c: any) => c.itemId === ham.it.id))
    );
    assert(
      'H',
      'NOTHING SENT, QUEUED OR MINTED for her across every press, take-offs included (onAssignmentReleased queues nothing) — Ruling 5 stands',
      (await counts()) === sentAtStart
    );

    // ══ X — the replay ══════════════════════════════════════════════════════════════════════
    assert(
      'X',
      'her own strip never plays in the replay, for anyone; a guest’s same change still plays — R9, Ruling 22',
      ok(() => {
        const nowG = {
          ...glance(
            strip({
              ...kate,
              state: 'GREEN',
              reasons: ['ACCEPTED'],
              items: [item({ state: 'GREEN', reason: 'ACCEPTED', assignmentId: 'as-kate' })],
            })
          ),
        };
        nowG.households[1].members = [
          strip({
            ...ana,
            state: 'GREEN',
            reasons: ['ACCEPTED'],
            items: [
              item({
                itemId: 'i-bread',
                state: 'GREEN',
                reason: 'ACCEPTED',
                assignmentId: 'as-ana',
              }),
            ],
          }),
        ];
        const past = {
          // Her past row is an older No: red to green would play a step under the old rule.
          responseAt: new Map([
            ['as-kate', 'DECLINED'],
            ['as-ana', 'PENDING'],
          ]),
          absentAt: new Set(),
          changedSince: new Map([
            ['as-kate', 1],
            ['as-ana', 2],
          ]),
          clockAt: new Map(),
          attendanceAt: new Map([
            ['pe-kate', null],
            ['pe-ana', null],
          ]),
          ambiguous: new Set(),
        };
        const r = RP.deriveReplay(nowG, past, sent, new Date(NOW.getTime() - DAY), NOW);
        const ids = r.steps.map((s: any) => s.personEventId);
        return !ids.includes('pe-kate') && ids.includes('pe-ana');
      })
    );

    // ══ E — every screen agrees ═════════════════════════════════════════════════════════════
    assert(
      'E',
      'her yes reads the same everywhere: the fridge list "Confirmed", the co-host’s pop-up "Confirmed", her strip green',
      ok(() => {
        const html = PR.itemListHtml({
          eventName: 'x',
          eventDate: 'y',
          items: [
            {
              name: 'Ham',
              quantityAmount: null,
              quantityUnit: null,
              quantityUnitCustom: null,
              quantityText: null,
              team: { name: 'Mains', displayOrder: 0 },
              assignment: { response: 'ACCEPTED', person: { name: 'Kate' } },
              marks: [],
            },
          ],
        });
        const green = strip({ ...kate, state: 'GREEN', reasons: ['ACCEPTED'] });
        return (
          html.includes('Confirmed') &&
          RD.readingPanelFor(green, NOW).status === 'Confirmed' &&
          S.derivePersonState(
            { ...host, nudgeMark: null, attendanceAnswer: null, items: [row('ACCEPTED')] },
            sent,
            NOW
          ).state === 'GREEN'
        );
      })
    );
    assert(
      'E',
      'and before it, the same everywhere: the fridge list "Pending", the co-host’s pop-up "No answer yet", her strip amber',
      ok(() => {
        const html = PR.itemListHtml({
          eventName: 'x',
          eventDate: 'y',
          items: [
            {
              name: 'Ham',
              quantityAmount: null,
              quantityUnit: null,
              quantityUnitCustom: null,
              quantityText: null,
              team: { name: 'Mains', displayOrder: 0 },
              assignment: { response: 'PENDING', person: { name: 'Kate' } },
              marks: [],
            },
          ],
        });
        return (
          html.includes('Pending') &&
          RD.readingPanelFor(kate, NOW).status === 'No answer yet' &&
          RD.readingPanelFor(kate, NOW).nudge === null &&
          S.derivePersonState(
            { ...host, nudgeMark: null, attendanceAnswer: null, items: [row('PENDING')] },
            sent,
            NOW
          ).state === 'AMBER'
        );
      })
    );

    // ══ D — /demo ═══════════════════════════════════════════════════════════════════════════
    assert(
      'D',
      '/demo: nothing under src/lib/demo gives an event a send time, so the sample’s host stays as today — R11',
      ok(() => {
        const files = sourcesUnder('src/lib/demo');
        const setsSent = files.some((f) =>
          /\bsentAt:\s*(?!null\b)[^,}\s]/.test(
            code(f)
              .replace(/\/\*[\s\S]*?\*\//g, '')
              .replace(/\/\/.*$/gm, '')
          )
        );
        return files.length > 0 && !setsSent;
      })
    );
  } finally {
    for (const eventId of createdEventIds) {
      await prisma.inviteEvent.deleteMany({ where: { eventId } });
      await prisma.auditEntry.deleteMany({ where: { eventId } }).catch(() => {});
      await prisma.assignment.deleteMany({ where: { item: { team: { eventId } } } });
      await prisma.item.deleteMany({ where: { team: { eventId } } });
      await prisma.day.deleteMany({ where: { eventId } }).catch(() => {});
      await prisma.team.deleteMany({ where: { eventId } });
      await prisma.accessToken.deleteMany({ where: { eventId } });
      await prisma.personEvent.deleteMany({ where: { eventId } });
      await prisma.household.deleteMany({ where: { eventId } });
      await prisma.eventRole.deleteMany({ where: { eventId } });
      await prisma.event.delete({ where: { id: eventId } }).catch(() => {});
    }
    if (createdPersonIds.length) {
      await prisma.auditEntry.deleteMany({ where: { actorId: { in: createdPersonIds } } });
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
  console.log(
    '\x1b[32mGREEN — the host answers her own items on the board; nothing is sent to her.\x1b[0m'
  );
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
