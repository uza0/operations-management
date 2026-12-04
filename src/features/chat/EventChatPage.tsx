import { inArray, eq } from 'drizzle-orm';

import { db } from '@/db';
import { eventMembers, teamMembers } from '@/db/schema';
import { getT } from '@/lib/i18n/server';
import { requireEventScope } from '@/server/auth/rbac';
import { PageHeader } from '@/components/ui/panel';
import { mutedMembers } from '@/server/services/chat';

import { ChatApp } from './ChatApp';
import { UnmuteButton } from './UnmuteButton';

export async function EventChatPage({ eventId }: { eventId: string }) {
  const scope = await requireEventScope(eventId);
  const { t } = await getT();
  const muted = await mutedMembers(eventId);
  const names = muted.length
    ? await db
        .select({ id: eventMembers.id, name: teamMembers.fullName })
        .from(eventMembers)
        .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
        .where(inArray(eventMembers.id, muted))
    : [];
  return (
    <>
      <PageHeader title={t.chat.title} subtitle={t.chat.archiveNote} />
      {names.length && scope.canManage ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-ink-300">
          <span>{t.chat.mute}:</span>
          {names.map((n) => (
            <UnmuteButton key={n.id} eventId={eventId} memberId={n.id} label={`${n.name} · ${t.chat.unmute}`} />
          ))}
        </div>
      ) : null}
      <ChatApp t={t} eventId={eventId} staff />
    </>
  );
}
