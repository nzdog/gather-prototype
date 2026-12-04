import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireEventRole } from '@/lib/auth/guards';
import { ledgerActorForUser } from '@/lib/auth/actor';
import { recordChange, onAssignmentReleased, type PendingChange } from '@/lib/ledger';
import { repairItemStatusAfterMutation } from '@/lib/workflow';
import { mayHoldRow, SAME_TEAM_ERROR } from '@/lib/assignment/same-team';
import { recordAssignmentAnswer } from '@/lib/assignment/answer';
import { OWN_NOT_YET, OWN_NOT_YOURS, OWN_YES_ONLY } from '@/components/glance/own-items';

// POST /api/events/[id]/items/[itemId]/assign - Assign item to person
//
// GTC-196 (A3b): this is a T1 site — creating, moving or deleting an assignment always
// touches someone once the plan is sent, so it carries a reason. The reason is
// OPTIONAL on the wire and its absence NEVER blocks (plan §13.1): a missing why is
// recorded as a gap in the history, not rejected.
//
// It also absorbs frozen-edit's `reassign` action, whose two correct halves — capture
// the why, notify the released person — are preserved rather than reinvented.
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const { id: eventId, itemId } = await context.params;

    // Require HOST, COHOST, or COORDINATOR role
    const auth = await requireEventRole(eventId, ['HOST', 'COHOST', 'COORDINATOR']);
    if (auth instanceof NextResponse) return auth;

    const event = await prisma.event.findUnique({ where: { id: eventId } });
    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const body = await request.json();
    const { personId, reason } = body;

    if (!personId) {
      return NextResponse.json({ error: 'personId is required' }, { status: 400 });
    }

    // Get item with team info
    const item = await prisma.item.findUnique({
      where: { id: itemId },
      include: {
        team: true,
        assignment: { include: { person: { select: { id: true, name: true } } } },
      },
    });

    if (!item) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }

    if (item.team.eventId !== eventId) {
      return NextResponse.json({ error: 'Item does not belong to this event' }, { status: 400 });
    }

    // Check if person is in the same team as the item
    const personEvent = await prisma.personEvent.findUnique({
      where: { personId_eventId: { personId, eventId } },
      include: { person: { select: { id: true, name: true } } },
    });

    if (!personEvent) {
      return NextResponse.json({ error: 'Person is not part of this event' }, { status: 404 });
    }

    // GTC-171 (B2): the same-team rule is coordinator scoping — "a Mains coordinator
    // shouldn't reassign Desserts". It has no referent for a task row: task teams hold
    // only day-of jobs, have no coordinator, and (since PersonEvent.teamId is singular)
    // can never have members. Gating tasks on it would make them permanently
    // unassignable. Same route, same Assignment model, same ack path — one machine.
    //
    // GTC-207: deliberately no CHILD-role gate below (or anywhere else in this route).
    // GTC-172's §10.6 message exclusion (src/lib/eligibility/child-exclusion.ts) is
    // MESSAGE-ONLY — a "kid with a job" is assignable by design; they simply are never
    // messaged directly. Do not import that module here to filter personEvent.
    //
    // GTC-256 (phase 4, Rulings 4 and 9): THE SECOND EXCEPTION, AND IT IS THE SAME
    // STRUCTURAL PROBLEM AS THE FIRST. `PersonEvent.teamId` is singular, so the host —
    // who is deliberately on no team — could reach nothing but task rows. She may hold
    // items and picks them herself, so the rule opens for her when SHE is doing the
    // picking. It is a RELAXATION and can make nobody unassignable, which is the failure
    // GTC-207 above exists to prevent; the paired guard in
    // tests/child-assignment-eligibility-test.ts now carries both invariants side by side.
    //
    // ⚠ AND THE HOST PREDICATE IS NOT IMPORTED FROM src/lib/eligibility/host-exclusion.ts.
    // That module is message-only by ruling — holding an item does not make her an
    // addressee — and an assignment path reaching into it is the exact GTC-207 mistake.
    // The decision lives in src/lib/assignment/same-team.ts, whose folder says which kind
    // of rule it is; read its docstring before changing anything here, including why the
    // host must keep `teamId: null` rather than being written onto a team.
    if (!mayHoldRow(personEvent, item, auth.role, event.hostId)) {
      return NextResponse.json({ error: SAME_TEAM_ERROR }, { status: 400 });
    }

    const actor = await ledgerActorForUser(auth.user, auth.role);
    const released = item.assignment;

    // Assignment delete + create + item status + ledger in ONE transaction.
    // gather-architecture-contract §7 — this route previously ran them as sequential
    // awaits with no transaction, so a partial failure could orphan the item.
    const { assignment, changeSetId } = await prisma.$transaction(async (tx) => {
      if (released) {
        await tx.assignment.delete({ where: { id: released.id } });
      }

      const created = await tx.assignment.create({
        data: { itemId, personId },
        include: {
          person: { select: { id: true, name: true } },
          item: { select: { id: true, name: true, critical: true } },
        },
      });

      await repairItemStatusAfterMutation(tx, itemId);

      const change: PendingChange = {
        action: released ? 'MOVE_ASSIGNMENT' : 'CREATE_ASSIGNMENT',
        targetType: 'Assignment',
        targetId: created.id,
        before: released
          ? {
              personId: released.personId,
              personName: released.person.name,
              response: released.response,
            }
          : null,
        after: { personId, personName: personEvent.person.name, response: created.response },
        context: { assignmentResponse: released?.response ?? null },
      };

      const result = await recordChange(tx, {
        eventId,
        actor,
        reason: reason ?? null,
        changes: [change],
      });

      return { assignment: created, changeSetId: result.changeSetId };
    });

    // The system closes the loop with whoever was released (Hinge §8). No-op until
    // GTC-176 (D3) — the call site is fixed here, inside the flow that knows the facts.
    if (released) {
      await onAssignmentReleased(released.personId, itemId, changeSetId);
    }

    return NextResponse.json({ assignment });
  } catch (error: any) {
    console.error('Error assigning item:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// DELETE /api/events/[id]/items/[itemId]/assign - Unassign item
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const { id: eventId, itemId } = await context.params;

    const auth = await requireEventRole(eventId, ['HOST', 'COHOST', 'COORDINATOR']);
    if (auth instanceof NextResponse) return auth;

    const event = await prisma.event.findUnique({ where: { id: eventId } });
    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    // DELETE bodies are optional — an unassign with no why still lands.
    const body = await request.json().catch(() => ({}) as { reason?: string });

    const item = await prisma.item.findUnique({
      where: { id: itemId },
      include: {
        team: true,
        assignment: { include: { person: { select: { id: true, name: true } } } },
      },
    });

    if (!item) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }

    if (item.team.eventId !== eventId) {
      return NextResponse.json({ error: 'Item does not belong to this event' }, { status: 400 });
    }

    if (!item.assignment) {
      return NextResponse.json({ error: 'Item has no assignment' }, { status: 400 });
    }

    const actor = await ledgerActorForUser(auth.user, auth.role);
    const released = item.assignment;

    const { changeSetId } = await prisma.$transaction(async (tx) => {
      await tx.assignment.delete({ where: { id: released.id } });
      await repairItemStatusAfterMutation(tx, itemId);

      return recordChange(tx, {
        eventId,
        actor,
        reason: body.reason ?? null,
        changes: [
          {
            action: 'DELETE_ASSIGNMENT',
            targetType: 'Assignment',
            targetId: released.id,
            before: {
              personId: released.personId,
              personName: released.person.name,
              response: released.response,
            },
            after: null,
            context: { assignmentResponse: released.response },
          },
        ],
      });
    });

    await onAssignmentReleased(released.personId, itemId, changeSetId);

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error unassigning item:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * PATCH /api/events/[id]/items/[itemId]/assign — [[GTC-495]]: THE HOST'S YES TO HER OWN ITEM.
 *
 * The founder (3 Dec 2026): her own strip asks her "After she presses Send", on "existing events
 * too"; R8 (4 Dec): a yes on this existing route rather than a new one — "the host only, her own
 * item only, after Send only, a yes only; a repeat yes changes nothing." Her "Take me off it" is
 * this route's existing DELETE, unchanged.
 *
 * ⚠ THE ONE ANSWER WRITER. The yes is written by `recordAssignmentAnswer`, the same code the guest's
 * and the coordinator's answers use, with its one history line ("ACCEPT ASSIGNMENT", "Accepted
 * <item>") under her name. Nothing is sent, queued or minted: GTC-256 Ruling 5's "the host never
 * receives her own ask" stands.
 *
 * ⚠ HER OWN means the event's host holds it: the person `Event.hostId` names, or the person whose
 * place on this event is the HOST's — the same test the board reads (`read.ts`). The signed-in
 * user is the event's HOST by `requireEventRole`; a co-host and a coordinator are refused there.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const { id: eventId, itemId } = await context.params;

    const auth = await requireEventRole(eventId, ['HOST']);
    if (auth instanceof NextResponse) return auth;

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, hostId: true, sentAt: true },
    });
    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}) as { response?: unknown });
    if (body?.response !== 'ACCEPTED') {
      return NextResponse.json({ error: OWN_YES_ONLY }, { status: 400 });
    }

    // R1 — after the send only: the same fact the board reads (`event.sentAt !== null`).
    if (event.sentAt === null) {
      return NextResponse.json({ error: OWN_NOT_YET }, { status: 409 });
    }

    const item = await prisma.item.findUnique({
      where: { id: itemId },
      include: { team: { select: { eventId: true } }, assignment: true },
    });
    if (!item) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }
    if (item.team.eventId !== eventId) {
      return NextResponse.json({ error: 'Item does not belong to this event' }, { status: 400 });
    }

    const holder = item.assignment;
    const hostHolds =
      holder !== null &&
      (holder.personId === event.hostId ||
        (await prisma.personEvent.count({
          where: { eventId, personId: holder.personId, role: 'HOST' },
        })) > 0);
    if (!holder || !hostHolds) {
      return NextResponse.json({ error: OWN_NOT_YOURS }, { status: 403 });
    }

    // A repeat yes changes nothing, as the guest's own door already does.
    if (holder.response === 'ACCEPTED') {
      return NextResponse.json({ success: true });
    }

    await prisma.$transaction(async (tx) => {
      await recordAssignmentAnswer(tx, {
        eventId,
        assignmentId: holder.id,
        itemName: item.name,
        response: 'ACCEPTED',
        actorId: holder.personId,
      });
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error saving the host’s own answer:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
