'use client';

import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

/*
 * The first-run walk-through: the page dims, one real part of it lights up,
 * and a card says what it is for. Shown once per phone (it remembers in the
 * browser), skippable at any step, and replayable from his account page.
 * Steps whose part is not on the screen today — no next evening, say — are
 * left out rather than pointing at nothing.
 */

export type TourStep = { target?: string; title: string; body: string };

const KEY = 'tz-tour-me-v1';
const PAD = 6;

type Box = { top: number; left: number; width: number; height: number };

function seen() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return true;
  }
}
function markSeen() {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* Private mode: he may see it again next time, which is harmless. */
  }
}

export function AppTour({
  steps,
  labels,
  force = false,
}: {
  steps: TourStep[];
  labels: { next: string; prev: string; done: string; skip: string };
  force?: boolean;
}) {
  const [live, setLive] = useState<TourStep[] | null>(null);
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [vh, setVh] = useState(0);

  /* Start after the page has settled, and only the first time on this phone. */
  useEffect(() => {
    if (!force && seen()) return;
    const id = setTimeout(() => {
      const present = steps.filter((s) => !s.target || document.querySelector(`[data-tour="${s.target}"]`));
      if (present.length) setLive(present);
    }, 600);
    return () => clearTimeout(id);
  }, [steps, force]);

  const step = live?.[i];

  const measure = useCallback(() => {
    setVh(window.innerHeight);
    if (!step?.target) return setBox(null);
    const el = document.querySelector(`[data-tour="${step.target}"]`);
    if (!el) return setBox(null);
    const r = el.getBoundingClientRect();
    setBox({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    const el = step.target ? document.querySelector(`[data-tour="${step.target}"]`) : null;
    /* Fixed parts (the bottom bar) need no scrolling; the rest is brought to the middle. */
    if (el && getComputedStyle(el.closest('nav') ?? el).position !== 'fixed') {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    measure();
    const t1 = setTimeout(measure, 350);
    const t2 = setTimeout(measure, 700);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [step, measure]);

  const finish = useCallback(() => {
    markSeen();
    setLive(null);
    document.documentElement.style.overflow = '';
    if (force) window.history.replaceState(null, '', window.location.pathname);
  }, [force]);

  useEffect(() => {
    if (!live) return;
    document.documentElement.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.documentElement.style.overflow = '';
    };
  }, [live, finish]);

  if (!live || !step) return null;
  const last = i === live.length - 1;

  /* The card sits on whichever side of the lit part has more room. */
  const below = box ? box.top + box.height / 2 < vh / 2 : false;
  const cardStyle: React.CSSProperties = box
    ? below
      ? { top: Math.min(box.top + box.height + 14, vh - 230) }
      : { bottom: Math.max(vh - box.top + 14, 16) }
    : { top: '50%', transform: 'translateY(-50%)' };

  return (
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {/* Catches taps: the page under the tour is for looking at, not using. */}
      <div className="absolute inset-0" onClick={(e) => e.stopPropagation()} />

      {box ? (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-[20px] ring-2 ring-brand-400/80 transition-all duration-300 ease-out motion-reduce:transition-none"
          style={{ ...box, boxShadow: '0 0 0 9999px rgba(8,10,14,0.74), 0 0 28px 4px rgba(239,68,68,0.35)' }}
        />
      ) : (
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[rgba(8,10,14,0.74)]" />
      )}

      <div
        key={i}
        className="absolute inset-x-0 mx-auto w-[min(92vw,420px)] animate-[tourIn_.28s_ease-out] rounded-[22px] border border-white/10 bg-[#3a3f4a]/95 p-5 text-white shadow-2xl backdrop-blur-md motion-reduce:animate-none"
        style={cardStyle}
      >
        <div className="flex items-center justify-between">
          <p className="nums text-[12px] font-semibold text-white/60">
            {i + 1} / {live.length}
          </p>
          {!last ? (
            <button type="button" onClick={finish} className="-m-2 p-2 text-[13px] font-semibold text-white/70 hover:text-white">
              {labels.skip}
            </button>
          ) : null}
        </div>
        <h2 id="tour-title" className="mt-1 text-[19px] font-bold leading-7">
          {step.title}
        </h2>
        <p className="mt-1.5 text-[13.5px] leading-6 text-white/80">{step.body}</p>
        <div className="mt-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (last ? finish() : setI(i + 1))}
            className="min-h-10 rounded-full bg-white px-6 text-[14px] font-bold text-[#1d2027] transition-transform active:scale-95"
          >
            {last ? labels.done : labels.next}
          </button>
          {i > 0 ? (
            <button type="button" onClick={() => setI(i - 1)} className="min-h-10 px-2 text-[13.5px] font-semibold text-white/75 hover:text-white">
              {labels.prev}
            </button>
          ) : null}
        </div>
      </div>

    </div>
  );
}
