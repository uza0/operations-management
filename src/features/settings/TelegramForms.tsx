'use client';

import { useActionState } from 'react';

import { discoverTelegramAction, saveTelegramAction, testTelegramAction } from '@/server/actions/telegram';
import { idle, type ActionState } from '@/server/actions/types';
import { SubmitButton } from '@/components/ui/client';

type Chat = { id: string; title: string; topics: { id: string; name: string }[] };

const LABELS: Record<string, string> = {
  backup: 'النسخ الاحتياطية',
  database: 'قاعدة البيانات (تقرير أسبوعي + عمليات حساسة)',
  alerts: 'التنبيهات والأخطاء',
  payroll: 'ملفات الرواتب',
  chats: 'أرشيف الدردشات',
};
const GUESS: Record<string, RegExp> = { backup: /backup/i, database: /data/i, alerts: /alert|error/i, payroll: /payroll|salar/i, chats: /chat/i };

function Status({ state }: { state: ActionState }) {
  if (state.status === 'idle') return null;
  return <p className={`text-[13px] font-semibold ${state.status === 'error' ? 'text-crit-text' : 'text-ok-text'}`}>{state.message}</p>;
}

export function TelegramForms({ chats, chatId, topics }: { chats: Chat[]; chatId: string | null; topics: Record<string, string | null> }) {
  const [found, discover] = useActionState(discoverTelegramAction, idle);
  const [saved, save] = useActionState(saveTelegramAction, idle);
  const [tested, test] = useActionState(testTelegramAction, idle);
  const chat = chats.find((c) => c.id === chatId) ?? chats[0];

  return (
    <div className="space-y-5">
      <form action={discover} className="space-y-2">
        <p className="text-[13px] leading-6 text-ink-300">
          اكتب <code className="nums">/start</code> بكل موضوع من مواضيع الكروب، وبعدين اضغط الزر. تيليكرام يحتفظ برسائل البوت ٢٤ ساعة بس.
        </p>
        <SubmitButton pendingLabel="...">جلب المواضيع</SubmitButton>
        <Status state={found} />
      </form>

      {chat ? (
        <form action={save} className="space-y-3">
          <div>
            <label className="field-label" htmlFor="tg-chat">الكروب</label>
            <select id="tg-chat" name="chatId" className="field" defaultValue={chat.id}>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
          </div>
          {Object.keys(LABELS).map((key) => {
            const guess = chat.topics.find((x) => GUESS[key].test(x.name))?.id ?? '';
            return (
              <div key={key}>
                <label className="field-label" htmlFor={`tg-${key}`}>{LABELS[key]}</label>
                <select id={`tg-${key}`} name={`topic.${key}`} className="field" defaultValue={topics[key] ?? guess}>
                  <option value="">— الموضوع العام —</option>
                  {chat.topics.map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
                </select>
              </div>
            );
          })}
          <SubmitButton pendingLabel="...">حفظ</SubmitButton>
          <Status state={saved} />
        </form>
      ) : null}

      {chatId ? (
        <form action={test} className="space-y-2">
          <SubmitButton pendingLabel="...">إرسال رسالة تجربة</SubmitButton>
          <Status state={tested} />
        </form>
      ) : null}
    </div>
  );
}
