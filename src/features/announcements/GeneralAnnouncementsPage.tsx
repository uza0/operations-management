import { getT } from '@/lib/i18n/server';
import { format } from '@/lib/i18n';
import { formatDateTime } from '@/lib/time';
import { PageHeader, Panel } from '@/components/ui/panel';
import { Badge, priorityTone } from '@/components/ui/status';
import { EmptyState } from '@/components/ui/states';
import { ConfirmSubmit } from '@/components/ui/client';
import { AnnouncementImage } from '@/components/ui/AnnouncementImage';
import type { Priority } from '@/lib/constants';
import { listGeneralAnnouncements } from '@/server/services/general-announcements';
import {
  deleteGeneralAnnouncementAction,
  togglePinGeneralAnnouncementAction,
} from '@/server/actions/general-announcements';

import { GeneralAnnouncementForm } from './GeneralAnnouncementForm';

export async function GeneralAnnouncementsPage() {
  const { t, locale } = await getT();
  const rows = await listGeneralAnnouncements();
  const now = Date.now();

  return (
    <>
      <PageHeader title={t.generalAnn.nav} subtitle={t.generalAnn.subtitle} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_1fr]">
        <Panel title={t.generalAnn.newTitle}>
          <GeneralAnnouncementForm t={t} />
        </Panel>
        <div className="space-y-3">
          {rows.length === 0 ? (
            <EmptyState title={t.generalAnn.empty} />
          ) : (
            rows.map((row) => {
              const expired = row.expiresAt ? row.expiresAt.getTime() < now : false;
              return (
                <article
                  key={row.id}
                  className={`rounded-card border border-ink-700 bg-ink-900 p-4 ${expired ? 'opacity-60' : ''}`}
                >
                  <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-[15px] font-semibold text-ink-100">{row.title}</h3>
                      <p className="mt-0.5 text-[12px] text-ink-500">
                        {row.audience === 'ACTIVE' ? t.generalAnn.audienceActive : t.generalAnn.audienceAll} ·{' '}
                        {row.createdByName} · <span className="nums">{formatDateTime(row.createdAt, locale)}</span>
                      </p>
                      <p className="nums mt-1 text-[12px] font-semibold text-info-text">
                        {format(t.announcement.seenBy, { n: row.seen, total: row.audienceSize })}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {row.pinned ? <Badge tone="info">{t.generalAnn.pinnedBadge}</Badge> : null}
                      {expired ? <Badge tone="neutral">{t.generalAnn.expired}</Badge> : null}
                      <Badge tone={priorityTone[row.priority as Priority]}>{t.enums.priority[row.priority as Priority]}</Badge>
                    </div>
                  </div>
                  <p className="whitespace-pre-line text-[14px] leading-relaxed text-ink-200">{row.message}</p>
                  {row.imageUrl ? (
                    <div className="mt-3">
                      <AnnouncementImage url={row.imageUrl} alt={row.title} />
                    </div>
                  ) : null}
                  <div className="mt-3 flex justify-end gap-2">
                    <form action={togglePinGeneralAnnouncementAction}>
                      <input type="hidden" name="id" value={row.id} />
                      <button className="btn-ghost btn-sm">{row.pinned ? t.generalAnn.unpin : t.generalAnn.pin}</button>
                    </form>
                    <form action={deleteGeneralAnnouncementAction}>
                      <input type="hidden" name="id" value={row.id} />
                      <ConfirmSubmit message={format(t.generalAnn.removeConfirm, { title: row.title })} className="btn-ghost btn-sm text-crit-text">
                        {t.generalAnn.remove}
                      </ConfirmSubmit>
                    </form>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
