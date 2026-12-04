import { getT } from '@/lib/i18n/server';
import {
  access,
  deleteMessage,
  memberViewer,
  readMessages,
  roomActivity,
  roomsFor,
  senderOf,
  sendMessage,
  setMuted,
  staffViewer,
  type Viewer,
} from '@/server/services/chat';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

async function viewerFor(eventId: string, token: string | null): Promise<Viewer | null> {
  if (token) {
    const v = await memberViewer(token);
    return v && v.eventId === eventId ? v : null;
  }
  return staffViewer(eventId);
}

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const url = new URL(request.url);
  const v = await viewerFor(eventId, url.searchParams.get('t'));
  if (!v) return Response.json({ error: 'FORBIDDEN' }, { status: 403, headers: NO_STORE });

  if (url.searchParams.has('summary')) {
    const { t } = await getT();
    const rooms = await roomsFor(v, { channel: t.chat.channel, event: t.chat.event, chairs: t.chat.chairs, dmMine: t.chat.dmMine });
    const activity = await roomActivity(eventId);
    return Response.json({ rooms: rooms.map((r) => ({ ...r, last: activity[r.key] ?? 0 })) }, { headers: NO_STORE });
  }

  const room = url.searchParams.get('room') ?? '';
  const rights = await access(v, room);
  if (!rights.read) return Response.json({ error: 'FORBIDDEN' }, { status: 403, headers: NO_STORE });
  const after = Number(url.searchParams.get('after') ?? 0) || null;
  const messages = await readMessages(v, room, after);
  const why = rights.write
    ? null
    : room === 'CHANNEL' && v.kind === 'member'
      ? 'channel'
      : !v.eventOpen
        ? 'closed'
        : 'muted';
  return Response.json({ messages, canWrite: rights.write, why, now: Date.now() }, { headers: NO_STORE });
}

export async function POST(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  /* A picture arrives as a form; everything else as JSON. */
  if ((request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) return Response.json({ error: 'BAD' }, { status: 400 });
    const v = await viewerFor(eventId, String(form.get('t') ?? '') || null);
    if (!v) return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
    const image = form.get('image');
    const result = await sendMessage(v, String(form.get('room') ?? ''), String(form.get('text') ?? ''), v.eventName, image instanceof File ? image : null);
    return Response.json(result, { status: result.ok ? 200 : result.reason === 'FORBIDDEN' ? 403 : result.reason === 'BAD_IMAGE' ? 400 : 429 });
  }
  const body = (await request.json().catch(() => null)) as
    | { t?: string; room?: string; text?: string; action?: 'delete' | 'mute' | 'unmute'; id?: string; member?: string }
    | null;
  if (!body) return Response.json({ error: 'BAD' }, { status: 400 });
  const v = await viewerFor(eventId, body.t ?? null);
  if (!v) return Response.json({ error: 'FORBIDDEN' }, { status: 403 });

  if (body.action === 'delete' && body.id) {
    return Response.json({ ok: await deleteMessage(v, body.id) });
  }
  if (body.action === 'unmute' && body.member) {
    return Response.json({ ok: await setMuted(v, body.member, false) });
  }
  if ((body.action === 'mute' || body.action === 'unmute') && body.id) {
    const member = await senderOf(eventId, body.id);
    if (!member) return Response.json({ ok: false });
    return Response.json({ ok: await setMuted(v, member, body.action === 'mute') });
  }

  const result = await sendMessage(v, body.room ?? '', body.text ?? '', v.eventName);
  return Response.json(result, { status: result.ok ? 200 : result.reason === 'FORBIDDEN' ? 403 : 429 });
}
