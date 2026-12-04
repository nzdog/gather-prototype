'use client';

/**
 * [[GTC-495]] — HER OWN ITEMS, ANSWERED ON HER BOARD. The one room on the board where the host
 * answers for herself.
 *
 * After the send her strip (in her sage-green "You" card) is amber while any item of hers waits for
 * her yes. On HER OWN board it opens this room, not the reading room: her items, each with "Yes" and
 * "Take me off it". A co-host's board opens the ordinary read-only room for her strip (R2), and
 * before the send nothing here exists (R1). `own-items.ts` holds every word and decides when.
 *
 * ⚠ IT IS NOT `GlancePersonReading`, WHICH HAS NO CONTROLS AT ALL and must keep none: that file's
 * header records why a control added there returns two bugs with nothing failing. This room is a
 * sibling with the reading room's look, and only ever for the host's own strip.
 *
 * ⚠ IT NAMES NO ADDRESS. Both presses go through `src/lib/glance/actions.ts` (`answerOwnItem`, a
 * PATCH, and `takeMeOff`, the assign route's existing DELETE), so the board still names four
 * `/api/` addresses, and the route's own guards decide (host only, her own item, after the send,
 * a yes only).
 *
 * ⚠ A PRESS ASKS THE BOARD TO REFRESH AT ONCE (R9), as a Move does: `GLANCE_REFRESH_EVENT`. The
 * strip's tint and the top line follow from the server's next read. A critical item she takes off
 * herself shows in the critical line on the next load (a known gap, recorded in the ticket).
 *
 * ⚠ NOTHING IS SENT TO HER. Gather never messages the host about her own items (GTC-256 Ruling 5
 * stands); W5 says so in the room.
 */
import { useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { answerOwnItem, takeMeOff } from '@/lib/glance/actions';
import { GLANCE_REFRESH_EVENT } from '@/lib/glance/live';
import {
  OWN_NOTHING,
  OWN_TAKE_OFF,
  OWN_YES,
  ownRowsAfter,
  ownStatusOf,
  type OwnRoom,
  type OwnRow,
} from './own-items';

export interface OwnItemsPanelProps {
  name: string;
  rows: readonly OwnRow[];
  /** The item a press is waiting on, if any: both its buttons wait with it. */
  busy: string | null;
  /** What the last press said: W6, W7, or the route's own refusal. */
  note: { ok: boolean; text: string } | null;
  onYes: (row: OwnRow) => void;
  onTakeOff: (row: OwnRow) => void;
  onClose: () => void;
}

/**
 * The room itself, with no state of its own: what it shows is decided by its props, so a test can
 * render it whole without a browser.
 */
export function OwnItemsPanel({
  name,
  rows,
  busy,
  note,
  onYes,
  onTakeOff,
  onClose,
}: OwnItemsPanelProps) {
  const { status, note: why } = ownStatusOf(rows);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-own-panel={name}
      onClick={(e) => e.stopPropagation()}
      className="max-h-[85vh] w-full max-w-[420px] overflow-y-auto rounded-xl bg-[#ffffff] p-5 text-[#2c2c2a]"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="m-0 text-[17px] font-medium">{name}</p>
          <p data-own-status="" className="m-0 mt-0.5 text-[13px] text-[#888780]">
            {status}
          </p>
          {why ? (
            <p data-own-why="" className="m-0 mt-1 text-[13px] text-[#5c5b57]">
              {why}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="-mr-1 -mt-1 rounded p-1 text-[#888780]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 flex flex-col gap-2">
        {rows.length === 0 ? <p className="m-0 text-[13px] text-[#888780]">{OWN_NOTHING}</p> : null}

        {rows.map((row) => (
          <div
            key={row.itemId}
            data-own-row={row.itemId}
            data-own-yes={row.yes ? 'yes' : 'no'}
            className="rounded-lg bg-[#f5f4ef] p-2.5 text-[13px]"
          >
            <div className="flex items-baseline gap-2">
              <span>{row.name}</span>
              {row.critical ? <span className="text-[11px] text-[#888780]">critical</span> : null}
              {row.session ? (
                <span className="rounded bg-white px-1.5 text-[11px] text-[#888780]">
                  {row.session}
                </span>
              ) : null}
              {row.quantity ? (
                <span className="ml-auto shrink-0 text-[#5f5e5a]">{row.quantity}</span>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                data-own-press="yes"
                aria-pressed={row.yes}
                disabled={busy !== null}
                onClick={() => onYes(row)}
                className={
                  row.yes
                    ? 'rounded-md border border-[#3B6D11] bg-[#EAF3DE] px-3 py-1 text-[13px] font-medium text-[#3B6D11]'
                    : 'rounded-md border border-[#dcdad2] bg-white px-3 py-1 text-[13px] text-[#2c2c2a]'
                }
              >
                {OWN_YES}
              </button>
              <button
                type="button"
                data-own-press="off"
                disabled={busy !== null}
                onClick={() => onTakeOff(row)}
                className="rounded-md border border-[#dcdad2] bg-white px-3 py-1 text-[13px] text-[#2c2c2a]"
              >
                {OWN_TAKE_OFF}
              </button>
            </div>
          </div>
        ))}
      </div>

      {note ? (
        <p
          role="status"
          data-own-note={note.ok ? 'ok' : 'refused'}
          className={`m-0 mt-3 text-[13px] ${note.ok ? 'text-[#3B6D11]' : 'text-[#A32D2D]'}`}
        >
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

export interface HostOwnItemsProps {
  room: OwnRoom;
  eventId: string;
  personEventId: string;
  state: string;
  className: string;
  children: ReactNode;
}

export default function HostOwnItems({
  room,
  eventId,
  personEventId,
  state,
  className,
  children,
}: HostOwnItemsProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saidYes, setSaidYes] = useState<ReadonlySet<string>>(new Set());
  const [takenOff, setTakenOff] = useState<ReadonlySet<string>>(new Set());
  const rows = ownRowsAfter(room.rows, saidYes, takenOff);

  const press = async (row: OwnRow, which: 'yes' | 'off') => {
    setBusy(row.itemId);
    setNote(null);
    try {
      const item = { itemId: row.itemId, name: row.name };
      const result =
        which === 'yes' ? await answerOwnItem(eventId, item) : await takeMeOff(eventId, item);
      if (result.ok) {
        setNote({ ok: true, text: result.note });
        if (which === 'yes') setSaidYes((s) => new Set(s).add(row.itemId));
        else setTakenOff((s) => new Set(s).add(row.itemId));
        // R9 — the board catches up at once, as after a Move.
        window.dispatchEvent(new Event(GLANCE_REFRESH_EVENT));
      } else {
        setNote({ ok: false, text: result.error });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {/* The door: the strip itself, as the reading room's is. Tint and words are the strip's. */}
      <button
        type="button"
        data-strip-state={state}
        data-strip-own=""
        data-person-event-id={personEventId}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={`block w-full text-left ${className}`}
      >
        {children}
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setOpen(false)}
        >
          <OwnItemsPanel
            name={room.name}
            rows={rows}
            busy={busy}
            note={note}
            onYes={(row) => void press(row, 'yes')}
            onTakeOff={(row) => void press(row, 'off')}
            onClose={() => setOpen(false)}
          />
        </div>
      ) : null}
    </>
  );
}
