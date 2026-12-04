import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getT } from '@/lib/i18n/server';
import { BrandMark } from '@/components/ui/BrandMark';
import { readPendingSignIn } from '@/server/auth/session';

import { VerifyForm } from './VerifyForm';

export const dynamic = 'force-dynamic';

export default async function VerifyPage() {
  if (!(await readPendingSignIn())) redirect('/login');
  const { t } = await getT();
  return (
    <div className="relative flex min-h-screen items-center justify-center px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-brand-600" />
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex items-center gap-3">
          <BrandMark size={44} className="text-brand-600" />
          <p className="text-[17px] font-bold text-ink-100">{t.app.name}</p>
        </div>
        <div className="panel p-6">
          <h1 className="text-[19px] font-bold text-ink-100">{t.twoFactor.verifyTitle}</h1>
          <p className="mb-5 mt-1 text-[13px] text-ink-400">{t.twoFactor.verifySubtitle}</p>
          <VerifyForm t={t} />
          <p className="mt-4 text-[12.5px] leading-5 text-ink-500">{t.twoFactor.verifyRecovery}</p>
          <Link href="/login" className="mt-3 inline-block text-[13px] text-ink-400 underline">{t.twoFactor.back}</Link>
        </div>
      </div>
    </div>
  );
}
