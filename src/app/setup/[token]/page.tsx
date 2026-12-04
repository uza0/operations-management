import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { getT } from '@/lib/i18n/server';
import { formatDate, formatTime } from '@/lib/time';
import { ARRIVAL_WINDOW_HOURS, venueMoment } from '@/lib/journey';
import { seatSetupInvitationByToken } from '@/server/services/seat-setup';
import { MemberOfflineReady } from '@/components/pwa/MemberOfflineReady';

import Link from 'next/link';
import { memberViewer } from '@/server/services/chat';
import { MemberShell, InvalidToken } from '../../member/[token]/MemberShell';
import { SeatSetupCard } from '../../member/[token]/SeatSetupCard';
import { PendingAttendanceSync } from '../../member/[token]/OfflineAttendanceNotice';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Chair setup invitation', robots: { index: false, follow: false } };

export default async function SeatSetupInvitationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const invitation = await seatSetupInvitationByToken(token);
  const { t, locale } = await getT();

  if (!invitation || invitation.shifts.length === 0) {
    return <InvalidToken title={t.member.invalidToken} hint={t.member.invalidTokenHint} />;
  }

  // Once the event is published, the ordinary event invitation owns the
  // promoter's view and the chair shift appears there alongside it.
  if (invitation.eventStatus === 'CANCELLED') {
    return <InvalidToken title={t.enums.eventStatus.CANCELLED} hint={t.event.cancelledNotice} />;
  }
  if (invitation.eventStatus !== 'DRAFT') redirect(`/member/${token}`);

  return (
    <MemberShell back="/me">
      <MemberOfflineReady t={t} />
      <PendingAttendanceSync t={t} token={token} />
      {(await memberViewer(token)) ? (
        <Link
          href={`/member/${token}/chat?room=CHAIRS`}
          className="flex items-center justify-between rounded-card border border-ink-700 bg-ink-850 px-4 py-3 text-[14px] font-semibold text-ink-100 transition-colors hover:border-brand-600/50"
        >
          <span>{t.chat.chairs}</span>
          <span aria-hidden className="text-ink-500">‹</span>
        </Link>
      ) : null}
      <section className="rounded-card border border-ink-700 bg-ink-850 p-4">
        <p className="text-[12px] font-bold uppercase tracking-[0.12em] text-brand-300">
          {t.seatSetup.inviteTitle}
        </p>
        <h1
          className="mt-2 text-[20px] font-extrabold leading-7 text-ink-100"
          style={{ unicodeBidi: 'plaintext' }}
        >
          {invitation.eventName}
        </h1>
        <p className="mt-1 text-[13.5px] leading-6 text-ink-300">
          {t.seatSetup.inviteHint}
        </p>
      </section>

      <section className="rounded-card border border-ink-700 bg-ink-850 p-4">
        <p className="text-[12px] font-bold uppercase tracking-[0.12em] text-ink-400">
          {t.seatSetup.memberTitle}
        </p>
        <ul className="mt-2 space-y-2.5">
          {invitation.shifts.map((shift) => (
            <SeatSetupCard
              key={shift.id}
              t={t}
              token={token}
              seatMemberId={shift.id}
              setupStatus="READY"
              stage={shift.stage}
              arrivalWindowStartsAt={
                venueMoment(shift.date, shift.startTime).getTime() -
                ARRIVAL_WINDOW_HOURS * 3_600_000
              }
              when={formatDate(shift.date, locale)}
              hours={
                formatTime(shift.startTime, locale) +
                (shift.endTime ? ` – ${formatTime(shift.endTime, locale)}` : '')
              }
              notes={shift.notes}
              pay={shift.payAmount}
              currency={t.credit.currency}
              arrivedAt={shift.checkInTime ? formatTime(shift.checkInTime, locale) : null}
            />
          ))}
        </ul>
      </section>

    </MemberShell>
  );
}
