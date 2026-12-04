'use client';

import { useActionState } from 'react';

import type { Dictionary } from '@/lib/i18n';
import { idle } from '@/server/actions/types';
import { verifySignInCodeAction } from '@/server/actions/two-factor';
import { FormError } from '@/components/ui/states';
import { SubmitButton } from '@/components/ui/client';

export function VerifyForm({ t }: { t: Dictionary }) {
  const [state, action] = useActionState(verifySignInCodeAction, idle);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label className="field-label" htmlFor="code">{t.twoFactor.code}</label>
        <input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={9}
          required
          dir="ltr"
          className="field nums text-center text-[22px] tracking-[0.35em]"
        />
      </div>
      {state.status === 'error' ? <FormError message={state.message} /> : null}
      <SubmitButton pendingLabel="..." className="btn-primary w-full">{t.twoFactor.verify}</SubmitButton>
    </form>
  );
}
