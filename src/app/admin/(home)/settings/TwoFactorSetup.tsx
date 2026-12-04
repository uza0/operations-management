'use client';

import { useActionState, useState } from 'react';
import { useRouter } from 'next/navigation';

import { format, type Dictionary } from '@/lib/i18n';
import { idle } from '@/server/actions/types';
import {
  confirmTwoFactorAction,
  disableTwoFactorAction,
  startTwoFactorAction,
  type SetupState,
} from '@/server/actions/two-factor';
import { FormError, Notice } from '@/components/ui/states';
import { SubmitButton } from '@/components/ui/client';

const CODE_INPUT = {
  inputMode: 'numeric' as const,
  autoComplete: 'one-time-code',
  maxLength: 9,
  className: 'field nums max-w-40 text-center text-[18px] tracking-[0.3em]',
  dir: 'ltr' as const,
  required: true,
};

function Guide({ t, open = false }: { t: Dictionary; open?: boolean }) {
  return (
    <details open={open} className="rounded-card border border-ink-700 bg-ink-900/60 p-3">
      <summary className="cursor-pointer text-[13.5px] font-semibold text-ink-100">{t.twoFactor.guideTitle}</summary>
      <div className="mt-3 space-y-3">
        {t.twoFactor.guide.map(([title, body]) => (
          <div key={title}>
            <p className="text-[13px] font-bold text-ink-100">{title}</p>
            <p className="mt-0.5 text-[13px] leading-6 text-ink-300">{body}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

export function TwoFactorSetup({ t, enabled, recoveryLeft }: { t: Dictionary; enabled: boolean; recoveryLeft: number }) {
  const router = useRouter();
  const [setup, start] = useActionState<SetupState, FormData>(startTwoFactorAction, idle);
  const [confirmed, confirm] = useActionState<SetupState, FormData>(confirmTwoFactorAction, idle);
  const [off, disable] = useActionState(disableTwoFactorAction, idle);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  /* The codes, once: until he says he has them, nothing else is shown. */
  if (confirmed.status === 'success' && confirmed.codes && !saved) {
    return (
      <div className="space-y-3">
        <Notice tone="ok">{confirmed.message}</Notice>
        <p className="text-[14px] font-bold text-ink-100">{t.twoFactor.codesTitle}</p>
        <p className="text-[13px] leading-6 text-ink-300">{t.twoFactor.codesNote}</p>
        <ul className="nums grid max-w-sm grid-cols-2 gap-2 rounded-card border border-ink-700 bg-ink-900 p-3 text-center text-[15px] font-semibold tracking-wider text-ink-100" dir="ltr">
          {confirmed.codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => {
              navigator.clipboard?.writeText(confirmed.codes!.join('\n')).then(() => setCopied(true)).catch(() => undefined);
            }}
          >
            {copied ? t.twoFactor.copied : t.twoFactor.copy}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => {
              setSaved(true);
              router.refresh();
            }}>
            {t.twoFactor.done}
          </button>
        </div>
      </div>
    );
  }

  if ((enabled || saved) && off.status !== 'success') {
    return (
      <div className="space-y-3">
        <Notice tone="ok">{format(t.twoFactor.onNote, { n: recoveryLeft })}</Notice>
        <Guide t={t} />
        <form action={disable} className="space-y-2">
          <label className="field-label" htmlFor="tf-off">{t.twoFactor.disableLabel}</label>
          <input id="tf-off" name="code" {...CODE_INPUT} />
          {off.status === 'error' ? <FormError message={off.message} /> : null}
          <SubmitButton pendingLabel="..." className="btn-secondary btn-sm">{t.twoFactor.disable}</SubmitButton>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {off.status === 'success' ? <Notice tone="info">{off.message}</Notice> : null}
      <p className="text-[13px] leading-6 text-ink-300">{t.twoFactor.intro}</p>
      <Guide t={t} open={Boolean(setup.qr)} />
      {!setup.qr ? (
        <form action={start}>
          {setup.status === 'error' ? <FormError message={setup.message} /> : null}
          <SubmitButton pendingLabel="...">{t.twoFactor.start}</SubmitButton>
        </form>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-ink-200">{t.twoFactor.step1}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt="QR" width={200} height={200} className="rounded-control bg-white p-2" />
          <a href={setup.link} className="btn-secondary btn-sm inline-flex">{t.twoFactor.openApp}</a>
          <p className="text-[12px] text-ink-400">
            {t.twoFactor.manual}{' '}
            <code dir="ltr" className="nums select-all font-semibold text-ink-100">{setup.secret}</code>
          </p>
          <form action={confirm} className="space-y-2">
            <label className="field-label" htmlFor="tf-code">{t.twoFactor.step2}</label>
            <input id="tf-code" name="code" {...CODE_INPUT} />
            {confirmed.status === 'error' ? <FormError message={confirmed.message} /> : null}
            <SubmitButton pendingLabel="...">{t.twoFactor.confirm}</SubmitButton>
          </form>
        </div>
      )}
    </div>
  );
}
