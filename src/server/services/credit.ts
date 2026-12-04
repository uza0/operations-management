import 'server-only';

import { and, eq, exists, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or } from 'drizzle-orm';

import { db } from '@/db';
import { HIDDEN_FROM_CREW } from '@/lib/constants';
import {
  assignments,
  attendance,
  eventMembers,
  events,
  gates,
  seatSetupDetails,
  seatSetupMembers,
  teamMembers,
  venues,
  workingPoints,
} from '@/db/schema';
import { SEAT_SETUP_PAY } from '@/lib/money';
import type { AttendanceStatus } from '@/lib/constants';

/**
 * Work credit — what a person is owed for an event, in Iraqi dinars.
 *
 * The company pays by the event, not by the hour or the day: a promoter who
 * works an evening earns that event's rate, and the number that matters at the
 * end of a month is the sum of those rates. Most people are on the same rate,
 * and a handful are not — a gate leader, someone who also came the day before
 * to lay out the hall — so the rate lives in two places and only two:
 *
 *   • the event carries the figure everyone starts from (35,000 by default)
 *   • a person can be put on their own figure for that event
 *
 * Credit then has exactly one rule, written here and nowhere else:
 *
 *   • someone who worked the event earns the event's rate
 *   • someone marked absent earns nothing, excused or not
 *   • a figure entered against a person wins over both
 *
 * "Worked" means present or late. Lateness is a timekeeping fact that belongs
 * in the report; it is not a pay cut the system applies on its own.
 */

/**
 * Credit is only final once the event is over. A LIVE event's attendance is
 * still being written, so its figure is shown but never folded into a balance
 * the accounts department is meant to pay against.
 */
export const CLOSED_STATUSES = ['COMPLETED', 'ARCHIVED'];
/** Cancellation releases costs and chair work, never the concert's wages. */
export const EXPENSE_PAYABLE_STATUSES = [...CLOSED_STATUSES, 'CANCELLED'];

/**
 * What one person is on for one event, resolved from the three places the
 * answer can live.
 *
 * The figure is stamped onto the membership when the invitation goes out, and
 * that stamp is what a settled event is judged by for ever. But a stamp is
 * only as good as every code path that remembers to make one — and one of
 * them did not. Cloning last month's event copied the team and left the
 * figure null, so a man on forty was invited to the new match at the event's
 * own thirty, and a man on a monthly contract was invited at thirty too.
 *
 * So the stamp is no longer the only source. For an event this system has
 * not yet handed money over for, a missing stamp falls through to the rate
 * standing on the person today — which is the thing the supervisor actually
 * set, and the thing he expects to apply everywhere. Once the money has gone
 * out, the stamp alone decides, because the books have to agree with what is
 * in people's pockets.
 *
 * Order, for an unpaid event: the person's monthly contract beats everything;
 * then a figure set against this one event; then his standing rate; then the
 * event's own default.
 */
export function effectiveRate(input: {
  /** True once this membership went out in a handover. */
  paid: boolean;
  /** What the membership was stamped with. */
  payMode: string | null;
  payAmount: number | null;
  /** What the person is on today. */
  personSalaried?: boolean | null;
  personDefaultPay?: number | null;
  eventDefault: number;
}): number | null {
  if (input.paid) {
    return input.payMode === 'SALARIED' ? null : (input.payAmount ?? input.eventDefault);
  }

  if (input.payMode === 'SALARIED' || input.personSalaried) return null;

  return input.payAmount ?? input.personDefaultPay ?? input.eventDefault;
}

/** Statuses that earn the event's default credit with no one intervening. */
export const WORKED_STATUSES: AttendanceStatus[] = ['PRESENT', 'LATE'];

/**
 * What this system owes one person for one event.
 *
 * `null` is not zero. Zero is "worked nothing, earned nothing"; null is "not
 * this system's business" — the few people on a monthly contract with the
 * company, whose pay is settled elsewhere. Every caller has to say which of
 * the two it is showing, which is the point of returning null rather than a
 * harmless-looking 0.
 */
export function creditFor(input: {
  status: AttendanceStatus | null;
  /** The person's own figure, or null to follow the event. */
  payAmount: number | null;
  eventDefault: number;
  /** 'SALARIED' means the company pays them monthly; this ledger does not. */
  payMode?: string | null;
  /**
   * The event's own state. Before it is over there is nothing to judge yet,
   * so the answer is the rate — what he stands to earn. Once it is over the
   * answer is what he earned, which is nothing if he did not come.
   *
   * This distinction used to be absent, and it stopped mattering the day
   * every invitation started carrying the person's standing rate: a figure
   * was always present, the figure always won, and "someone marked absent
   * earns nothing" quietly became a sentence that was true in this comment
   * and nowhere in the code.
   */
  eventStatus?: string | null;
  /** True once this membership went out in a handover — see effectiveRate. */
  paid?: boolean;
  /** What the person is on today, for an event not yet paid out. */
  personSalaried?: boolean | null;
  personDefaultPay?: number | null;
}): number | null {
  const rate = effectiveRate({
    paid: input.paid ?? false,
    payMode: input.payMode ?? null,
    payAmount: input.payAmount,
    personSalaried: input.personSalaried,
    personDefaultPay: input.personDefaultPay,
    eventDefault: input.eventDefault,
  });
  if (rate === null) return null;
  if (input.eventStatus === 'CANCELLED') return 0;

  const settled = input.eventStatus
    ? CLOSED_STATUSES.includes(input.eventStatus)
    : false;
  if (!settled) return rate;

  return input.status && WORKED_STATUSES.includes(input.status) ? rate : 0;
}

export type LedgerLine = {
  eventId: string;
  eventName: string;
  eventDate: string;
  eventStatus: string;
  venueName: string | null;
  locationName: string | null;
  task: string | null;
  status: AttendanceStatus;
  checkInTime: string | null;
  checkOutTime: string | null;
  /** null when the company pays this person monthly — see creditFor. */
  amount: number | null;
  /**
   * The flat fee for setting out the chairs the day before, when they were on
   * that crew and turned up. Kept beside the event's own figure rather than
   * folded into it: they are two days' work at two different rates, and a
   * single merged number is one nobody can check.
   */
  seatAmount: number | null;
  /** Chair money already included in a payment file with its own stamp. */
  seatPaidAmount: number | null;
  /** Chair pay was released independently from the event. */
  detachedSeatPay: boolean;
  /** How many chair days that figure is, so it can be read rather than trusted. */
  seatDays: number;
  note: string | null;
  /** True once this line went out in a handover; it is no longer owed. */
  paid: boolean;
  /** False while the event is still open — counted separately. */
  closed: boolean;
};

export type MemberLedger = {
  memberId: string;
  name: string;
  employeeCode: string;
  phone: string | null;
  active: boolean;
  lines: LedgerLine[];
  /** Over, and not yet handed over — the figure payroll pays against. */
  totalAmount: number;
  /** From events still running, kept apart so nothing is paid early. */
  pendingAmount: number;
  /** Already handed over in an earlier settlement. */
  paidAmount: number;
  eventsWorked: number;
};

type Range = { from?: string; to?: string };

/** The raw rows behind every ledger: one per person per event they were on. */
async function ledgerRows(where: { memberIds?: string[]; range?: Range }) {
  /*
   * A draft owes nobody anything.
   *
   * It is an evening somebody is still building — the date moves, the names
   * on it come off again — so a figure against it is a promise the company
   * has not made. Leaving it in produced the worst of both: the event was
   * hidden from the man's page and its money was still sitting in "قيد
   * الاحتساب", a number with nothing behind it to explain it.
   *
   * Planning is in the same list now, for the same reason and by the same
   * rule the crew's own pages use: an evening is theirs from READY, and a
   * figure for one they cannot see is the exact complaint this comment was
   * written about.
   *
   * Approved detached chair work is independent of the event's stage and date.
   * Keep that work visible even when the concert is postponed in planning.
   */
  const chairDates = [];
  const eventDates = [];
  if (where.range?.from) {
    chairDates.push(gte(seatSetupDetails.date, where.range.from));
    eventDates.push(gte(events.date, where.range.from));
  }
  if (where.range?.to) {
    chairDates.push(lte(seatSetupDetails.date, where.range.to));
    eventDates.push(lte(events.date, where.range.to));
  }
  const detachedChairs = and(
    isNotNull(events.seatPayDetachedAt),
    exists(db.select({ id: seatSetupMembers.id }).from(seatSetupMembers)
      .innerJoin(seatSetupDetails, eq(seatSetupMembers.detailId, seatSetupDetails.id))
      .where(and(
        eq(seatSetupMembers.eventMemberId, eventMembers.id),
        eq(seatSetupMembers.attended, true),
        isNull(seatSetupMembers.declinedAt),
        ...chairDates,
      ))),
  );
  const conditions = [or(notInArray(events.status, HIDDEN_FROM_CREW), detachedChairs)];
  if (where.memberIds && where.memberIds.length > 0) {
    conditions.push(inArray(eventMembers.teamMemberId, where.memberIds));
  }
  if (eventDates.length) conditions.push(or(and(...eventDates), detachedChairs));

  return db
    .select({
      teamMemberId: eventMembers.teamMemberId,
      eventMemberId: eventMembers.id,
      eventId: events.id,
      eventName: events.name,
      eventDate: events.date,
      eventStatus: events.status,
      seatPayDetachedAt: events.seatPayDetachedAt,
      eventDefault: events.payDefault,
      venueName: venues.name,
      memberStatus: eventMembers.status,
      chairSetupOnly: eventMembers.chairSetupOnly,
      payAmount: eventMembers.payAmount,
      payMode: eventMembers.payMode,
      payoutId: eventMembers.payoutId,
      personSalaried: teamMembers.salaried,
      personDefaultPay: teamMembers.defaultPay,
      creditNote: eventMembers.creditNote,
      status: attendance.status,
      checkInTime: attendance.checkInTime,
      checkOutTime: attendance.checkOutTime,
      gateName: gates.name,
      workingPointName: workingPoints.name,
      task: assignments.task,
    })
    .from(eventMembers)
    .innerJoin(events, eq(eventMembers.eventId, events.id))
    .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
    .leftJoin(venues, eq(events.venueId, venues.id))
    .leftJoin(attendance, eq(attendance.eventMemberId, eventMembers.id))
    .leftJoin(
      assignments,
      and(
        eq(assignments.eventMemberId, eventMembers.id),
        eq(assignments.status, 'ASSIGNED'),
      ),
    )
    .leftJoin(gates, eq(assignments.gateId, gates.id))
    .leftJoin(workingPoints, eq(assignments.workingPointId, workingPoints.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .all();
}

/**
 * What each person is owed for setting out chairs, per event membership.
 *
 * Summed in its own query rather than joined onto the ledger: a big event is
 * built over two or three days, and a join would hand back the event's own
 * line once per chair day and quietly pay it twice.
 */
type SeatPay = {
  /** Days he is down for and has not refused — what he can still expect. */
  expected: Map<string, number>;
  /** Days he was confirmed at — what he has actually earned. */
  earned: Map<string, number>;
  unpaidEarned: Map<string, number>;
  paidEarned: Map<string, number>;
  /*
   * And how many days each of those is.
   *
   * The money alone cannot answer the question people actually ask. A man
   * looking at ninety thousand for an evening he was paid thirty for wants to
   * know where the other sixty came from, and "two days of chairs" is the
   * answer. A single total is a number he has to take on trust.
   */
  expectedDays: Map<string, number>;
  earnedDays: Map<string, number>;
  unpaidEarnedDays: Map<string, number>;
};

export async function seatPayByMember(range?: Range): Promise<SeatPay> {
  const rows = await db
    .select({
      eventMemberId: seatSetupMembers.eventMemberId,
      pay: seatSetupDetails.payAmount,
      attended: seatSetupMembers.attended,
      declinedAt: seatSetupMembers.declinedAt,
      payoutId: seatSetupMembers.payoutId,
      notifiedAt: seatSetupMembers.notifiedAt,
      memberStatus: eventMembers.status,
      chairSetupOnly: eventMembers.chairSetupOnly,
      detachedAt: events.seatPayDetachedAt,
      date: seatSetupDetails.date,
    })
    .from(seatSetupMembers)
    .innerJoin(seatSetupDetails, eq(seatSetupMembers.detailId, seatSetupDetails.id))
    .innerJoin(eventMembers, eq(seatSetupMembers.eventMemberId, eventMembers.id))
    .innerJoin(events, eq(seatSetupDetails.eventId, events.id));

  const expected = new Map<string, number>();
  const earned = new Map<string, number>();
  const unpaidEarned = new Map<string, number>();
  const paidEarned = new Map<string, number>();
  const expectedDays = new Map<string, number>();
  const earnedDays = new Map<string, number>();
  const unpaidEarnedDays = new Map<string, number>();
  const add = (map: Map<string, number>, id: string, pay: number) =>
    map.set(id, (map.get(id) ?? 0) + pay);

  for (const row of rows) {
    if (row.detachedAt && (
      (range?.from && row.date < range.from) || (range?.to && row.date > range.to)
    )) continue;
    if (row.chairSetupOnly && !row.notifiedAt && !(row.detachedAt && row.attended)) continue;
    if (
      row.memberStatus === 'CANCELLED' &&
      !row.chairSetupOnly &&
      !(row.detachedAt && row.attended)
    ) continue;
    const pay = row.pay ?? SEAT_SETUP_PAY;
    if (!row.declinedAt) {
      add(expected, row.eventMemberId, pay);
      add(expectedDays, row.eventMemberId, 1);
    }
    if (row.attended && !row.declinedAt) {
      add(earned, row.eventMemberId, pay);
      add(earnedDays, row.eventMemberId, 1);
      if (row.payoutId) {
        add(paidEarned, row.eventMemberId, pay);
      } else {
        add(unpaidEarned, row.eventMemberId, pay);
        add(unpaidEarnedDays, row.eventMemberId, 1);
      }
    }
  }
  return { expected, earned, unpaidEarned, paidEarned, expectedDays, earnedDays, unpaidEarnedDays };
}

function toLine(
  row: Awaited<ReturnType<typeof ledgerRows>>[number],
  seatPay: SeatPay,
  range?: Range,
): LedgerLine {
  const status = (row.status ?? 'PENDING') as AttendanceStatus;
  const closed = EXPENSE_PAYABLE_STATUSES.includes(row.eventStatus);
  const eventInRange = (!range?.from || row.eventDate >= range.from) &&
    (!range?.to || row.eventDate <= range.to);
  const eventAmount = creditFor({
    status,
    payAmount: row.payAmount,
    eventDefault: row.eventDefault,
    payMode: row.payMode,
    eventStatus: row.eventStatus,
    paid: row.payoutId !== null,
    personSalaried: row.personSalaried,
    personDefaultPay: row.personDefaultPay,
  });
  return {
    eventId: row.eventId,
    eventName: row.eventName,
    eventDate: row.eventDate,
    eventStatus: row.eventStatus,
    venueName: row.venueName,
    locationName: row.gateName ?? row.workingPointName ?? null,
    task: row.task,
    status,
    checkInTime: row.checkInTime,
    checkOutTime: row.checkOutTime,
    amount: eventAmount !== null &&
      (row.chairSetupOnly || HIDDEN_FROM_CREW.includes(row.eventStatus) || !eventInRange)
      ? 0 : eventAmount,
    /*
     * Salaried people are outside this ledger for the chairs too: the flat fee
     * is event pay by another name, and their pay is settled elsewhere.
     *
     * For everyone else the chair fee follows the same clock as the event's
     * own figure: while the event is still ahead this is what he can expect
     * for the days he is down for, and once it is over it is what he was
     * actually confirmed at. The two differed before, and that is why a
     * Thursday afternoon showed nothing at all in "قيد الاحتساب" — the
     * expected column was reading a fact that only exists afterwards.
     */
    seatAmount:
      row.payMode === 'SALARIED' || (row.payoutId === null && row.personSalaried)
        ? null
        : ((closed || row.seatPayDetachedAt
            ? seatPay.unpaidEarned
            : seatPay.expected).get(row.eventMemberId) ?? null),
    seatPaidAmount:
      row.payMode === 'SALARIED' || (row.payoutId === null && row.personSalaried)
        ? null
        : (seatPay.paidEarned.get(row.eventMemberId) ?? null),
    detachedSeatPay: row.seatPayDetachedAt !== null,
    seatDays:
      (closed || row.seatPayDetachedAt
        ? seatPay.unpaidEarnedDays
        : seatPay.expectedDays).get(row.eventMemberId) ?? 0,
    note: row.creditNote,
    paid: row.payoutId !== null,
    closed,
  };
}

/** Unpaid event wages and released chair wages have independent payment stamps. */
export function owedForLine(line: LedgerLine): number {
  return (line.closed && !line.paid ? line.amount ?? 0 : 0) +
    (line.closed || line.detachedSeatPay ? line.seatAmount ?? 0 : 0);
}

function summarise(
  person: { id: string; fullName: string; employeeCode: string; phone: string | null; active: boolean },
  lines: LedgerLine[],
): MemberLedger {
  const sorted = [...lines].sort((a, b) => b.eventDate.localeCompare(a.eventDate));
  return {
    memberId: person.id,
    name: person.fullName,
    employeeCode: person.employeeCode,
    phone: person.phone,
    active: person.active,
    lines: sorted,
    /* A null line is outside this ledger, so it adds nothing to either total. */
    /* Owed: the event is over and the money has not gone out yet. */
    totalAmount: sorted.reduce(
      (sum, l) => sum + owedForLine(l),
      0,
    ),
    pendingAmount: sorted.reduce(
      (sum, l) =>
        sum +
        (!l.closed ? l.amount ?? 0 : 0) +
        (!l.closed && !l.detachedSeatPay ? l.seatAmount ?? 0 : 0),
      0,
    ),
    /* Event wages and chair shifts can now be handed over independently. */
    paidAmount: sorted.reduce(
      (sum, l) => sum + (l.paid ? l.amount ?? 0 : 0) + (l.seatPaidAmount ?? 0),
      0,
    ),
    eventsWorked: sorted.filter((l) => l.closed && (l.amount ?? 0) > 0).length,
  };
}

/** One person's record: every event they were on, and what it was worth. */
export async function memberLedger(
  teamMemberId: string,
  range?: Range,
): Promise<MemberLedger | null> {
  const person = await db.query.teamMembers.findFirst({
    where: eq(teamMembers.id, teamMemberId),
  });
  if (!person) return null;

  const [rows, seatPay, visibleChairRows] = await Promise.all([
    ledgerRows({ memberIds: [teamMemberId], range }),
    seatPayByMember(range),
    db.select({ eventMemberId: eventMembers.id })
      .from(eventMembers)
      .innerJoin(seatSetupMembers, eq(seatSetupMembers.eventMemberId, eventMembers.id))
      .innerJoin(seatSetupDetails, eq(seatSetupMembers.detailId, seatSetupDetails.id))
      .where(and(
        eq(eventMembers.teamMemberId, teamMemberId),
        eq(eventMembers.chairSetupOnly, true),
        isNotNull(seatSetupMembers.notifiedAt),
        inArray(seatSetupDetails.status, ['READY', 'IN_PROGRESS', 'COMPLETED', 'ARCHIVED']),
      )),
  ]);
  const visibleChairMemberships = new Set(visibleChairRows.map((row) => row.eventMemberId));
  return summarise(
    person,
    rows
      .filter((row) => !row.chairSetupOnly || visibleChairMemberships.has(row.eventMemberId) ||
        (row.seatPayDetachedAt && ((seatPay.unpaidEarned.get(row.eventMemberId) ?? 0) > 0 ||
          (seatPay.paidEarned.get(row.eventMemberId) ?? 0) > 0)))
      .map((row) => toLine(row, seatPay, range)),
  );
}

/**
 * Everyone's record over a period — the payroll view.
 *
 * People who never worked in the window are included with a zero balance
 * rather than dropped: a payroll sheet that silently omits a name is worse
 * than one that shows a zero next to it.
 */
export async function payrollLedger(range?: Range): Promise<MemberLedger[]> {
  const people = await db.select().from(teamMembers).all();
  const [rows, seatPay] = await Promise.all([ledgerRows({ range }), seatPayByMember(range)]);

  const byMember = new Map<string, LedgerLine[]>();
  for (const row of rows) {
    const list = byMember.get(row.teamMemberId) ?? [];
    list.push(toLine(row, seatPay, range));
    byMember.set(row.teamMemberId, list);
  }

  return people
    .map((person) => summarise(person, byMember.get(person.id) ?? []))
    .sort(
      (a, b) => b.totalAmount - a.totalAmount || a.employeeCode.localeCompare(b.employeeCode),
    );
}

/* -------------------------------------------------------------------------- */
/* what a handover freezes                                                    */
/* -------------------------------------------------------------------------- */

export type PayoutLock =
  /** Nothing has gone out for this line; it is ordinary work in progress. */
  | { locked: false }
  /** It went out, and this person may not change what it was paid on. */
  | { locked: true; mayOverride: false }
  /** It went out, and this person may — at the cost of saying so afterwards. */
  | { locked: true; mayOverride: true; eventId: string };

/**
 * Whether a night's attendance is still anybody's to change.
 *
 * Attendance is what decided the money. Once a line has gone out in a payment
 * file, changing what it was decided on leaves the system's record saying one
 * thing and the transfer that reached the man saying another — and nothing
 * anywhere would notice.
 *
 * So the line freezes with the handover. A leader cannot touch it at all: he
 * is the one who files it, and the week after is exactly when a quiet
 * correction looks like tidying up. A supervisor can, because sometimes the
 * record really is wrong and somebody must be able to say so — but the event
 * is marked afterwards, so that the disagreement between the record and the
 * money is visible rather than discovered.
 */
export async function payoutLock(
  eventMemberId: string,
  role: 'ADMIN' | 'TEAM_LEADER' | 'GATE_LEADER' | 'MEMBER',
): Promise<PayoutLock> {
  const row = await db
    .select({ payoutId: eventMembers.payoutId, eventId: eventMembers.eventId })
    .from(eventMembers)
    .where(eq(eventMembers.id, eventMemberId))
    .get();
  if (!row?.payoutId) return { locked: false };
  if (role === 'ADMIN') return { locked: true, mayOverride: true, eventId: row.eventId };
  return { locked: true, mayOverride: false };
}

/**
 * Records that somebody changed a paid night after it was paid.
 *
 * The mark lives on the event rather than on the line: whoever is looking at
 * the week wants to know which evening to re-read, and a flag on one of
 * forty rows is a flag nobody finds.
 */
export async function markEditedAfterPayout(eventId: string) {
  const before = await db.query.events.findFirst({ where: eq(events.id, eventId), columns: { name: true, editedAfterPayoutAt: true } });
  await db
    .update(events)
    .set({ editedAfterPayoutAt: new Date(), updatedAt: new Date() })
    .where(eq(events.id, eventId));
  /* Once per event: the first edit after its pay went out is the one worth a message. */
  if (before && !before.editedAfterPayoutAt) {
    const { sendLater, sendTelegram, escapeHtml } = await import('./telegram');
    await sendLater(() => sendTelegram('database', `✏️ <b>تعديل على فعالية بعد صرف رواتبها</b>\n${escapeHtml(before.name)}\nراجع ملف الرواتب القادم.`));
  }
}
