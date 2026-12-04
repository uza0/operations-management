import 'server-only';

import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';

import { db } from '@/db';
import { announcementReads, attendance, eventMembers, events, generalAnnouncements, teamMembers } from '@/db/schema';

/** Days back that count as "active" for an ACTIVE-audience announcement. */
const ACTIVE_DAYS = 60;

const WORKED = ['PRESENT', 'LATE'];

function since(days: number) {
  const d = new Date(Date.now() - days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(d);
}

/** Everyone a home-page announcement is for. */
export async function generalAudience(audience: string): Promise<string[]> {
  const everyone = db
    .select({ id: teamMembers.id })
    .from(teamMembers)
    .where(and(eq(teamMembers.active, true), isNull(teamMembers.removedAt)));
  if (audience !== 'ACTIVE') return (await everyone).map((r) => r.id);
  const rows = await db
    .selectDistinct({ id: eventMembers.teamMemberId })
    .from(attendance)
    .innerJoin(eventMembers, eq(attendance.eventMemberId, eventMembers.id))
    .innerJoin(events, eq(eventMembers.eventId, events.id))
    .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
    .where(
      and(
        inArray(attendance.status, WORKED),
        gte(events.date, since(ACTIVE_DAYS)),
        eq(teamMembers.active, true),
        isNull(teamMembers.removedAt),
      ),
    );
  return rows.map((r) => r.id);
}

/** Has he worked lately enough for an ACTIVE announcement? One cheap check. */
async function isActive(teamMemberId: string) {
  const row = await db
    .select({ n: sql<number>`1` })
    .from(attendance)
    .innerJoin(eventMembers, eq(attendance.eventMemberId, eventMembers.id))
    .innerJoin(events, eq(eventMembers.eventId, events.id))
    .where(
      and(
        eq(eventMembers.teamMemberId, teamMemberId),
        inArray(attendance.status, WORKED),
        gte(events.date, since(ACTIVE_DAYS)),
      ),
    )
    .limit(1);
  return row.length > 0;
}

export type HomeAnnouncement = {
  id: string;
  title: string;
  message: string;
  priority: string;
  pinned: boolean;
  imageUrl: string | null;
  createdAt: Date;
};

/** What his home page shows: live ones for him, pinned first, newest next. */
export async function announcementsForMember(teamMemberId: string): Promise<HomeAnnouncement[]> {
  const now = new Date();
  const rows = await db
    .select({
      id: generalAnnouncements.id,
      title: generalAnnouncements.title,
      message: generalAnnouncements.message,
      priority: generalAnnouncements.priority,
      pinned: generalAnnouncements.pinned,
      imageUrl: generalAnnouncements.imageUrl,
      audience: generalAnnouncements.audience,
      createdAt: generalAnnouncements.createdAt,
    })
    .from(generalAnnouncements)
    .where(or(isNull(generalAnnouncements.expiresAt), gte(generalAnnouncements.expiresAt, now)))
    .orderBy(desc(generalAnnouncements.pinned), desc(generalAnnouncements.createdAt))
    .limit(10);
  if (rows.length === 0) return [];
  const active = rows.some((r) => r.audience === 'ACTIVE') ? await isActive(teamMemberId) : false;
  return rows.filter((r) => r.audience !== 'ACTIVE' || active).map(({ audience: _a, ...rest }) => rest);
}

/** First sight only; a second visit changes nothing. */
export async function markAnnouncementsSeen(teamMemberId: string, ids: string[]) {
  if (ids.length === 0) return;
  const now = new Date();
  await db
    .insert(announcementReads)
    .values(ids.map((announcementId) => ({ announcementId, teamMemberId, seenAt: now })))
    .onConflictDoNothing();
}

/** «Seen by» counts for a list of announcement ids. */
export async function seenCounts(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: announcementReads.announcementId, n: sql<number>`count(*)` })
    .from(announcementReads)
    .where(inArray(announcementReads.announcementId, ids))
    .groupBy(announcementReads.announcementId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

export async function listGeneralAnnouncements() {
  const rows = await db.select().from(generalAnnouncements).orderBy(desc(generalAnnouncements.createdAt)).limit(50);
  const seen = await seenCounts(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, seen: seen.get(r.id) ?? 0 }));
}
