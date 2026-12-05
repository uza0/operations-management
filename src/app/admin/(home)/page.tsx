import Link from 'next/link';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import { db } from '@/db';
import { eventAccess, teamMembers } from '@/db/schema';
import { requireRole } from '@/server/auth/rbac';
import { getT } from '@/lib/i18n/server';
import { listEventsForUser } from '@/server/services/events';
import { listRecentAudit } from '@/server/services/audit';
import { PageHeader, Panel, StatTile, StatStrip } from '@/components/ui/panel';
import { EmptyState, Notice } from '@/components/ui/states';
import { EventCard } from '@/components/event/EventCard';
import {
  IconAlert,
  IconCalendar,
  IconPlus,
  IconUsers,
  IconCheckCircle,
  IconTarget,
} from '@/components/ui/icons';
import { formatDate, formatDateTime, todayISO } from '@/lib/time';
import { needsClosing, overdueToReady } from '@/server/services/lifecycle';
import { sweepInBackground } from '@/server/services/sweep';
import { format } from '@/lib/i18n';
import type { AuditAction } from '@/lib/constants';

export default async function AdminDashboard() {
  /*
   * The clock, ticked from the office too.
   *
   * It used to tick only on a promoter's page and on whatever cron fires,
   * which meant a supervisor could watch an evening sit at READY an hour
   * after its crew was due — the one screen where that is most obvious was
   * the one screen that never moved it.
   */
  sweepInBackground();

  const user = await requireRole('ADMIN');
  const { locale, t } = await getT();

  const [allEvents, memberCount, recentActivity] = await Promise.all([
    listEventsForUser(user),
    db.$count(teamMembers, eq(teamMembers.active, true)),
    listRecentAudit(8),
  ]);

  const today = todayISO();
  const live = allEvents.filter((e) => e.status === 'LIVE');
  const upcoming = allEvents.filter(
    (e) => ['DRAFT', 'PLANNING', 'READY'].includes(e.status) && e.date >= today,
  );
  const completed = allEvents.filter((e) =>
    ['COMPLETED', 'ARCHIVED'].includes(e.status),
  );
  const openIssues = allEvents.reduce((n, e) => n + e.openIssues, 0);
  const leaderGrants = allEvents.length
    ? await db
        .select({ eventId: eventAccess.eventId })
        .from(eventAccess)
        .where(
          and(
            inArray(eventAccess.eventId, allEvents.map((event) => event.id)),
            eq(eventAccess.role, 'TEAM_LEADER'),
            isNull(eventAccess.gateId),
          ),
        )
    : [];
  const eventsWithLeader = new Set(leaderGrants.map((grant) => grant.eventId));
  /*
   * Two things the clock has already decided, placed first because both are
   * money standing still: an evening nobody closed, and an evening whose
   * crew was due and which was never sent to them at all. The second is the
   * one the system deliberately refuses to fix by itself.
   */
  const [unsentRows, unclosedRows] = await Promise.all([overdueToReady(), needsClosing()]);
  /* Only the ones this account can already see — the list is a shortcut, not a leak. */
  const byId = new Map(allEvents.map((event) => [event.id, event]));
  const unsent = unsentRows.map((row) => byId.get(row.id)).filter((e) => e !== undefined);
  const unclosed = unclosedRows.map((row) => byId.get(row.id)).filter((e) => e !== undefined);

  /*
   * Three days of a crew's money standing still is no longer an item in a
   * list. It sits at the top of the page until somebody marks the names.
   */
  const DAY = 24 * 60 * 60 * 1000;
  const stale = unclosedRows.filter((row) => Date.now() - (row.ended + row.grace) >= 3 * DAY);

  const attentionItems = [
    ...unsent.map((event) => ({
      key: `unsent-${event.id}`,
      event,
      href: `/admin/events/${event.id}`,
      title: t.dashboard.attentionNeverSent,
    })),
    ...unclosed.map((event) => ({
      key: `unclosed-${event.id}`,
      event,
      href: `/admin/events/${event.id}/attendance`,
      title: t.dashboard.attentionNeedsClosing,
    })),
    ...allEvents
      .filter((event) => event.openIssues > 0)
      .map((event) => ({
        key: `issues-${event.id}`,
        event,
        href: `/admin/events/${event.id}/issues`,
        title: format(t.dashboard.attentionOpenIssues, { n: event.openIssues }),
      })),
    ...allEvents
      .filter(
        (event) =>
          !eventsWithLeader.has(event.id) &&
          !['COMPLETED', 'ARCHIVED'].includes(event.status),
      )
      .map((event) => ({
        key: `leader-${event.id}`,
        event,
        href: `/admin/events/${event.id}/edit`,
        title: t.dashboard.attentionMissingLeader,
      })),
    ...upcoming
      .filter((event) => ['DRAFT', 'PLANNING'].includes(event.status))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((event) => ({
        key: `setup-${event.id}`,
        event,
        href: `/admin/events/${event.id}`,
        title: t.dashboard.attentionIncomplete,
      })),
  ].slice(0, 6);

  const pendingPhotos = Number(
    (await db.select({ n: sql<number>`count(*)` }).from(teamMembers).where(and(isNotNull(teamMembers.pendingPhotoUrl), isNull(teamMembers.removedAt))).get())?.n ?? 0,
  );

  return (
    <>
      {pendingPhotos > 0 ? (
        <div className="mb-4">
          <Link href="/admin/team#pending-photos" className="block">
            <Notice tone="warn">{format(t.team.pendingPhotos, { n: pendingPhotos })} — {t.team.reviewNow}</Notice>
          </Link>
        </div>
      ) : null}
      {stale.length > 0 ? (
        <div className="mb-4">
          <Notice tone="crit">{format(t.dashboard.closingBanner, { n: stale.length })}</Notice>
        </div>
      ) : null}

      <PageHeader
        title={t.dashboard.title}
        subtitle={t.dashboard.subtitle}
        action={
          <>
            <Link href="/admin/events/new" className="btn-primary">
              <IconPlus width={16} height={16} />
              {t.dashboard.createEvent}
            </Link>
            {live[0] ? (
              <Link href={`/admin/events/${live[0].id}`} className="btn-secondary">
                <IconTarget width={16} height={16} />
                {t.dashboard.openLiveEvent}
              </Link>
            ) : null}
          </>
        }
      />

      <StatStrip cols={5}>
        <StatTile
          label={t.dashboard.activeEvents}
          value={live.length}
          tone={live.length ? 'ok' : 'neutral'}
          hint={live.length ? live[0].name : t.dashboard.noLiveEvent}
          icon={<IconTarget width={16} height={16} />}
        />
        <StatTile
          label={t.dashboard.upcomingEvents}
          value={upcoming.length}
          icon={<IconCalendar width={16} height={16} />}
        />
        <StatTile
          label={t.dashboard.completedEvents}
          value={completed.length}
          icon={<IconCheckCircle width={16} height={16} />}
        />
        <StatTile
          label={t.dashboard.totalMembers}
          value={memberCount}
          icon={<IconUsers width={16} height={16} />}
        />
        <StatTile
          label={t.dashboard.openIssues}
          value={openIssues}
          tone={openIssues ? 'crit' : 'ok'}
          icon={<IconAlert width={16} height={16} />}
        />
      </StatStrip>

      <div className="mt-5">
        <Panel
          title={t.dashboard.attention}
          subtitle={t.dashboard.attentionHint}
          action={<Link href="/admin/events" className="btn-ghost btn-sm">{t.nav.events}</Link>}
          bodyClassName="p-0"
        >
          {attentionItems.length === 0 ? (
            <p className="px-4 py-5 text-[13.5px] text-ink-400">{t.dashboard.attentionEmpty}</p>
          ) : (
            <ul className="divide-y divide-ink-800">
              {attentionItems.map((item) => (
                <li key={item.key}>
                  <Link href={item.href} className="flex min-h-[64px] items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-ink-850/60 sm:px-5">
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold text-ink-100">{item.title}</span>
                      <span className="mt-1 block truncate text-[12.5px] text-ink-400">
                        {item.event.name} · {formatDate(item.event.date, locale)} · {item.event.venueName}
                      </span>
                    </span>
                    <span className="shrink-0 text-[12.5px] font-semibold text-brand-300">{t.common.view}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel
            title={t.dashboard.recentEvents}
            action={
              <Link href="/admin/events" className="btn-ghost btn-sm">
                {t.common.view}
              </Link>
            }
            bodyClassName="p-4 sm:p-5"
          >
            {allEvents.length === 0 ? (
              <EmptyState
                title={t.event.empty}
                hint={t.event.emptyHint}
                icon={<IconCalendar width={20} height={20} />}
                action={
                  <Link href="/admin/events/new" className="btn-primary btn-sm">
                    <IconPlus width={15} height={15} />
                    {t.dashboard.createEvent}
                  </Link>
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {allEvents.slice(0, 4).map((event) => (
                  <EventCard
                    key={event.id}
                    event={event}
                    t={t}
                    locale={locale}
                    href={`/admin/events/${event.id}`}
                  />
                ))}
              </div>
            )}
          </Panel>
        </div>

        <div className="space-y-4">
          {/*
            The "quick actions" box that stood here offered three links: one
            to the button already at the top of this page, and two to pages
            that are one tap away in the menu beside it. Three ways to the
            same place is not speed, it is a page that has not decided where
            things live.
          */}
          <Panel title={t.dashboard.recentActivity} bodyClassName="p-0">
            {recentActivity.length === 0 ? (
              <EmptyState title={t.audit.empty} hint={t.audit.emptyHint} />
            ) : (
              <ul className="divide-y divide-ink-800">
                {recentActivity.map((row) => (
                  <li key={row.id} className="px-4 py-3">
                    <p className="text-[13.5px] leading-5 text-ink-200">{row.summary}</p>
                    <p className="mt-1 text-[12.5px] text-ink-500">
                      {t.enums.auditAction[row.action as AuditAction]} · {row.actorName} ·{' '}
                      <span className="nums">{formatDateTime(row.createdAt, locale)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
