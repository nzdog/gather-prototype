/**
 * [[GTC-495]] — THE HOST'S OWN ITEMS, ANSWERED ON HER BOARD. The words and the rows, pure.
 *
 * The founder (3 Dec 2026): "I reckon in app and the same green card and the same colours inside a
 * strip or button in the card to tell her if she's pending, confirmed or (and this probably won't
 * happen) handed it back." Her strip sits in her sage-green "You" card as before; after the send it
 * is amber while any item of hers waits for her yes, and tapping it opens THIS room: her items, each
 * with "Yes" and "Take me off it". Gather never messages her (GTC-256 Ruling 5 stands).
 *
 * ⚠ ONE PLACE FOR EVERY SENTENCE A HOST READS HERE (W1 to W12, ruled 4 Dec 2026), the route's three
 * refusals included, so the button, the board and the route cannot drift apart. No React, no
 * Prisma: the route imports the refusals from here and `tests/host-own-items-test.tsx` pins them.
 *
 * ⚠ "HAND BACK" IS NOT USED HERE, by ruling: on this board it already means handing a guest back to
 * Gather ("Handed back. I'll send the next one soon.") and, in the red why-line and the search, a
 * guest's No. The second button is "Take me off it".
 */
import type { AssignActorRole } from '@/lib/assignment/same-team';
import type { GlancePerson, PersonState } from '@/lib/glance/state';
import { quantityLabel } from './reading';

/** W1 — the yes button: the guests' own word. */
export const OWN_YES = 'Yes';
/** W2 — the second button. Takes her off the item; it goes back on the unassigned list. */
export const OWN_TAKE_OFF = 'Take me off it';
/** W4 — the status line, amber. */
export const OWN_STATUS_WAITING = 'Waiting for your yes';
/** W4 — the status line, green. The reading room's own word for green, reused. */
export const OWN_STATUS_DONE = 'Confirmed';
/** W5 — under the status line, amber only. */
export const OWN_WHY_HERE = 'I don’t message you about your own items, so answer them here.';
/** W6 — after Yes. Composed in `actions.ts` from `CATCH_UP_NOTE`; pinned whole here. */
export const OWN_SAVED = 'Saved. The board is catching up.';
/** W7 — after Take me off it. Composed in `actions.ts` from `CATCH_UP_NOTE`; pinned whole here. */
export const OWN_TAKEN_OFF = 'It’s unassigned now. The board is catching up.';
/**
 * W8 — the colour key's sixth row, in amber, on her own board after the send only (R12). The five
 * ruled rows in `COLOUR_KEY` are untouched.
 */
export const OWN_KEY_ROW: { state: PersonState; words: string } = {
  state: 'AMBER',
  words: 'Yours is amber until you’ve said yes to your own items.',
};
/** W10 — the route's refusal when the item is not hers (another person's, or nobody's). */
export const OWN_NOT_YOURS = 'That item isn’t yours to answer.';
/** W11 — the route's refusal before the send. */
export const OWN_NOT_YET = 'You can answer your own items once the invitations have gone.';
/** W12 — the route's refusal for anything but a yes. */
export const OWN_YES_ONLY = 'Only a yes can be saved here.';
/** Reused, unchanged: the reading room's words for an empty pop-up. */
export const OWN_NOTHING = 'Bringing nothing.';

/**
 * R2 and R12 — IS HER ROOM ON THIS BOARD AT ALL? Only the host's own board (a co-host's board opens
 * the ordinary read-only pop-up), and only after the send (`afterPress`, the same fact R1 reads).
 */
export function ownRoomOn(actorRole: AssignActorRole, afterPress: boolean): boolean {
  return actorRole === 'HOST' && afterPress;
}

/**
 * Does THIS strip open her room? Her own strip, amber or green — the only two states it can have
 * after the send (`hostAnswersHere` in `state.ts`). An OUT host keeps the ordinary room.
 */
export function opensOwnRoom(person: Pick<GlancePerson, 'isHost' | 'state'>): boolean {
  return person.isHost && (person.state === 'AMBER' || person.state === 'GREEN');
}

/** One of her items, as the room shows it. */
export interface OwnRow {
  itemId: string;
  name: string;
  /** Already formatted, as the reading room's rows are. */
  quantity: string | null;
  critical: boolean;
  session?: string;
  /** Has she said yes to it? After the send her row is green exactly when it is ACCEPTED. */
  yes: boolean;
}

export interface OwnRoom {
  /** W3 — her name, as on every pop-up. */
  name: string;
  /** W4. */
  status: string;
  /** W5 while she is amber; none once she is green. */
  note: string | null;
  rows: OwnRow[];
}

export function ownRowsOf(person: Pick<GlancePerson, 'items'>): OwnRow[] {
  return person.items.map((row) => ({
    itemId: row.itemId,
    name: row.name,
    quantity: quantityLabel(row),
    critical: row.critical,
    ...(row.session ? { session: row.session } : {}),
    yes: row.state === 'GREEN',
  }));
}

export function ownRoomFor(person: Pick<GlancePerson, 'name' | 'state' | 'items'>): OwnRoom {
  const waiting = person.state === 'AMBER';
  return {
    name: person.name,
    status: waiting ? OWN_STATUS_WAITING : OWN_STATUS_DONE,
    note: waiting ? OWN_WHY_HERE : null,
    rows: ownRowsOf(person),
  };
}

/** After a press, what the room shows: the rows still hers, with the yes marks as pressed. */
export function ownRowsAfter(
  rows: readonly OwnRow[],
  saidYes: ReadonlySet<string>,
  takenOff: ReadonlySet<string>
): OwnRow[] {
  return rows
    .filter((r) => !takenOff.has(r.itemId))
    .map((r) => (saidYes.has(r.itemId) ? { ...r, yes: true } : r));
}

/** The status line for the rows as they now stand: green words once every row left has her yes. */
export function ownStatusOf(rows: readonly OwnRow[]): { status: string; note: string | null } {
  const waiting = rows.some((r) => !r.yes);
  return {
    status: waiting ? OWN_STATUS_WAITING : OWN_STATUS_DONE,
    note: waiting ? OWN_WHY_HERE : null,
  };
}
