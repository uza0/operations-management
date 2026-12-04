'use client';

import { useActionState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

import { createGeneralAnnouncementAction } from '@/server/actions/general-announcements';
import { idle } from '@/server/actions/types';
import { FormError } from '@/components/ui/states';
import { SubmitButton } from '@/components/ui/client';
import { AnnouncementImagePicker } from '@/features/event/pages/parts/AnnouncementImagePicker';
import { PRIORITIES, type Priority } from '@/lib/constants';
import { format, type Dictionary } from '@/lib/i18n';

const DAYS = [1, 3, 7, 14, 30];

export function GeneralAnnouncementForm({ t }: { t: Dictionary }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [state, action] = useActionState(createGeneralAnnouncementAction, idle);

  useEffect(() => {
    if (state.status === 'success') {
      form.current?.reset();
      router.refresh();
    }
  }, [state, router]);

  return (
    <form ref={form} action={action} className="space-y-4">
      <div>
        <label className="field-label" htmlFor="ga-title">{t.generalAnn.titleLabel}</label>
        <input id="ga-title" name="title" className="field" maxLength={120} required />
      </div>
      <div>
        <label className="field-label" htmlFor="ga-message">{t.generalAnn.messageLabel}</label>
        <textarea id="ga-message" name="message" rows={4} className="field" maxLength={2000} required />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="field-label" htmlFor="ga-priority">{t.generalAnn.priority}</label>
          <select id="ga-priority" name="priority" className="field" defaultValue="NORMAL">
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>{t.enums.priority[p as Priority]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="ga-audience">{t.generalAnn.audience}</label>
          <select id="ga-audience" name="audience" className="field" defaultValue="ALL">
            <option value="ALL">{t.generalAnn.audienceAll}</option>
            <option value="ACTIVE">{t.generalAnn.audienceActive}</option>
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="ga-days">{t.generalAnn.days}</label>
          <select id="ga-days" name="days" className="field" defaultValue="7">
            {DAYS.map((n) => (
              <option key={n} value={n}>{format(t.generalAnn.dayN, { n })}</option>
            ))}
            <option value="0">{t.generalAnn.forever}</option>
          </select>
        </div>
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-[14px] text-ink-200">
        <input type="checkbox" name="pinned" className="h-4 w-4" />
        {t.generalAnn.pinned}
      </label>
      <div>
        <p className="field-label">{t.generalAnn.image}</p>
        <AnnouncementImagePicker t={t} keep={false} />
      </div>
      {state.status === 'error' ? <FormError message={state.message} /> : null}
      {state.status === 'success' ? <p className="text-[13px] font-semibold text-ok-text">{state.message}</p> : null}
      <div className="flex justify-end">
        <SubmitButton pendingLabel={t.common.saving}>{t.generalAnn.send}</SubmitButton>
      </div>
    </form>
  );
}
