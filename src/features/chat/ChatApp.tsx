'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Dictionary } from '@/lib/i18n';

type Room = { key: string; kind: 'CHANNEL' | 'EVENT' | 'POST' | 'DM'; label: string; canWrite: boolean; last: number };
type Line = { id: string; name: string; role: string; mine: boolean; body: string | null; at: number };

const POLL_MS = 4000;
const SUMMARY_MS = 20000;

function seenKey(eventId: string, room: string) {
  return `chat-seen:${eventId}:${room}`;
}
function getSeen(eventId: string, room: string) {
  try {
    return Number(localStorage.getItem(seenKey(eventId, room)) ?? 0);
  } catch {
    return 0;
  }
}
function setSeen(eventId: string, room: string, at: number) {
  try {
    localStorage.setItem(seenKey(eventId, room), String(at));
  } catch {
    /* Private mode: the dots just stay. */
  }
}

export function ChatApp({
  t,
  eventId,
  token,
  staff,
  initialRoom,
}: {
  t: Dictionary;
  eventId: string;
  token?: string;
  staff: boolean;
  initialRoom?: string;
}) {
  const api = `/api/chat/${eventId}`;
  const auth = token ? `t=${token}&` : '';
  const [rooms, setRooms] = useState<Room[]>([]);
  const [room, setRoom] = useState<string>(initialRoom ?? 'EVENT');
  const [lines, setLines] = useState<Line[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);
  const lastAt = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const roomRef = useRef(room);
  roomRef.current = room;

  const loadSummary = useCallback(async () => {
    const res = await fetch(`${api}?${auth}summary=1`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { rooms: Room[] };
    setRooms(data.rooms);
  }, [api, auth]);

  const load = useCallback(
    async (fresh: boolean) => {
      const target = roomRef.current;
      const after = fresh ? 0 : lastAt.current;
      const res = await fetch(`${api}?${auth}room=${encodeURIComponent(target)}${after ? `&after=${after}` : ''}`, { cache: 'no-store' }).catch(() => null);
      if (!res?.ok || target !== roomRef.current) return;
      const data = (await res.json()) as { messages: Line[]; canWrite: boolean; why: string | null; now: number };
      setCanWrite(data.canWrite);
      setWhy(data.why);
      if (data.messages.length) lastAt.current = Math.max(lastAt.current, ...data.messages.map((m) => m.at));
      if (fresh) {
        lastAt.current = data.messages.length ? Math.max(...data.messages.map((m) => m.at)) : data.now - 1;
        setLines(data.messages);
      } else if (data.messages.length) {
        setLines((prev) => {
          const map = new Map(prev.map((l) => [l.id, l]));
          for (const m of data.messages) map.set(m.id, m);
          return [...map.values()].sort((a, b) => order(a) - order(b));
        });
      }
      setSeen(eventId, target, Date.now());
      setTick((n) => n + 1);
    },
    [api, auth, eventId],
  );

  /* Messages keep the order they were first seen in; a deletion updates in place. */
  const firstSeen = useRef(new Map<string, number>());
  function order(l: Line) {
    if (!firstSeen.current.has(l.id)) firstSeen.current.set(l.id, l.at);
    return firstSeen.current.get(l.id)!;
  }

  useEffect(() => {
    void loadSummary();
    const id = setInterval(() => document.visibilityState === 'visible' && void loadSummary(), SUMMARY_MS);
    return () => clearInterval(id);
  }, [loadSummary]);

  useEffect(() => {
    firstSeen.current = new Map();
    setLines([]);
    lastAt.current = 0;
    void load(true);
    const id = setInterval(() => document.visibilityState === 'visible' && void load(false), POLL_MS);
    const wake = () => document.visibilityState === 'visible' && void load(false);
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [room, load]);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lines.length, room]);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: token, room, text: body }),
    }).catch(() => null);
    setSending(false);
    if (!res?.ok) {
      setError(res?.status === 429 ? t.chat.tooFast : t.chat.failed);
      return;
    }
    setText('');
    await load(false);
  }

  async function moderate(action: 'delete' | 'mute' | 'unmute', id: string) {
    await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, id }) }).catch(() => null);
    await load(false);
  }

  const unread = useCallback((r: Room) => r.key !== room && r.last > getSeen(eventId, r.key), [room, eventId, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const top = rooms.filter((r) => r.kind !== 'DM');
  const dms = useMemo(
    () =>
      rooms
        .filter((r) => r.kind === 'DM')
        .filter((r) => !query || r.label.includes(query))
        .sort((a, b) => b.last - a.last),
    [rooms, query],
  );
  const singleDm = !staff && dms.length === 1 && !query;
  const current = rooms.find((r) => r.key === room);
  const clock = (ms: number) =>
    new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }).format(new Date(ms));

  const tab = (r: Room) => (
    <button
      key={r.key}
      type="button"
      onClick={() => setRoom(r.key)}
      className={`relative shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
        r.key === room ? 'border-brand-500 bg-brand-500/15 text-ink-100' : 'border-ink-700 text-ink-400 hover:text-ink-100'
      }`}
    >
      {r.label}
      {unread(r) ? <span className="absolute -top-0.5 end-0 h-2.5 w-2.5 rounded-full bg-brand-500" aria-label="new" /> : null}
    </button>
  );

  return (
    <div className={`flex ${staff ? 'h-[calc(100dvh-260px)]' : 'h-[calc(100dvh-170px)]'} min-h-[420px] flex-col gap-3 md:flex-row`}>
      <aside className="flex shrink-0 flex-col gap-2 md:w-60">
        <div className="flex gap-2 overflow-x-auto pb-1 md:flex-col md:overflow-visible">
          {top.map(tab)}
          {singleDm ? tab(dms[0]) : null}
        </div>
        {!singleDm && rooms.some((r) => r.kind === 'DM') ? (
          <div className="flex min-h-0 flex-col gap-1.5 rounded-card border border-ink-700 p-2 md:flex-1">
            <p className="px-1 text-[12px] font-semibold text-ink-400">{t.chat.privateHeading}</p>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.chat.search} className="field py-1.5 text-[13px]" />
            <div className="flex max-h-28 flex-col gap-1 overflow-y-auto md:max-h-none">
              {dms.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setRoom(r.key)}
                  className={`flex items-center justify-between rounded-control px-2 py-1.5 text-start text-[13px] ${
                    r.key === room ? 'bg-brand-500/15 text-ink-100' : 'text-ink-300 hover:bg-ink-800'
                  }`}
                >
                  <span className="truncate">{r.label}</span>
                  {unread(r) ? <span className="h-2 w-2 shrink-0 rounded-full bg-brand-500" /> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </aside>

      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-ink-700 bg-ink-900">
        <header className="border-b border-ink-700 px-4 py-2.5 text-[14px] font-bold text-ink-100">{current?.label ?? ''}</header>
        <div ref={list} className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
          {lines.length === 0 ? <p className="py-10 text-center text-[13px] text-ink-500">{t.chat.empty}</p> : null}
          {lines.map((l) => (
            <div key={l.id} className={`flex ${l.mine ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`group max-w-[82%] rounded-2xl px-3 py-2 ${
                  l.mine ? 'bg-brand-600 text-white' : l.role === 'STAFF' ? 'border border-brand-600/40 bg-ink-850' : 'bg-ink-800'
                }`}
              >
                {!l.mine ? (
                  <p className="mb-0.5 flex items-center gap-1.5 text-[11.5px] font-bold text-brand-300">
                    {l.name}
                    {l.role === 'STAFF' ? <span className="rounded-full bg-brand-600/25 px-1.5 text-[10px]">{t.chat.staff}</span> : null}
                    {l.role === 'LEADER' ? <span className="rounded-full bg-ink-700 px-1.5 text-[10px] text-ink-200">{t.chat.leader}</span> : null}
                  </p>
                ) : null}
                <p className={`whitespace-pre-wrap break-words text-[14px] leading-6 ${l.body === null ? 'italic opacity-60' : ''}`}>
                  {l.body ?? t.chat.deleted}
                </p>
                <div className={`mt-0.5 flex items-center gap-2 text-[10.5px] ${l.mine ? 'text-white/70' : 'text-ink-500'}`}>
                  <span className="nums">{clock(l.at)}</span>
                  {staff && l.body !== null ? (
                    <>
                      <button type="button" onClick={() => void moderate('delete', l.id)} className="underline opacity-70 hover:opacity-100">
                        {t.chat.remove}
                      </button>
                      {l.role !== 'STAFF' ? (
                        <button type="button" onClick={() => void moderate('mute', l.id)} className="underline opacity-70 hover:opacity-100">
                          {t.chat.mute}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
        <footer className="border-t border-ink-700 p-2.5">
          {canWrite ? (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={1}
                maxLength={1000}
                placeholder={t.chat.placeholder}
                className="field max-h-32 min-h-11 flex-1 resize-none py-2.5"
              />
              <button type="submit" disabled={sending || !text.trim()} className="btn-primary min-h-11 px-4">
                {t.chat.send}
              </button>
            </form>
          ) : (
            <p className="px-1 py-1.5 text-center text-[13px] text-ink-400">
              {why === 'channel' ? t.chat.readOnlyChannel : why === 'closed' ? t.chat.closed : why === 'muted' ? t.chat.muted : ''}
            </p>
          )}
          {error ? <p className="mt-1.5 text-[12.5px] text-crit-text">{error}</p> : null}
        </footer>
      </section>
    </div>
  );
}
