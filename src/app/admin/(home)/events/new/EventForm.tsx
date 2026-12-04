'use client';

import { useActionState, useState } from 'react';

import { createEventAction, updateEventAction } from '@/server/actions/events';
import { idle } from '@/server/actions/types';
import { FormError } from '@/components/ui/states';
import { SubmitButton } from '@/components/ui/client';
import { DRESS_CODES, EVENT_TYPES, type EventType, type Role } from '@/lib/constants';
import type { Dictionary } from '@/lib/i18n';

export type EventFormValues = {
  id?: string;
  name?: string;
  type?: string;
  venueId?: string;
  date?: string;
  startTime?: string;
  teamArrivalTime?: string;
  teamDepartureTime?: string | null;
  description?: string | null;
  externalId?: string | null;
  partners?: string | null;
  dressCode?: string | null;
  chatEnabled?: boolean;
  /** The account put in charge of this event, if one already is. */
  leaderId?: string | null;
  primaryLeaderId?: string | null;
  leaderIds?: string[];
};

export function EventForm({
  t,
  venues,
  leaders,
  templates,
  values,
  mode,
  onDone,
  requestId,
}: {
  t: Dictionary;
  venues: { id: string; name: string }[];
  leaders?: { id: string; name: string; label: string; role: string }[];
  /** Past events this one can be built from, newest first. */
  templates?: { id: string; name: string; venueName: string | null; date: string }[];
  values?: EventFormValues;
  mode: 'create' | 'edit';
  onDone?: () => void;
  /** Creating from an evening the map editor filed. */
  requestId?: string;
}) {
  const [state, action] = useActionState(
    mode === 'create' ? createEventAction : updateEventAction,
    idle,
  );
  const [templateId, setTemplateId] = useState('');
  const eligibleLeaders = (leaders ?? []).filter(
    (leader) => leader.role === 'TEAM_LEADER' || leader.role === 'ADMIN',
  );
  const [primaryLeaderId, setPrimaryLeaderId] = useState(values?.primaryLeaderId ?? '');
  const [assistantLeaderIds, setAssistantLeaderIds] = useState(values?.leaderIds ?? []);

  if (state.status === 'success' && onDone) onDone();

  return (
    <form action={action} className="space-y-4">
      {values?.id ? <input type="hidden" name="eventId" value={values.id} /> : null}
      {requestId ? <input type="hidden" name="requestId" value={requestId} /> : null}

      {/*
        Most events at a venue are last month's event again. Choosing one here
        is the difference between ten gates re-entered by hand and a plan that
        only needs the people checked.
      */}
      {mode === 'create' && templates && templates.length > 0 ? (
        <div className="panel p-4">
          <label className="field-label" htmlFor="templateEventId">
            {t.event.fromTemplate}
          </label>
          <select
            id="templateEventId"
            name="templateEventId"
            className="field"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            <option value="">{t.event.templateNone}</option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
                {template.venueName ? ` — ${template.venueName}` : ''} · {template.date}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-[12.5px] leading-5 text-ink-500">
            {t.event.fromTemplateHint}
          </p>

          {templateId ? (
            <div className="mt-3 space-y-2 border-t border-ink-800 pt-3">
              <label className="flex items-start gap-2.5 text-[14px] text-ink-200">
                <input
                  type="checkbox"
                  name="copyTeam"
                  defaultChecked
                  className="mt-0.5 h-4.5 w-4.5 accent-brand-500"
                />
                <span>
                  {t.event.copyTeam}
                  <span className="block text-[12px] text-ink-500">
                    {t.event.copyTeamHint}
                  </span>
                </span>
              </label>
              <label className="flex items-center gap-2.5 text-[14px] text-ink-200">
                <input
                  type="checkbox"
                  name="copyTimeline"
                  defaultChecked
                  className="h-4.5 w-4.5 accent-brand-500"
                />
                {t.event.copyTimeline}
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      <div>
        <label className="field-label" htmlFor="name">
          {t.event.name}
        </label>
        <input
          id="name"
          name="name"
          className="field"
          required
          defaultValue={values?.name ?? ''}
          placeholder="الزوراء × الشرطة"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor="type">
            {t.event.type}
          </label>
          <select
            id="type"
            name="type"
            className="field"
            defaultValue={values?.type ?? 'FOOTBALL_MATCH'}
          >
            {EVENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t.enums.eventType[type as EventType]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="field-label" htmlFor="dressCode">
            {t.event.dressCode}
          </label>
          {/*
            * Chosen per event rather than guessed from its type: the same
            * kind of night can be a shirt one week and a suit the next. An
            * older event with nothing chosen opens on what its type implied.
            */}
          <select
            id="dressCode"
            name="dressCode"
            className="field"
            defaultValue={
              values?.dressCode ??
              (values?.type === 'FOOTBALL_MATCH' ? 'CASUAL' : 'TZ_SHIRT')
            }
          >
            {DRESS_CODES.map((code) => (
              <option key={code} value={code}>
                {t.enums.dressCode[code]}
              </option>
            ))}
          </select>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-control border border-ink-700 px-3 py-2.5 md:col-span-2">
          <input type="checkbox" name="chatEnabled" defaultChecked={values?.chatEnabled ?? false} className="mt-1 h-4 w-4 accent-brand-500" />
          <span>
            <span className="block text-[14px] font-semibold text-ink-100">{t.chat.enableLabel}</span>
            <span className="block text-[12.5px] leading-5 text-ink-400">{t.chat.enableHint}</span>
          </span>
        </label>

        <div>
          <label className="field-label" htmlFor="venueId">
            {t.event.venue}
          </label>
          <select
            id="venueId"
            name="venueId"
            className="field"
            required
            defaultValue={values?.venueId ?? ''}
          >
            <option value="" disabled>
              {t.common.selectPlaceholder}
            </option>
            {venues.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label className="field-label" htmlFor="date">
            {t.event.date}
          </label>
          <input
            id="date"
            name="date"
            type="date"
            className="field nums"
            required
            defaultValue={values?.date ?? ''}
          />
        </div>
        <div>
          <label className="field-label" htmlFor="startTime">
            {t.event.startTime}
          </label>
          <input
            id="startTime"
            name="startTime"
            type="time"
            className="field nums"
            required
            defaultValue={values?.startTime ?? '19:30'}
          />
        </div>
        <div>
          <label className="field-label" htmlFor="teamArrivalTime">
            {t.event.teamArrivalTime}
          </label>
          <input
            id="teamArrivalTime"
            name="teamArrivalTime"
            type="time"
            className="field nums"
            required
            defaultValue={values?.teamArrivalTime ?? '17:00'}
          />
        </div>
        <div>
          <label className="field-label" htmlFor="teamDepartureTime">
            {t.event.teamDepartureTime}
          </label>
          <input
            id="teamDepartureTime"
            name="teamDepartureTime"
            type="time"
            className="field nums"
            defaultValue={values?.teamDepartureTime ?? '22:30'}
          />
        </div>
      </div>

      {/*
        Said once, where the two times are set: this is the team's shift, and
        nobody has to repeat it person by person afterwards.
      */}
      <p className="-mt-1 text-[12.5px] leading-5 text-ink-500">{t.event.teamHoursHint}</p>

      {/*
        Shown when editing too, and that is the whole point of it being here.
        An event created in a hurry with this left empty used to be stuck that
        way for good: there was no second place to say who was running it, and
        the promoter's screen answered "team leader: not set yet" all night.
      */}
      {eligibleLeaders.length > 0 ? (
        <div>
          {mode === 'edit' ? <input type="hidden" name="leaderSelectionPresent" value="1" /> : null}
          <fieldset>
            <legend className="field-label">
              {t.event.primaryTeamLeader}{' '}
              <span className="text-ink-500">({t.common.optional})</span>
            </legend>
            <div className="grid gap-2 rounded-xl border border-ink-800 p-3 sm:grid-cols-2">
              <label className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 text-[14px] text-ink-300 hover:bg-ink-900/60">
                <input
                  type="radio"
                  name="primaryLeaderId"
                  value=""
                  checked={primaryLeaderId === ''}
                  onChange={() => setPrimaryLeaderId('')}
                  className="h-4 w-4 accent-brand-500"
                />
                <span>{t.event.noPrimaryLeader}</span>
              </label>
              {eligibleLeaders.map((leader) => (
                <label key={leader.id} className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 text-[14px] text-ink-200 hover:bg-ink-900/60">
                  <input
                    type="radio"
                    name="primaryLeaderId"
                    value={leader.id}
                    checked={primaryLeaderId === leader.id}
                    onChange={() => {
                      setPrimaryLeaderId(leader.id);
                      setAssistantLeaderIds((ids) => ids.filter((id) => id !== leader.id));
                    }}
                    className="h-4 w-4 accent-brand-500"
                  />
                  <span className="min-w-0 truncate">{leader.label}</span>
                  <span className="ms-auto shrink-0 rounded-full bg-brand-900/30 px-2 py-0.5 text-[12px] text-brand-300">
                    {t.event.primaryLeaderBadge}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-1.5 text-[12.5px] leading-5 text-ink-500">{t.event.primaryTeamLeaderHint}</p>
          </fieldset>

          <fieldset className="mt-4">
            <legend className="field-label">
              {t.event.assistantTeamLeaders}{' '}
              <span className="text-ink-500">({t.common.optional})</span>
            </legend>
            <div className="grid gap-2 rounded-xl border border-ink-800 p-3 sm:grid-cols-2">
              {eligibleLeaders.map((leader) => {
                const selected = assistantLeaderIds.includes(leader.id);
                const isPrimary = primaryLeaderId === leader.id;
                return (
                  <label key={leader.id} className={`flex min-h-11 items-center gap-2.5 rounded-lg px-2 text-[14px] ${isPrimary ? 'cursor-not-allowed text-ink-500' : 'text-ink-200 hover:bg-ink-900/60'}`}>
                    <input
                      type="checkbox"
                      name="assistantLeaderIds"
                      value={leader.id}
                      checked={selected}
                      disabled={isPrimary}
                      onChange={(event) => setAssistantLeaderIds((ids) =>
                        event.target.checked
                          ? [...ids, leader.id]
                          : ids.filter((id) => id !== leader.id),
                      )}
                      className="h-4 w-4 accent-brand-500"
                    />
                    <span className="min-w-0 truncate">{leader.label}</span>
                    <span className="ms-auto shrink-0 rounded-full bg-ink-800 px-2 py-0.5 text-[12px] text-ink-400">
                      {t.enums.role[leader.role as Role]}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-[12.5px] leading-5 text-ink-500">{t.event.assistantTeamLeadersHint}</p>
          </fieldset>
        </div>
      ) : null}
      <div>
        <label className="field-label" htmlFor="externalId">
          {t.event.externalId}{' '}
          <span className="text-ink-500">({t.common.optional})</span>
        </label>
        <input
          id="externalId"
          name="externalId"
          className="field"
          maxLength={60}
          placeholder={t.event.externalIdPlaceholder}
          defaultValue={values?.externalId ?? ''}
          style={{ unicodeBidi: 'plaintext' }}
        />
        <p className="mt-1 text-[12px] leading-5 text-ink-500">{t.event.externalIdHint}</p>
      </div>

      {/*
        Who is putting the night on with us.

        Free text, and more than one name allowed, because that is how the
        company writes it on its own forms — and it is read back out beside
        every chair shift in the payment file, where it has to match what
        they expect to see.
      */}
      <div>
        <label className="field-label" htmlFor="partners">
          {t.event.partners} <span className="text-ink-500">({t.common.optional})</span>
        </label>
        <input
          id="partners"
          name="partners"
          className="field"
          maxLength={160}
          placeholder={t.event.partnersPlaceholder}
          defaultValue={values?.partners ?? ''}
          style={{ unicodeBidi: 'plaintext' }}
        />
        <p className="mt-1 text-[12px] leading-5 text-ink-500">{t.event.partnersHint}</p>
      </div>

      <div>
        <label className="field-label" htmlFor="description">
          {t.event.description} <span className="text-ink-500">({t.common.optional})</span>
        </label>
        <textarea
          id="description"
          name="description"
          rows={3}
          className="field"
          defaultValue={values?.description ?? ''}
        />
      </div>

      {state.status === 'error' ? <FormError message={state.message} /> : null}

      <div className="flex justify-end gap-2 pt-1">
        <SubmitButton pendingLabel={t.common.saving}>
          {mode === 'create' ? t.common.create : t.common.saveChanges}
        </SubmitButton>
      </div>
    </form>
  );
}
