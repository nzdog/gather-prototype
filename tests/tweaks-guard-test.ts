/**
 * [[GTC-414]] — THE TWEAKS GUARD: the protected zones held BYTE FOR BYTE as they are at 21a9577.
 *
 * Founder rulings, 28 Oct 2026 (in Cowork): all 18 launch tweaks go in before launch, in
 * batches; T0 (this ticket) comes first and re-bases the old freeze checks of demo-tweaks 1 to 11
 * onto a fixed history, so they stop catching NEW edits by themselves. Two things take that job
 * over: each later ticket's own suite (only its named files changed since 21a9577), and this
 * suite, for the protected zones, for good.
 *
 * WHAT IT ASKS, for every entry in PROTECTED below: the working folder, the index (what is
 * staged) and HEAD each hold that path exactly as 21a9577 holds it. A folder or a pattern also
 * may not gain an untracked file. An entry that names a FUNCTION or a LINE inside a file (in the
 * files a later ticket plans to edit) holds that span only: it is found by its first line, which
 * must occur exactly once, and runs to the first later line that starts with `}` at the same
 * indent (a "line" entry is its one line); the four copies must be byte-identical.
 *
 * TO CHANGE A PROTECTED PATH, a later ticket edits PROTECTED in its own commit, so the founder
 * sees the change in the diff and rules on it. Nothing else turns a check here green.
 *
 * A RULED CHANGE ([[GTC-426]], 30 Oct 2026). A "path" entry may carry `plus`: the one change the
 * founder ruled on top of 21a9577, written out in full. The working folder, the index and HEAD
 * must then each hold 21a9577 PLUS exactly that change: the same files changed (no more, no
 * fewer), each edited file equal to 21a9577's copy with the named lines inserted at their named
 * places, and each new file the exact bytes named by its SHA-256. Anything else is red, and so
 * is a place that does not hold the change yet (HEAD stays red until the change is committed).
 *
 * AN EDITED FILE BY ITS HASH ([[GTC-442]], founder ruling Q1, 1 Nov 2026). A ruled change that
 * deletes or replaces lines cannot be written as insertions, so a `plus` may also name an EDITED
 * file (status M) by the SHA-256 of its whole final text. It is exactly as strict as the other
 * two kinds: the file must be changed (M, not added), its bytes must hash to the pin, and no other
 * file under the entry may differ, in the working folder, the index and HEAD alike.
 *
 * SAFETY. Git and file reads only: no database, no dev server, no browser, no provider, no
 * network, no write.
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';

const ROOT = path.join(__dirname, '..');
/** GitHub's main when the launch tweaks began (GTC-413's last commit). */
const T0_AT = '21a9577bdc3b2f3d84617f096dd811e891f55305';
/** Git's empty tree: a diff from it to T0_AT lists every file T0_AT holds under a path. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// ═══ THE PROTECTED LIST (edit it only in a ticket of its own, for the founder to rule) ═══════
//
// Zones (the founder's numbering): 1 sessions and cookies; 2 the sign-in link; 3 access tokens
// and their scope; 4 Stripe and payment; 5 the schema and its migrations; 6 the security suite;
// 7 SMS opt-out; 9 email opt-out and block. (8, package.json's module type, is not a file zone.)
//
//   path   a file, a folder, or a git pattern (with *): the whole of it.
//   span   the function or block that starts with `start` (whole first line, indent included).
//   line   the one line that starts with `start`.
//   plus   (path only) a ruled change on top of 21a9577: lines inserted into a file, each block
//          after the run of whole lines `after` (found exactly once), a new file by SHA-256, or
//          (GTC-442) an edited file by the SHA-256 of its whole final text (`edited: true`).
type Plus =
  | { file: string; insert: { after: string[]; lines: string[] }[] }
  | { file: string; sha256: string; edited?: true };
type Entry =
  | { zone: number; kind: 'path'; path: string; why: string; ruled?: string; plus?: Plus[] }
  | { zone: number; kind: 'span' | 'line'; path: string; start: string; why: string };

const PROTECTED: Entry[] = [
  // ── Zone 1: sessions and cookies ──
  {
    zone: 1,
    kind: 'path',
    path: 'middleware.ts',
    why: 'the role-scoped cookies and session isolation (GTC-001)',
  },
  {
    zone: 1,
    kind: 'path',
    path: 'src/lib/auth',
    why: 'the session read, the role and token guards, the signed-in person',
  },
  {
    zone: 1,
    kind: 'path',
    path: 'src/lib/auth.ts',
    why: 'resolveToken: a link token to its event, person and scope (also zone 3)',
  },
  // ── Zone 2: the sign-in link ──
  {
    zone: 2,
    kind: 'path',
    path: 'src/app/api/auth',
    why: 'the magic-link, verify, claim and logout routes',
  },
  {
    zone: 2,
    kind: 'path',
    path: 'src/lib/accounts/user-by-email.ts',
    why: 'one account per address, for sign-in and payment (GTC-411)',
  },
  {
    zone: 2,
    kind: 'span',
    path: 'src/lib/email.ts',
    start:
      'export async function sendMagicLinkEmail(to: string, token: string): Promise<SendResult> {',
    why: 'the sign-in email: its link, words and expiry (ruling 6: no unsubscribe)',
  },
  {
    zone: 2,
    kind: 'span',
    path: 'src/lib/email.ts',
    start: 'export async function sendWelcomeEmail(',
    why: 'the welcome email: its sign-in link, token and 30-day expiry',
  },
  {
    zone: 2,
    kind: 'span',
    path: 'src/app/auth/signin/page.tsx',
    start: '  const handleSubmit = async (e: React.FormEvent) => {',
    why: 'the sign-in page asks /api/auth/magic-link for a link (the words may change)',
  },
  {
    zone: 2,
    kind: 'span',
    path: 'src/app/auth/verify/page.tsx',
    start: '  useEffect(() => {',
    why: 'the sign-in-link page spends the link at /api/auth/verify (the error words may change)',
  },
  // ── Zone 3: access tokens and their scope ──
  {
    zone: 3,
    kind: 'path',
    path: 'src/lib/tokens.ts',
    why: 'the link tokens: made, listed, pruned and built into links',
  },
  // ── Zone 4: Stripe and payment ──
  {
    zone: 4,
    kind: 'path',
    path: 'src/app/api/webhooks',
    why: 'the Stripe webhook: signature, idempotency, billing changes',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/app/api/billing',
    why: 'checkout, portal, cancel and status',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/lib/stripe*',
    why: 'the Stripe client',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/lib/billing',
    why: 'the subscription sync from Stripe to the account',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/app/api/events/route.ts',
    why: 'a paid checkout becomes an event (the payment check)',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/lib/events/payment-identity.ts',
    why: 'whose account a payment lands on (GTC-411, GTC-412)',
  },
  // ── Zone 5: the schema and its migrations ──
  // GTC-426 (founder ruling, 30 Oct 2026): Person.sampleEventId, nullable text, no foreign key,
  // with an index. The column and its one migration only; nothing reads or writes it yet.
  // GTC-449 (founder rulings 57 to 59 and 72, 3 Nov 2026): PersonEvent.messagingUndecided, yes/no,
  // not empty, default no, the "decide later" marker. The column with its doc comment and its one
  // migration only; no sending, link or counting code names it (test:marker-tripwire).
  {
    zone: 5,
    kind: 'path',
    path: 'prisma/schema.prisma',
    why: 'the schema',
    ruled:
      'GTC-426: the sample marker on Person; GTC-449: the decide-later marker on PersonEvent; GTC-478: the session order and SessionAbsence; GTC-494: the DeliveryCheckAlert table',
    plus: [
      {
        // ⚠ BY ITS HASH SINCE [[GTC-478]] (23 Nov 2026, the founder's ruling 2 on its plan, under the
        // standing word on older pins): GTC-478 adds Day's `displayOrder` and the `SessionAbsence`
        // model, and Prisma's formatter re-aligns Day's existing lines around the new column, so the
        // change is no longer insertions only. The file is pinned whole, by the SHA-256 of its text at
        // 422bf9c (GTC-478's migration commit): 21a9577's schema plus GTC-426's three insertions and
        // GTC-449's one (the lines this entry listed until now, unchanged in the file), plus GTC-478's
        // change, and nothing else. Any other edit still turns it red.
        // ⚠ HASH MOVED AT [[GTC-494]] (3 Dec 2026, the founder's word: "yes to the others", option A
        // for the older checks: "tweaks-guard records the new schema's and migration's
        // fingerprints"): GTC-494 adds the `DeliveryCheckAlert` model (one row per delivery-check
        // episode; 34 lines, insertions only), and nothing else. The c8ee96b7... it replaced was the
        // text at 422bf9c, unchanged to 623119f.
        file: 'prisma/schema.prisma',
        sha256: 'e80338fd8356a7a081e7caecc69fbd9504e15681c0512ca40b30d9dc1fe89a71',
        edited: true,
      },
    ],
  },
  {
    zone: 5,
    kind: 'path',
    path: 'prisma/migrations',
    why: 'the migrations: never edited, deleted or reordered',
    ruled:
      'GTC-426: one new migration, ADD COLUMN and CREATE INDEX; GTC-449: one new migration, ADD COLUMN; GTC-478: one new migration, the session order and SessionAbsence; GTC-494: one new migration, the DeliveryCheckAlert table',
    plus: [
      {
        file: 'prisma/migrations/20261029195430_gtc426_person_sample_event_id/migration.sql',
        sha256: 'd367202c694a5683ad6bfb7fdae3334a7704a0b753fa2bab95532dbdd4434f96',
      },
      {
        file: 'prisma/migrations/20261102205933_gtc449_person_event_messaging_undecided/migration.sql',
        sha256: '03bc7d24a8da0f5a1659cd9f262e5dbe96bd04175a6f17a1a06c9230a2583b53',
      },
      {
        // [[GTC-478]] (23 Nov 2026, the founder's word at migration steps 2 to 4): the migration exactly
        // as `prisma migrate dev --create-only` generated it, no hand edits.
        file: 'prisma/migrations/20261123082013_gtc478_sessions_foundation/migration.sql',
        sha256: '0185d8ee463533721fd8eaf2883274e93348986e7816440c2e8f26e3e5a352cd',
      },
      {
        // [[GTC-494]] (3 Dec 2026, the founder's word: "yes to the others", option A: "tweaks-guard
        // records the new schema's and migration's fingerprints"): the migration exactly as
        // `prisma migrate dev --create-only` generated it, no hand edits; the SQL the founder
        // approved, its 17 lines accepted as they are ("go").
        file: 'prisma/migrations/20261203010034_gtc494_delivery_check_alert/migration.sql',
        sha256: '9b3cadf7c0ee835d28eae2f41a1c02822b8ffa90272e227e5432b468e0ed0ece',
      },
    ],
  },
  // ── Zone 6: the security suite ──
  {
    zone: 6,
    kind: 'path',
    path: 'tests/security-*',
    why: 'the security suite, its fixtures, its inventory gate and its route scan',
    ruled:
      "GTC-442: suite 11 on the copy shape; the scan pins for the sixth cron route; GTC-472: the scan's counts for the share route; GTC-481: Suite 23 and the scan's counts for the guest's sessions route; GTC-495: Suite 24 and the scan's handler count for the assign route's PATCH",
    plus: [
      {
        // ⚠ HASH MOVED AT [[GTC-477]] (23 Nov 2026, the founder's ruling 2 on its plan: "The security suite
        // grows from 257 to 262 checks. Yes to moving tweaks-guard G19's fingerprint ... with a dated note.
        // No existing security check is changed or weakened."): suite 19 Part B gains the host's create, five
        // checks and their note, and nothing else. The d0a74ed5... it replaced was the text at 1372817.
        // ⚠ HASH MOVED AGAIN AT [[GTC-478]] (23 Nov 2026, the founder's ruling 2 on its plan: "the G19
        // fingerprint"): Suite 21, the session routes, 18 checks (262 to 280), and the cookie stand-in's
        // import above the first import; no existing check changed. The ebccc90d... it replaced was the
        // text at c686175.
        // ⚠ HASH MOVED AGAIN AT [[GTC-479]] (24 Nov 2026, the founder's ruling 2 on its plan: "Suite 22
        // (security 280 to 294), and the older pins you listed, each the narrowest move with a dated
        // note"): Suite 22, who comes to which session, 14 checks, and its one call in main(); no
        // existing check changed. The 71cccc48... it replaced was the text at 3d74d6d.
        // ⚠ HASH MOVED AGAIN AT [[GTC-481]] (25 Nov 2026, the founder's ruling 6 on its plan: "Suite 23
        // (security 294 to 309, none weakened) ... and every pin move listed, each the narrowest way
        // with a dated note"): Suite 23, the guest's own sessions, 15 checks, and its one call in
        // main(); no existing line changed. The bcb8299c... it replaced was the text at 6e84218.
        // ⚠ HASH MOVED AGAIN AT [[GTC-495]] (4 Dec 2026, the founder's word, for that ticket only: "the
        // new Suite 24 (about 12 checks, no existing check changed or weakened) ... and tweaks-guard
        // G19's two fingerprints"): Suite 24, the host's yes to her own item, 13 checks, and its one
        // call in main(); no existing line changed. The 728d0dd1... it replaced was the text at 38fabf3.
        file: 'tests/security-validation.ts',
        sha256: '66363a87adfda3ea101b9d30a64d0070d75f7338096b807d2a3531d9e3bc961f',
        edited: true,
      },
      {
        // ⚠ HASH MOVED AT [[GTC-472]] (22 Nov 2026, founder ruling D2 A: "moving the two Zone 6 counts from
        // 112 and 144 to 113 and 145 ... Counts only. Show them red first. Weaken no assertion."): the one
        // new route file `items/[itemId]/share` and its one handler. The file's text is pinned whole, as it
        // was at GTC-442; this is that file's text with those counts and their dated note, and nothing else.
        // The 09d976d7... it replaced was GTC-442's.
        // ⚠ HASH MOVED AGAIN AT [[GTC-478]] (23 Nov 2026, the founder's ruling 2 on its plan: "the counts
        // going up by exactly this ticket's additions (route files 114, handlers 149, classifications
        // 88)"): those counts and their dated notes, and nothing else. The ccb1394b... it replaced was
        // GTC-472's.
        // ⚠ HASH MOVED AGAIN AT [[GTC-479]] (24 Nov 2026, the founder's ruling 2 on its plan): the counts
        // 115 files, 151 handlers and 89 entries, their dated notes, and nothing else. The fa277a97...
        // it replaced was the text at 3d74d6d.
        // ⚠ HASH MOVED AGAIN AT [[GTC-481]] (25 Nov 2026, the founder's ruling 6 on its plan): the counts
        // 116 files, 153 handlers and 90 entries, their dated notes, and nothing else. The 964b84f2...
        // it replaced was the text at 6e84218.
        // ⚠ HASH MOVED AGAIN AT [[GTC-495]] (4 Dec 2026, the founder's word: "the handler count 153 to
        // 154 with a dated note"): the handler count 154 in its two places, their dated notes, and
        // nothing else; 116 files and 90 entries unchanged. The b9e97dff... it replaced was the text
        // at 38fabf3.
        file: 'tests/security-route-scan-control.ts',
        sha256: '44132657e657e15db95f854ee33c5cbfa3530f424d3286708121e723d4eeec67',
        edited: true,
      },
    ],
  },
  // ── Zone 7: SMS opt-out ──
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/opt-out-*',
    why: 'the opt-out store, the STOP and START words, the opt-out line on every text',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/send-sms.ts',
    why: 'every text checks the opt-out and the block before it sends',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/tnz-reply-record.ts',
    why: 'the reply path: the only writer of an opt-out from a texted STOP',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/app/api/sms/tnz-webhook/route.ts',
    why: 'where a texted STOP arrives',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/eligibility/text-block.ts',
    why: 'the text blocks, the provider opt-out and lifting it',
  },
  // ── Zone 9: email opt-out and block ──
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/eligibility/email-opt-out.ts',
    why: 'the email opt-out read',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/eligibility/email-block.ts',
    why: 'the email block: its store and its one writer',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/unsubscribe-token.ts',
    why: 'the signed unsubscribe link',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/app/api/unsubscribe',
    why: 'the one-click unsubscribe route',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/app/unsubscribe',
    why: 'the unsubscribe page and its confirm button',
  },
  {
    zone: 9,
    kind: 'span',
    path: 'src/lib/email.ts',
    start: 'function guestEmailParts(',
    why: 'every guest email gets its unsubscribe link and the two headers here',
  },
  {
    zone: 9,
    kind: 'line',
    path: 'src/lib/email-footer.ts',
    start: 'export const GATHER_CONTACT_EMAIL =',
    why: 'the contact address in every guest email (ruling 7)',
  },
  {
    zone: 9,
    kind: 'line',
    path: 'src/lib/email-footer.ts',
    start: 'export const GATHER_CONTACT_LINE =',
    why: 'the contact line in every guest email (GTC-341)',
  },
  {
    zone: 9,
    kind: 'line',
    path: 'src/lib/email-footer.ts',
    start: 'export const UNSUBSCRIBE_INVITATION =',
    why: 'the sentence above the unsubscribe link',
  },
  {
    zone: 9,
    kind: 'span',
    path: 'src/lib/email-footer.ts',
    start: 'export function guestEmailFooter(pageUrl: string): string {',
    why: 'the footer: the way out and the contact line',
  },
  {
    zone: 9,
    kind: 'span',
    path: 'src/lib/email-footer.ts',
    start: 'export function withGuestEmailFooter(body: string, pageUrl: string): string {',
    why: 'the footer attached to every guest body',
  },
  {
    zone: 9,
    kind: 'span',
    path: 'src/lib/email-footer.ts',
    start: 'export function listUnsubscribeHeaders(oneClickUrl: string): Record<string, string> {',
    why: 'the List-Unsubscribe and one-click headers',
  },
  // ── Added by the founder's ruling of 28 Oct 2026 (batch 1, Part 0): four more things held ──
  // ── Zone 4: what a paid account may do, and the billing pages ──
  {
    zone: 4,
    kind: 'path',
    path: 'src/lib/entitlements.ts',
    why: 'what a paid account may do: who may create and edit an event',
  },
  {
    zone: 4,
    kind: 'path',
    path: 'src/app/billing',
    why: 'the billing pages: the plan, upgrade, success and cancel pages',
  },
  // ── Zone 6: the security suite's list of routes ──
  {
    zone: 6,
    kind: 'path',
    path: 'route-classifications.json',
    why: 'every route and how it is guarded, as the security suite reads it',
    ruled:
      'GTC-442: the tokens route out, the demo clean-up in; GTC-472: the share route in; GTC-478: the days entry corrected, the session route in; GTC-479: the sessions route in; GTC-481: the guest sessions route in; GTC-495: the assign entry gains PATCH',
    plus: [
      {
        // ⚠ HASH MOVED AT [[GTC-472]] (22 Nov 2026, founder ruling D2 A: "one new entry in
        // route-classifications.json"): the share route's one entry (POST, SESSION, requireEventRole),
        // and nothing else. The d7c96c75... it replaced was GTC-442's.
        // ⚠ HASH MOVED AT [[GTC-478]] (23 Nov 2026, the founder's ruling 1 and 2 on its plan: "The days
        // entry in route-classifications.json corrected to SESSION"; "classifications 88"): the days
        // entry now GET, POST and PUT, SESSION, requireEventRole, and one new entry for days/:dayId
        // (PATCH, DELETE, SESSION, requireEventRole), and nothing else. The 415a3632... it replaced was
        // GTC-472's.
        // ⚠ HASH MOVED AT [[GTC-479]] (24 Nov 2026, the founder's ruling 2 on its plan: "the new
        // sessions route"): one new entry for /api/events/:id/sessions (GET, PUT, SESSION,
        // requireEventRole), and nothing else. The 5f11f2c9... it replaced was the text at 3d74d6d.
        // ⚠ HASH MOVED AT [[GTC-481]] (25 Nov 2026, the founder's ruling 6 on its plan: "the new address
        // /api/p/:token/sessions and its route-classifications entry (TOKEN)"): one new entry for
        // /api/p/:token/sessions (GET, PUT, TOKEN, resolveToken), and nothing else. The 0f592515... it
        // replaced was the text at 6e84218.
        // ⚠ HASH MOVED AT [[GTC-495]] (4 Dec 2026, the founder's word before its build commit: "Keep
        // PATCH listed in route-classifications.json, and move tweaks-guard G39's fingerprint and
        // sessions-guest-answers K12, each with a dated note. This is my word for that Zone 6 file,
        // for this ticket only, and for nothing else in it."): the assign route's entry gains PATCH
        // (POST, DELETE and PATCH; SESSION; requireEventRole), the host's yes to her own item, and
        // nothing else. The bf5d39ab... it replaced was the text at 38fabf3.
        file: 'route-classifications.json',
        sha256: 'ab8cb7c8f97c7a44d7eaea057586d6ea3040a52967b3beb3dc392bff60bae9ba',
        edited: true,
      },
    ],
  },
  // ── Zone 7: the wider readers of the SMS opt-out and the text block ──
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/nudge-eligibility.ts',
    why: 'who a reminder may go to: reads the SMS opt-out, the email opt-out and the block',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/decide-by-eligibility.ts',
    why: 'who is due the decide-by follow-up: reads the SMS and email opt-outs',
    // ⚠ [[GTC-485]] (25 Nov 2026, the founder's final word on its plan, item 1: "the one-line select
    // addition to src/lib/sms/decide-by-eligibility.ts ... exactly as shown, nothing else in either
    // file"): the finder loads the dish's session date for its decide-by clock. 21a9577 plus that
    // one line, after the item select's dropOffAt and decideByOffsetHours lines. Any other edit
    // still turns this red.
    ruled: 'GTC-485: the item select loads the session date (one line)',
    plus: [
      {
        file: 'src/lib/sms/decide-by-eligibility.ts',
        insert: [
          {
            after: ['          dropOffAt: true,', '          decideByOffsetHours: true,'],
            lines: ['          day: { select: { date: true } },'],
          },
        ],
      },
    ],
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/manual-nudge-recipient.ts',
    why: "the host's by-hand nudge: who may get it, past the text block and the email block",
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/lib/sms/tnz-delivery-record.ts',
    why: 'records a text block when the provider reports a dead or opted-out number',
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/app/api/events/[id]/invite-status/route.ts',
    why: "the host's invite list: reads the SMS opt-out for each guest",
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/app/api/events/[id]/people/[personId]/invite-detail/route.ts',
    why: "one guest's invite detail: reads the SMS opt-out",
    ruled: 'GTC-463: each log row sends its type and time only',
    plus: [
      {
        file: 'src/app/api/events/[id]/people/[personId]/invite-detail/route.ts',
        sha256: '953bca4a52453956a2fa6787332c429579958e26365d9ed7c0c50d7b74bc0526',
        edited: true,
      },
    ],
  },
  {
    zone: 7,
    kind: 'path',
    path: 'src/app/api/events/[id]/people/[personId]/nudge/route.ts',
    why: 'the by-hand nudge route: reads the SMS and email opt-outs and the email block',
  },
  // ── Zone 9: the wider readers of the email opt-out and the email block ──
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/sms/decide-by-sender.ts',
    why: 'sends the decide-by follow-up: reads the email opt-out and the email block',
    // ⚠ BY ITS HASH SINCE [[GTC-485]] (25 Nov 2026, the founder's final word on its plan, item 1:
    // "the one select to src/lib/sms/decide-by-sender.ts, exactly as shown, nothing else in either
    // file"): the email retry's maybes select loads the session date. Prettier breaks that one line
    // into nine, so the change is not insertions only. The file is pinned whole, by the SHA-256 of
    // its text at GTC-485's source commit: 21a9577's file with that one select replaced, and
    // nothing else. Any other edit still turns this red.
    ruled: "GTC-485: the email retry's maybes select loads the session date (one select)",
    plus: [
      {
        file: 'src/lib/sms/decide-by-sender.ts',
        sha256: '1399d2a831e157626f7d88342564e736544d5571b68252a3a0a39e1fcc48a3fb',
        edited: true,
      },
    ],
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/eligibility/channel-chooser.ts',
    why: 'how each person is reached: a blocked address is no address',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/eligibility/carried-answer.ts',
    why: "a child's ask carried by their contact: reads every opt-out and block",
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/contact/contact-fix.ts',
    why: 'the contact box: a saved contact is checked against every opt-out and block',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/wrap-up.ts',
    why: 'who the wrap-up goes to: reads the email opt-out, the email block and the text block',
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/email-delivery/delivery-poll.ts',
    why: 'records an email block when the provider reports a bounce or a spam report',
    // ⚠ [[GTC-496]] (5 Dec 2026, the founder's word: "Zone 9: you may edit
    // src/lib/email-delivery/delivery-poll.ts, only so that each of its five writes reads back the
    // row's id and nothing else. No write changes what it writes. No gate, no fence and no sender is
    // touched" and "tweaks-guard G52: record this as a ruled change on the protected list, as
    // GTC-485's one-line change was recorded. Nothing else on that list changes"): an already-sent
    // email of a kind the running code does not know stopped the delivery check, because each write
    // read the whole row back, kind included. 21a9577 plus exactly five lines, one `select` after
    // each write's `where`. Any other edit still turns this red.
    ruled: 'GTC-496: the five writes read back only the id (five lines)',
    plus: [
      {
        file: 'src/lib/email-delivery/delivery-poll.ts',
        insert: [
          {
            after: [
              "    console.error(`[DeliveryPoll] could not read ${askedAbout}:`, failure ?? 'empty response');",
              '    await db.outboundMessage.update({',
              '      where: { id: row.id },',
            ],
            lines: ['      select: { id: true },'],
          },
          {
            after: [
              '    console.error(`[DeliveryPoll] unreadable response for ${askedAbout}: ${parsed.why}`);',
              '    await db.outboundMessage.update({',
              '      where: { id: row.id },',
            ],
            lines: ['      select: { id: true },'],
          },
          {
            after: [
              '        `now a counted failure rather than a silent one.`',
              '    );',
              '    await db.outboundMessage.update({',
              '      where: { id: row.id },',
            ],
            lines: ['      select: { id: true },'],
          },
          {
            after: [
              '  await db.$transaction(async (tx) => {',
              '    await tx.outboundMessage.update({',
              '      where: { id: row.id },',
            ],
            lines: ['      select: { id: true },'],
          },
          {
            after: [
              '    if (hasTimedOut(row, now)) {',
              '      await db.outboundMessage.update({',
              '        where: { id: row.id },',
            ],
            lines: ['        select: { id: true },'],
          },
        ],
      },
    ],
  },
  {
    zone: 9,
    kind: 'path',
    path: 'src/lib/eligibility/email-block-words.ts',
    why: 'what the host is told about a blocked address (the report shown on its own event only)',
  },
];
// ═══ END OF THE PROTECTED LIST ════════════════════════════════════════════════════════════════

// ── Reporting ────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const reds: string[] = [];
function assert(layer: string, label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`\x1b[32m✓\x1b[0m [${layer}] ${label}`);
  } else {
    failed++;
    reds.push(`[${layer}] ${label}`);
    console.log(`\x1b[31m✗\x1b[0m [${layer}] ${label}${detail ? `\n    ${detail}` : ''}`);
  }
}
const section = (s: string) => console.log(`\n\x1b[1m\x1b[33m${s}\x1b[0m`);
const ok = (f: () => boolean) => {
  try {
    return f();
  } catch {
    return false;
  }
};

const git = (args: string[]) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });

// ── CHECKS: every condition, pure, so each can be tried on a passing and a failing input ─────
export const CHECKS = {
  /** The span that starts with `start` (exactly one such line), to the first later line that
   * starts with `}` at the same indent; for a "line" entry, the one line. '' if not found. */
  spanOf(src: string, start: string, kind: 'span' | 'line'): string {
    const lines = src.split('\n');
    const at = lines.map((l, i) => (l.startsWith(start) ? i : -1)).filter((i) => i >= 0);
    if (at.length !== 1) return '';
    const i = at[0];
    if (kind === 'line') return lines[i];
    const indent = lines[i].match(/^ */)![0];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].startsWith(`${indent}}`)) return lines.slice(i, j + 1).join('\n');
    }
    return '';
  },
  /** Four copies of a span, all found, all the same bytes; a span is at least three lines. */
  spansSame(fixed: string, head: string, index: string, work: string, kind: 'span' | 'line') {
    const min = kind === 'line' ? 1 : 3;
    return (
      fixed.length > 0 &&
      fixed.split('\n').length >= min &&
      head === fixed &&
      index === fixed &&
      work === fixed
    );
  },
  /** `src` with each block of lines inserted after its run of whole lines `after`, which must
   * occur exactly once (checked again after each insert). '' if any run is not found once. */
  withInsertions(src: string, insert: { after: string[]; lines: string[] }[]): string {
    if (src === '') return '';
    let lines = src.split('\n');
    for (const block of insert) {
      if (block.after.length === 0) return '';
      const at: number[] = [];
      for (let i = 0; i + block.after.length <= lines.length; i++) {
        if (block.after.every((a, k) => lines[i + k] === a)) at.push(i);
      }
      if (at.length !== 1) return '';
      const end = at[0] + block.after.length;
      lines = [...lines.slice(0, end), ...block.lines, ...lines.slice(end)];
    }
    return lines.join('\n');
  },
  /** The same set of "<status>\t<file>" lines, in any order, none twice. */
  sameChanges(found: string[], expected: string[]): boolean {
    const a = [...new Set(found)].sort();
    const b = [...new Set(expected)].sort();
    return a.length === found.length && a.length === b.length && a.every((x, i) => x === b[i]);
  },
  sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  },
  /** The git status a ruled change gives its file: A for a new file, M for an edited one. */
  plusStatus(p: Plus): 'A' | 'M' {
    return 'sha256' in p && !p.edited ? 'A' : 'M';
  },
  /** Does one place's copy of the file hold the ruled change? `fixed` is 21a9577's copy. */
  plusHeld(p: Plus, now: string, fixed: string): boolean {
    if (now === '') return false;
    if ('sha256' in p) return CHECKS.sha256(now) === p.sha256 && (!p.edited || fixed !== '');
    return now === CHECKS.withInsertions(fixed, p.insert);
  },
};

/** The files T0_AT holds under a path or pattern (empty if none, or if git fails). */
function filesAtT0(spec: string): string[] {
  const r = git(['diff', '--name-only', EMPTY_TREE, T0_AT, '--', spec]);
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
}

/** Which of the three places differ from T0_AT for a whole path ([] when all equal). */
function pathDiffers(spec: string): string[] {
  const out: string[] = [];
  // The working folder, tracked files (a git error counts as a difference).
  if (git(['diff', '--quiet', T0_AT, '--', spec]).status !== 0) out.push('working folder');
  // The working folder, files git does not track yet.
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', spec]);
  if (untracked.status !== 0 || untracked.stdout.trim().length > 0)
    out.push(`untracked: ${untracked.stdout.trim().split('\n').join(', ')}`);
  if (git(['diff', '--quiet', '--cached', T0_AT, '--', spec]).status !== 0) out.push('index');
  if (git(['diff', '--quiet', T0_AT, 'HEAD', '--', spec]).status !== 0) out.push('HEAD');
  return out;
}

/** "<status>\t<file>" for each file under a path that differs from T0_AT (null if git fails). */
function changesFromT0(spec: string, where: 'working folder' | 'index' | 'HEAD'): string[] | null {
  const args =
    where === 'working folder'
      ? ['diff', '--name-status', '--no-renames', T0_AT, '--', spec]
      : where === 'index'
        ? ['diff', '--cached', '--name-status', '--no-renames', T0_AT, '--', spec]
        : ['diff', '--name-status', '--no-renames', T0_AT, 'HEAD', '--', spec];
  const r = git(args);
  if (r.status !== 0) return null;
  const out = r.stdout.split('\n').filter(Boolean);
  if (where === 'working folder') {
    const untracked = git(['ls-files', '--others', '--exclude-standard', '--', spec]);
    if (untracked.status !== 0) return null;
    out.push(
      ...untracked.stdout
        .split('\n')
        .filter(Boolean)
        .map((f) => `A\t${f}`)
    );
  }
  return out;
}

/** For an entry with a ruled change: which places do not hold 21a9577 plus exactly that change. */
function plusDiffers(spec: string, plus: Plus[]): string[] {
  const out: string[] = [];
  const expected = plus.map((p) => `${CHECKS.plusStatus(p)}\t${p.file}`);
  const places = [
    { name: 'working folder' as const, read: readWork },
    { name: 'index' as const, read: (rel: string) => show('', rel) },
    { name: 'HEAD' as const, read: (rel: string) => show('HEAD', rel) },
  ];
  for (const place of places) {
    const found = changesFromT0(spec, place.name);
    if (found === null || !CHECKS.sameChanges(found, expected)) {
      out.push(`${place.name} changes [${(found ?? ['git failed']).join(', ')}]`);
      continue;
    }
    for (const p of plus) {
      const held = CHECKS.plusHeld(p, place.read(p.file), show(T0_AT, p.file));
      if (!held) out.push(`${place.name}: ${p.file} is not 21a9577 plus the ruled change`);
    }
  }
  return out;
}

/** A file as git holds it at a revision ('' if it cannot). `:` alone is the index. */
function show(rev: string, rel: string): string {
  const r = git(['show', `${rev}:${rel}`]);
  return r.status === 0 ? r.stdout : '';
}
function readWork(rel: string): string {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
}

function layerC() {
  section('C — CONTROL: the fixed commit and the list');
  assert(
    'C',
    'C1 21a9577 is a commit git can read here',
    ok(() => git(['cat-file', '-t', T0_AT]).stdout.trim() === 'commit')
  );
  const keys = PROTECTED.map((e) => `${e.path}|${e.kind === 'path' ? '' : e.start}`);
  assert(
    'C',
    `C2 the list holds ${PROTECTED.length} entries, none twice, every zone 1 to 7 and 9 named`,
    PROTECTED.length > 0 &&
      new Set(keys).size === keys.length &&
      [1, 2, 3, 4, 5, 6, 7, 9].every((z) => PROTECTED.some((e) => e.zone === z))
  );
}

function layerG() {
  section('G — every protected path and span equals 21a9577 (working folder, index, HEAD)');
  PROTECTED.forEach((e, n) => {
    const id = `G${n + 1}`;
    if (e.kind === 'path') {
      const held = filesAtT0(e.path);
      const differs =
        held.length === 0
          ? ['nothing at 21a9577']
          : e.plus
            ? plusDiffers(e.path, e.plus)
            : pathDiffers(e.path);
      const plus = e.plus ? `, plus ${e.ruled ?? 'a ruled change'}` : '';
      assert(
        'G',
        `${id} zone ${e.zone}: ${e.path} (${held.length} file${held.length === 1 ? '' : 's'}${plus}) — ${e.why}`,
        held.length > 0 && differs.length === 0,
        `differs in: ${differs.join('; ')}`
      );
    } else {
      const fixed = CHECKS.spanOf(show(T0_AT, e.path), e.start, e.kind);
      const head = CHECKS.spanOf(show('HEAD', e.path), e.start, e.kind);
      const index = CHECKS.spanOf(show('', e.path), e.start, e.kind);
      const work = CHECKS.spanOf(readWork(e.path), e.start, e.kind);
      const where = [
        head !== fixed ? 'HEAD' : '',
        index !== fixed ? 'index' : '',
        work !== fixed ? 'working folder' : '',
      ].filter(Boolean);
      assert(
        'G',
        `${id} zone ${e.zone}: ${e.path}, the ${e.kind} "${e.start.trim().slice(0, 60)}" — ${e.why}`,
        CHECKS.spansSame(fixed, head, index, work, e.kind),
        fixed.length === 0 ? 'not found once at 21a9577' : `differs in: ${where.join(', ')}`
      );
    }
  });
}

function main() {
  layerC();
  layerG();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (reds.length) console.log(reds.map((r) => `  - ${r}`).join('\n'));
}

// A dry run imports CHECKS only (TWEAKS_GUARD_DRY_RUN=1); the suite runs otherwise.
if (process.env.TWEAKS_GUARD_DRY_RUN !== '1') {
  try {
    main();
  } catch (e) {
    console.error(e);
    failed++;
  }
  process.exit(failed > 0 ? 1 : 0);
}
