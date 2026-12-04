import { chatsToArchive, deleteEventChat, transcript } from '@/server/services/chat';
import { escapeHtml, sendTelegramFile } from '@/server/services/telegram';

/**
 * Daily: an event's chat, a week after the evening, goes to the Telegram
 * archive as one text file and leaves the database. Only after Telegram
 * confirms the file: a failed send leaves the messages for tomorrow's try.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
  }
  const done: string[] = [];
  for (const ev of await chatsToArchive()) {
    const chat = await transcript(ev.id);
    if (!chat) continue;
    const sent = await sendTelegramFile(
      'chats',
      Buffer.from(`${ev.name} — ${ev.date}\n${chat.text}\n`, 'utf8'),
      `chat-${ev.date}-${ev.name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}.txt`,
      `💬 <b>أرشيف دردشة: ${escapeHtml(ev.name)}</b>\n${ev.date} · ${chat.count} رسالة`,
      'text/plain; charset=utf-8',
    );
    if (sent) {
      await deleteEventChat(ev.id);
      done.push(ev.id);
    }
  }
  return Response.json({ archived: done.length }, { headers: { 'Cache-Control': 'no-store' } });
}
