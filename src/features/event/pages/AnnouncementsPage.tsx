import { desc, eq } from 'drizzle-orm';

import { db } from '@/db';
import {
  announcements,
  eventMembers,
  gates,
  teamMembers,
  workingPoints,
} from '@/db/schema';
import { loadEventPage } from '@/features/event/workspace';
import { PageHeader } from '@/components/ui/panel';

import { AnnouncementManager } from './parts/AnnouncementManager';
import { seenCounts } from '@/server/services/general-announcements';
import { announcementAudience } from '@/server/services/push';

export async function EventAnnouncementsPage({ eventId }: { eventId: string }) {
  const { scope, locale, t } = await loadEventPage(eventId);

  const [rows, gateRows, wpRows, memberRows] = await Promise.all([
    db
      .select({
        id: announcements.id,
        title: announcements.title,
        message: announcements.message,
        priority: announcements.priority,
        audience: announcements.audience,
        gateId: announcements.gateId,
        workingPointId: announcements.workingPointId,
        eventMemberId: announcements.eventMemberId,
        gateName: gates.name,
        workingPointName: workingPoints.name,
        memberName: teamMembers.fullName,
        createdByName: announcements.createdByName,
        createdAt: announcements.createdAt,
        expiresAt: announcements.expiresAt,
        imageUrl: announcements.imageUrl,
        imageExpiresAt: announcements.imageExpiresAt,
      })
      .from(announcements)
      .leftJoin(gates, eq(announcements.gateId, gates.id))
      .leftJoin(workingPoints, eq(announcements.workingPointId, workingPoints.id))
      .leftJoin(eventMembers, eq(announcements.eventMemberId, eventMembers.id))
      .leftJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
      .where(eq(announcements.eventId, eventId))
      .orderBy(desc(announcements.createdAt)),
    db
      .select({ id: gates.id, name: gates.name })
      .from(gates)
      .where(eq(gates.eventId, eventId)),
    db
      .select({ id: workingPoints.id, name: workingPoints.name })
      .from(workingPoints)
      .where(eq(workingPoints.eventId, eventId)),
    db
      .select({ id: eventMembers.id, name: teamMembers.fullName })
      .from(eventMembers)
      .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
      .where(eq(eventMembers.eventId, eventId)),
  ]);

  // Gate leaders see event-wide announcements plus their own gate's.
  const visible = scope.gateId
    ? rows.filter((r) => r.audience === 'EVENT' || r.gateId === scope.gateId)
    : rows;

  /*
   * «Seen by X of Y»: X from the reads, Y from the same audience the
   * announcement went out to. Only the latest thirty are counted.
   */
  const counted = visible.slice(0, 30);
  const seen = await seenCounts(counted.map((r) => r.id));
  const totals = new Map(
    await Promise.all(
      counted.map(async (r) => {
        const full = rows.find((x) => x.id === r.id)!;
        const people = await announcementAudience({ eventId, audience: full.audience, gateId: full.gateId, workingPointId: full.workingPointId ?? null, eventMemberId: full.eventMemberId ?? null }).catch(() => []);
        return [r.id, people.length] as const;
      }),
    ),
  );

  return (
    <>
      <PageHeader title={t.announcement.title} subtitle={t.announcement.subtitle} />
      <AnnouncementManager
        t={t}
        locale={locale}
        eventId={eventId}
        announcements={visible.map((r) => ({
          id: r.id,
          title: r.title,
          message: r.message,
          priority: r.priority,
          audience: r.audience,
          targetName: r.gateName ?? r.workingPointName ?? r.memberName ?? null,
          createdByName: r.createdByName,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
          imageUrl: r.imageUrl,
          imageExpiresAt: r.imageExpiresAt,
          seen: seen.get(r.id) ?? 0,
          total: totals.get(r.id),
        }))}
        gates={gateRows}
        workingPoints={wpRows}
        members={memberRows}
        canManage={scope.canManage}
      />
    </>
  );
}
