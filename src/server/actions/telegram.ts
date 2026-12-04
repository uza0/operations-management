'use server';

import { revalidatePath } from 'next/cache';

import { assertRole } from '@/server/auth/rbac';
import {
  TOPICS,
  discoverTelegram,
  saveTelegramConfig,
  sendTelegram,
  telegramTokenSet,
  type Topic,
} from '@/server/services/telegram';

import { fail, ok, type ActionState } from './types';

async function developer() {
  const user = await assertRole('ADMIN').catch(() => null);
  return user?.systemDeveloper ? user : null;
}

export async function discoverTelegramAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  if (!(await developer())) return fail('ليس لديك صلاحية لهذا الإجراء');
  if (!telegramTokenSet()) return fail('ما لكيت TELEGRAM_BOT_TOKEN بإعدادات Vercel.');
  try {
    const chats = await discoverTelegram();
    revalidatePath('/admin/settings');
    const topics = chats.reduce((n, c) => n + c.topics.length, 0);
    return chats.length ? ok(`تم العثور على ${chats.length} كروب و${topics} موضوع.`) : fail('البوت ما وصلته رسائل. اكتب /start بكل موضوع وجرّب مرة ثانية.');
  } catch (error) {
    return fail(`تيليكرام رفض الطلب: ${String((error as Error).message ?? error)}`);
  }
}

export async function saveTelegramAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await developer();
  if (!user) return fail('ليس لديك صلاحية لهذا الإجراء');
  const chatId = String(form.get('chatId') ?? '').trim() || null;
  const topics = Object.fromEntries(TOPICS.map((t) => [t, String(form.get(`topic.${t}`) ?? '').trim() || null])) as Record<Topic, string | null>;
  await saveTelegramConfig(chatId, topics, user.id);
  revalidatePath('/admin/settings');
  return ok('تم الحفظ');
}

export async function testTelegramAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  if (!(await developer())) return fail('ليس لديك صلاحية لهذا الإجراء');
  const results = await Promise.all(
    TOPICS.map(async (t) => [t, await sendTelegram(t, `✅ رسالة تجربة من نظام العمليات — موضوع <b>${t}</b>`)] as const),
  );
  const failed = results.filter(([, sent]) => !sent).map(([t]) => t);
  return failed.length ? fail(`ما وصلت لـ: ${failed.join('، ')}`) : ok('تم إرسال رسالة تجربة لكل المواضيع الأربعة.');
}
