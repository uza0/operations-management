import type { Metadata } from 'next';

import { getT } from '@/lib/i18n/server';
import { memberViewer } from '@/server/services/chat';
import { ChatApp } from '@/features/chat/ChatApp';

import { InvalidToken, MemberShell } from '../MemberShell';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function MemberChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ room?: string }>;
}) {
  const { token } = await params;
  const { room } = await searchParams;
  const { t } = await getT();
  const v = await memberViewer(token);
  if (!v) return <InvalidToken title={t.member.invalidToken} hint={t.member.invalidTokenHint} />;
  return (
    <MemberShell back={v.eventAccess ? `/member/${token}` : `/setup/${token}`}>
      <div className="space-y-2">
        <h1 className="text-[17px] font-bold text-ink-100">
          {t.chat.title} · <span className="text-ink-300">{v.eventName}</span>
        </h1>
        <ChatApp t={t} eventId={v.eventId} token={token} staff={false} initialRoom={room ?? (v.eventAccess ? undefined : 'CHAIRS')} />
        <p className="text-center text-[11.5px] text-ink-500">{t.chat.archiveNote}</p>
      </div>
    </MemberShell>
  );
}
