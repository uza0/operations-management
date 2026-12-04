import 'server-only';

import { readSetting, writeSetting } from '@/server/services/settings';

/**
 * The operations group on Telegram: one forum, four topics.
 *
 * The bot token lives in the environment (TELEGRAM_BOT_TOKEN), never in the
 * database or the code. Which chat and which topic each kind of message goes
 * to is chosen on the settings page and stored as settings keys, so moving a
 * topic is a click, not a release.
 *
 * Every send is best effort: Telegram being slow or down must never stop a
 * backup, a payment file or a page from finishing.
 */

export const TOPICS = ['backup', 'database', 'alerts', 'payroll', 'chats'] as const;
export type Topic = (typeof TOPICS)[number];

const CHAT_KEY = 'telegram.chatId';
const DISCOVERED_KEY = 'telegram.discovered';
const topicKey = (topic: Topic) => `telegram.topic.${topic}`;

export function telegramTokenSet() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN);
}

function api(method: string) {
  return `${process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org'}/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`;
}

export function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export type TelegramConfig = { chatId: string | null; topics: Record<Topic, string | null> };

export async function telegramConfig(): Promise<TelegramConfig> {
  const [chatId, ...ids] = await Promise.all([readSetting(CHAT_KEY), ...TOPICS.map((t) => readSetting(topicKey(t)))]);
  return { chatId, topics: Object.fromEntries(TOPICS.map((t, i) => [t, ids[i]])) as Record<Topic, string | null> };
}

export async function saveTelegramConfig(chatId: string | null, topics: Partial<Record<Topic, string | null>>, userId: string) {
  await writeSetting(CHAT_KEY, chatId, userId);
  for (const t of TOPICS) await writeSetting(topicKey(t), topics[t] ?? null, userId);
}

async function target(topic: Topic) {
  if (!telegramTokenSet()) return null;
  const cfg = await telegramConfig();
  if (!cfg.chatId) return null;
  const thread = cfg.topics[topic];
  return { chat_id: cfg.chatId, ...(thread ? { message_thread_id: Number(thread) } : {}) };
}

async function call(method: string, body: BodyInit, json: boolean) {
  const res = await fetch(api(method), {
    method: 'POST',
    body,
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (!data?.ok) throw new Error(`telegram ${method}: ${data?.description ?? res.status}`);
  return data;
}

/** A short HTML message to one topic. Returns false when not configured or it failed. */
export async function sendTelegram(topic: Topic, html: string): Promise<boolean> {
  try {
    const to = await target(topic);
    if (!to) return false;
    await call('sendMessage', JSON.stringify({ ...to, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }), true);
    return true;
  } catch (error) {
    console.error('[telegram]', error);
    return false;
  }
}

/** A file to one topic, with an HTML caption. Telegram takes up to 50 MB from a bot. */
export async function sendTelegramFile(topic: Topic, file: Buffer, name: string, caption: string, type = 'application/octet-stream'): Promise<boolean> {
  try {
    const to = await target(topic);
    if (!to) return false;
    const form = new FormData();
    form.set('chat_id', String(to.chat_id));
    if ('message_thread_id' in to) form.set('message_thread_id', String(to.message_thread_id));
    form.set('caption', caption.slice(0, 1000));
    form.set('parse_mode', 'HTML');
    form.set('document', new Blob([new Uint8Array(file)], { type }), name);
    await call('sendDocument', form, false);
    return true;
  } catch (error) {
    console.error('[telegram]', error);
    return false;
  }
}

/** Run a send after the response when there is a request, or straight away when there is not. */
export async function sendLater(work: () => Promise<unknown>) {
  try {
    const { after } = await import('next/server');
    after(() => work().catch(() => undefined));
  } catch {
    await work().catch(() => undefined);
  }
}

export type DiscoveredChat = { id: string; title: string; topics: { id: string; name: string }[] };

/**
 * The groups and topics the bot has heard from lately.
 *
 * Telegram keeps a bot's unread updates for a day; someone writes /start in
 * each topic, and this reads who said it where. What it finds is merged into
 * what was found before, so a topic seen yesterday is not lost today.
 */
export async function discoverTelegram(): Promise<DiscoveredChat[]> {
  const res = await fetch(api('getUpdates') + '?limit=100&allowed_updates=%5B%22message%22%5D', { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json()) as {
    ok: boolean;
    description?: string;
    result?: {
      message?: {
        chat: { id: number; title?: string; type: string };
        message_thread_id?: number;
        is_topic_message?: boolean;
        forum_topic_created?: { name: string };
        reply_to_message?: { forum_topic_created?: { name: string } };
      };
    }[];
  };
  if (!data.ok) throw new Error(data.description ?? 'getUpdates failed');

  const known = new Map<string, DiscoveredChat>();
  try {
    for (const c of JSON.parse((await readSetting(DISCOVERED_KEY)) ?? '[]') as DiscoveredChat[]) known.set(c.id, c);
  } catch {
    /* A broken saved list is simply started again. */
  }
  for (const u of data.result ?? []) {
    const m = u.message;
    if (!m || (m.chat.type !== 'supergroup' && m.chat.type !== 'group')) continue;
    const id = String(m.chat.id);
    const chat = known.get(id) ?? { id, title: m.chat.title ?? id, topics: [] };
    chat.title = m.chat.title ?? chat.title;
    if (m.is_topic_message && m.message_thread_id) {
      const name = m.forum_topic_created?.name ?? m.reply_to_message?.forum_topic_created?.name ?? `#${m.message_thread_id}`;
      const tid = String(m.message_thread_id);
      const existing = chat.topics.find((x) => x.id === tid);
      if (existing) {
        if (existing.name.startsWith('#') && !name.startsWith('#')) existing.name = name;
      } else chat.topics.push({ id: tid, name });
    }
    known.set(id, chat);
  }
  const list = [...known.values()];
  await writeSetting(DISCOVERED_KEY, JSON.stringify(list), null);
  return list;
}

export async function discoveredTelegram(): Promise<DiscoveredChat[]> {
  try {
    return JSON.parse((await readSetting(DISCOVERED_KEY)) ?? '[]') as DiscoveredChat[];
  } catch {
    return [];
  }
}

/* ---------- What the system says, and where ---------- */

const recentAlerts = new Map<string, number>();

/**
 * Something broke. The same message is sent at most once every ten minutes
 * per server instance, so a page failing for everyone is one alert, not five
 * hundred.
 */
export async function alertTelegram(title: string, detail?: string) {
  const key = `${title}|${detail ?? ''}`.slice(0, 300);
  const now = Date.now();
  if ((recentAlerts.get(key) ?? 0) > now - 10 * 60_000) return;
  recentAlerts.set(key, now);
  const when = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Baghdad' }).format(new Date());
  await sendTelegram('alerts', `⚠️ <b>${escapeHtml(title)}</b>\n${detail ? `<pre>${escapeHtml(detail.slice(0, 1500))}</pre>\n` : ''}🕒 ${when}`);
}
