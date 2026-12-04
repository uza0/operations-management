import 'server-only';

import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import { db } from '@/db';
import { assignments, chatMessages, eventMembers, events, gates, seatSetupDetails, seatSetupMembers, teamMembers, uploads, users, workingPoints } from '@/db/schema';
import { newId } from '@/lib/ids';
import { currentUser, resolveEventScope } from '@/server/auth/rbac';
import { pushToMembers } from '@/server/services/push';
import { saveChatImage } from '@/server/services/announcement-image';

/*
 * Who is looking, and from which door. A promoter comes in with the token of
 * his own event link; a supervisor with his staff session. Nothing about the
 * room list or what may be written is taken from the browser.
 */

export type Post = { gateId: string | null; workingPointId: string | null; name: string | null };

export type Viewer =
  | {
      kind: 'member';
      eventId: string;
      eventName: string;
      eventOpen: boolean;
      eventMemberId: string;
      teamMemberId: string;
      name: string;
      post: Post | null;
      isLeader: boolean;
      muted: boolean;
      token: string;
      /** In the event's own rooms (invited to the evening, not only to the chairs). */
      eventAccess: boolean;
      /** On the chair-setup crew: the CHAIRS room is his too. */
      chairCrew: boolean;
      /** His staff account, when he has one: messages from either door are his. */
      linkedUserId: string | null;
      staffName: string | null;
    }
  | {
      kind: 'staff';
      eventId: string;
      eventName: string;
      eventOpen: boolean;
      userId: string;
      name: string;
      canManage: boolean;
      gateId: string | null;
      /** His own place in this event as a promoter, when the accounts are linked. */
      linkedEventMemberId: string | null;
    };

const CLOSED = ['COMPLETED', 'ARCHIVED', 'CANCELLED'];

export async function memberViewer(token: string): Promise<Extract<Viewer, { kind: 'member' }> | null> {
  if (!/^[a-f0-9]{32}$/i.test(token)) return null;
  const row = await db
    .select({
      id: eventMembers.id,
      teamMemberId: eventMembers.teamMemberId,
      status: eventMembers.status,
      declinedAt: eventMembers.declinedAt,
      notifiedAt: eventMembers.notifiedAt,
      confirmedAt: eventMembers.confirmedAt,
      tokenExpiresAt: eventMembers.tokenExpiresAt,
      chatMutedAt: eventMembers.chatMutedAt,
      chairSetupOnly: eventMembers.chairSetupOnly,
      eventId: events.id,
      eventName: events.name,
      eventStatus: events.status,
      chatEnabled: events.chatEnabled,
      boardPublishedAt: events.boardPublishedAt,
      name: teamMembers.fullName,
    })
    .from(eventMembers)
    .innerJoin(events, eq(eventMembers.eventId, events.id))
    .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
    .where(eq(eventMembers.token, token))
    .get();
  if (!row) return null;
  if (!row.chatEnabled || row.status === 'CANCELLED') return null;
  if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() < Date.now()) return null;
  /* Same rule as the board notice: he is in the chat once he has been told about the evening. */
  const eventAccess = !row.chairSetupOnly && !row.declinedAt && Boolean(row.notifiedAt || row.confirmedAt);
  /* The chair crew is invited on its own, so it counts on its own. */
  const chairCrew = Boolean(
    await db
      .select({ id: seatSetupMembers.id })
      .from(seatSetupMembers)
      .where(
        and(
          eq(seatSetupMembers.eventMemberId, row.id),
          isNull(seatSetupMembers.declinedAt),
          or(isNotNull(seatSetupMembers.notifiedAt), isNotNull(seatSetupMembers.confirmedAt)),
        ),
      )
      .get(),
  );
  if (!eventAccess && !chairCrew) return null;

  const a = row.boardPublishedAt
    ? await db
        .select({
          gateId: assignments.gateId,
          workingPointId: assignments.workingPointId,
          isGateLeader: assignments.isGateLeader,
          gateName: gates.name,
          pointName: workingPoints.name,
        })
        .from(assignments)
        .leftJoin(gates, eq(assignments.gateId, gates.id))
        .leftJoin(workingPoints, eq(assignments.workingPointId, workingPoints.id))
        .where(and(eq(assignments.eventMemberId, row.id), ne(assignments.status, 'CANCELLED')))
        .get()
    : undefined;
  const staffUser = await db.query.users.findFirst({ where: and(eq(users.teamMemberId, row.teamMemberId), eq(users.active, true)), columns: { id: true } });
  const post = a && (a.gateId || a.workingPointId) ? { gateId: a.gateId, workingPointId: a.workingPointId, name: a.gateName ?? a.pointName } : null;

  return {
    kind: 'member',
    eventId: row.eventId,
    eventName: row.eventName,
    eventOpen: !CLOSED.includes(row.eventStatus),
    eventMemberId: row.id,
    teamMemberId: row.teamMemberId,
    name: row.name,
    post,
    isLeader: Boolean(post && a?.isGateLeader),
    muted: row.chatMutedAt !== null,
    token,
    eventAccess,
    chairCrew,
    linkedUserId: staffUser?.id ?? null,
    staffName: staffUser ? row.name : null,
  };
}

export async function chatEnabled(eventId: string) {
  const ev = await db.query.events.findFirst({ where: eq(events.id, eventId), columns: { chatEnabled: true } });
  return Boolean(ev?.chatEnabled);
}

export async function staffViewer(eventId: string): Promise<Extract<Viewer, { kind: 'staff' }> | null> {
  const user = await currentUser();
  if (!user) return null;
  const scope = await resolveEventScope(eventId, user);
  if (!scope) return null;
  const ev = await db.query.events.findFirst({ where: eq(events.id, eventId), columns: { name: true, status: true, chatEnabled: true } });
  if (!ev || !ev.chatEnabled) return null;
  const self = await db.query.users.findFirst({ where: eq(users.id, user.id), columns: { teamMemberId: true } });
  const linked = self?.teamMemberId
    ? await db
        .select({ id: eventMembers.id, name: teamMembers.fullName })
        .from(eventMembers)
        .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
        .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.teamMemberId, self.teamMemberId)))
        .get()
    : undefined;
  const linkedName = self?.teamMemberId
    ? (await db.query.teamMembers.findFirst({ where: eq(teamMembers.id, self.teamMemberId), columns: { fullName: true } }))?.fullName
    : undefined;
  return {
    kind: 'staff',
    eventId,
    eventName: ev.name,
    eventOpen: !CLOSED.includes(ev.status),
    userId: user.id,
    /* One name in the chat whichever door he came in by: his promoter name when linked. */
    name: linkedName ?? user.name,
    linkedEventMemberId: linked?.id ?? null,
    canManage: scope.canManage,
    gateId: scope.gateId,
  };
}

/* ---------- Rooms ---------- */

export type Room = { key: string; kind: 'CHANNEL' | 'EVENT' | 'CHAIRS' | 'POST' | 'DM'; label: string; canWrite: boolean };

const postKey = (p: { gateId: string | null; workingPointId: string | null }) =>
  p.gateId ? `GATE:${p.gateId}` : `WP:${p.workingPointId}`;

/** The members working one post, with their names. */
async function postMembers(eventId: string, room: string) {
  const [kind, id] = room.split(':');
  return db
    .select({ id: eventMembers.id, teamMemberId: eventMembers.teamMemberId, token: eventMembers.token, name: teamMembers.fullName, isLeader: assignments.isGateLeader })
    .from(assignments)
    .innerJoin(eventMembers, eq(assignments.eventMemberId, eventMembers.id))
    .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
    .where(
      and(
        eq(eventMembers.eventId, eventId),
        ne(assignments.status, 'CANCELLED'),
        ne(eventMembers.status, 'CANCELLED'),
        kind === 'GATE' ? eq(assignments.gateId, id) : eq(assignments.workingPointId, id),
      ),
    );
}

/** Where a member works, as a room key, or null. */
async function postOf(eventMemberId: string) {
  const a = await db
    .select({ gateId: assignments.gateId, workingPointId: assignments.workingPointId })
    .from(assignments)
    .where(and(eq(assignments.eventMemberId, eventMemberId), ne(assignments.status, 'CANCELLED')))
    .get();
  return a && (a.gateId || a.workingPointId) ? postKey(a) : null;
}

export async function roomsFor(v: Viewer, labels: { channel: string; event: string; chairs: string; dmMine: string }): Promise<Room[]> {
  const open = v.eventOpen;
  if (v.kind === 'member') {
    const rooms: Room[] = v.eventAccess
      ? [
          { key: 'CHANNEL', kind: 'CHANNEL', label: labels.channel, canWrite: false },
          { key: 'EVENT', kind: 'EVENT', label: labels.event, canWrite: open && !v.muted },
        ]
      : [];
    if (v.chairCrew) rooms.push({ key: 'CHAIRS', kind: 'CHAIRS', label: labels.chairs, canWrite: open && !v.muted });
    if (v.eventAccess && v.post) {
      const key = postKey(v.post);
      rooms.push({ key, kind: 'POST', label: v.post.name ?? key, canWrite: open && !v.muted });
      if (v.isLeader) {
        const team = await postMembers(v.eventId, key);
        for (const m of team) if (m.id !== v.eventMemberId) rooms.push({ key: `DM:${m.id}`, kind: 'DM', label: m.name, canWrite: open });
      }
    }
    rooms.push({ key: `DM:${v.eventMemberId}`, kind: 'DM', label: labels.dmMine, canWrite: open });
    return rooms;
  }

  const rooms: Room[] = [
    { key: 'CHANNEL', kind: 'CHANNEL', label: labels.channel, canWrite: open },
    { key: 'EVENT', kind: 'EVENT', label: labels.event, canWrite: open },
  ];
  if (await hasChairs(v.eventId)) rooms.push({ key: 'CHAIRS', kind: 'CHAIRS', label: labels.chairs, canWrite: open });
  const [gateRows, pointRows] = await Promise.all([
    db.select({ id: gates.id, name: gates.name }).from(gates).where(eq(gates.eventId, v.eventId)),
    v.gateId ? Promise.resolve([]) : db.select({ id: workingPoints.id, name: workingPoints.name }).from(workingPoints).where(eq(workingPoints.eventId, v.eventId)),
  ]);
  for (const g of gateRows) if (!v.gateId || g.id === v.gateId) rooms.push({ key: `GATE:${g.id}`, kind: 'POST', label: g.name, canWrite: open });
  for (const p of pointRows) rooms.push({ key: `WP:${p.id}`, kind: 'POST', label: p.name, canWrite: open });

  /* Private threads: every member he may supervise, those who wrote first at the top (see the summary). */
  const people = await db
    .select({ id: eventMembers.id, name: teamMembers.fullName })
    .from(eventMembers)
    .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
    .leftJoin(assignments, and(eq(assignments.eventMemberId, eventMembers.id), ne(assignments.status, 'CANCELLED')))
    .where(
      and(
        eq(eventMembers.eventId, v.eventId),
        ne(eventMembers.status, 'CANCELLED'),
        isNull(eventMembers.declinedAt),
        v.gateId ? eq(assignments.gateId, v.gateId) : undefined,
      ),
    )
    .orderBy(asc(teamMembers.fullName));
  for (const p of people) rooms.push({ key: `DM:${p.id}`, kind: 'DM', label: p.name, canWrite: open });
  return rooms;
}

async function hasChairs(eventId: string) {
  return Boolean(await db.select({ id: seatSetupDetails.id }).from(seatSetupDetails).where(eq(seatSetupDetails.eventId, eventId)).get());
}

/** May this viewer read (and write) this room? Decided on the server for every request. */
export async function access(v: Viewer, room: string): Promise<{ read: boolean; write: boolean }> {
  const open = v.eventOpen;
  const no = { read: false, write: false };
  if (room === 'CHAIRS') {
    if (v.kind === 'staff') return (await hasChairs(v.eventId)) ? { read: true, write: open } : no;
    return v.chairCrew ? { read: true, write: open && !v.muted } : no;
  }
  /* Chair crew only: the evening's rooms are not his, bar his own thread with a supervisor. */
  if (v.kind === 'member' && !v.eventAccess && !(room === `DM:${v.eventMemberId}`)) return no;
  if (room === 'CHANNEL') return { read: true, write: v.kind === 'staff' && open };
  if (room === 'EVENT') return { read: true, write: open && !(v.kind === 'member' && v.muted) };

  if (room.startsWith('GATE:') || room.startsWith('WP:')) {
    if (v.kind === 'staff') {
      if (v.gateId && room !== `GATE:${v.gateId}`) return no;
      return { read: true, write: open };
    }
    if (!v.post || postKey(v.post) !== room) return no;
    return { read: true, write: open && !v.muted };
  }

  if (room.startsWith('DM:')) {
    const target = room.slice(3);
    const owner = await db.query.eventMembers.findFirst({ where: and(eq(eventMembers.id, target), eq(eventMembers.eventId, v.eventId)), columns: { id: true } });
    if (!owner) return no;
    if (v.kind === 'staff') {
      if (v.gateId && (await postOf(target)) !== `GATE:${v.gateId}`) return no;
      return { read: true, write: open };
    }
    if (target === v.eventMemberId) return { read: true, write: open };
    if (v.isLeader && v.post && (await postOf(target)) === postKey(v.post)) return { read: true, write: open };
    return no;
  }
  return no;
}

/* ---------- Messages ---------- */

function isMine(v: Viewer, memberId: string | null, userId: string | null) {
  if (v.kind === 'member') return memberId === v.eventMemberId || (v.linkedUserId !== null && userId === v.linkedUserId);
  return userId === v.userId || (v.linkedEventMemberId !== null && memberId === v.linkedEventMemberId);
}

/** Both of his ids, so a message from either account is one sender. */
function senderIds(v: Viewer) {
  return v.kind === 'member'
    ? { member: v.eventMemberId, user: v.linkedUserId }
    : { member: v.linkedEventMemberId, user: v.userId };
}

export type ChatLine = { id: string; name: string; role: string; mine: boolean; body: string | null; image: string | null; at: number };

export async function readMessages(v: Viewer, room: string, after: number | null): Promise<ChatLine[]> {
  const base = and(eq(chatMessages.eventId, v.eventId), eq(chatMessages.room, room));
  const rows = after
    ? await db
        .select()
        .from(chatMessages)
        .where(and(base, or(gt(chatMessages.createdAt, new Date(after)), gt(chatMessages.deletedAt, new Date(after)))))
        .orderBy(asc(chatMessages.createdAt))
        .limit(200)
    : (await db.select().from(chatMessages).where(base).orderBy(desc(chatMessages.createdAt)).limit(150)).reverse();
  return rows.map((r) => ({
    id: r.id,
    name: r.senderName,
    role: r.senderRole,
    mine: isMine(v, r.senderEventMemberId, r.senderUserId),
    body: r.deletedAt ? null : r.body,
    image: r.deletedAt ? null : r.imageUrl,
    at: Math.max(r.createdAt.getTime(), r.deletedAt?.getTime() ?? 0),
  }));
}

/** The time of the latest message in each room, for the unread dots. */
export async function roomActivity(eventId: string): Promise<Record<string, number>> {
  const rows = await db
    .select({ room: chatMessages.room, last: sql<number>`max(${chatMessages.createdAt})` })
    .from(chatMessages)
    .where(and(eq(chatMessages.eventId, eventId), isNull(chatMessages.deletedAt)))
    .groupBy(chatMessages.room);
  return Object.fromEntries(rows.map((r) => [r.room, Number(r.last)]));
}

export type SendResult = { ok: true } | { ok: false; reason: 'FORBIDDEN' | 'EMPTY' | 'TOO_FAST' | 'TOO_MANY_IMAGES' | 'BAD_IMAGE' };

const IMAGES_PER_HOUR = 10;

export async function sendMessage(v: Viewer, room: string, text: string, pushTitle: string, image?: File | null): Promise<SendResult> {
  const body = text.trim().slice(0, 1000);
  const picture = image && image.size > 0 ? image : null;
  if (!body && !picture) return { ok: false, reason: 'EMPTY' };
  if (!(await access(v, room)).write) return { ok: false, reason: 'FORBIDDEN' };

  const ids = senderIds(v);
  /* One message a second and a half is plenty for a person; a script gets nowhere. */
  const last = await db
    .select({ at: chatMessages.createdAt })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.eventId, v.eventId),
        or(
          ids.member ? eq(chatMessages.senderEventMemberId, ids.member) : undefined,
          ids.user ? eq(chatMessages.senderUserId, ids.user) : undefined,
        ),
      ),
    )
    .orderBy(desc(chatMessages.createdAt))
    .limit(1)
    .get();
  if (last && Date.now() - last.at.getTime() < 1500) return { ok: false, reason: 'TOO_FAST' };

  let imageUrl: string | null = null;
  if (picture) {
    /* Ten pictures an hour per person: enough to show a problem, not to flood a room. */
    const recent = await db
      .select({ n: sql<number>`count(*)` })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.eventId, v.eventId),
          isNotNull(chatMessages.imageUrl),
          gt(chatMessages.createdAt, new Date(Date.now() - 3_600_000)),
          or(
            ids.member ? eq(chatMessages.senderEventMemberId, ids.member) : undefined,
            ids.user ? eq(chatMessages.senderUserId, ids.user) : undefined,
          ),
        ),
      )
      .get();
    if (Number(recent?.n ?? 0) >= IMAGES_PER_HOUR) return { ok: false, reason: 'TOO_MANY_IMAGES' };
    const saved = await saveChatImage(picture, ids.user);
    if (!saved.ok) return { ok: false, reason: 'BAD_IMAGE' };
    imageUrl = saved.url;
  }

  await db.insert(chatMessages).values({
    id: newId(),
    eventId: v.eventId,
    room,
    senderEventMemberId: ids.member,
    senderUserId: ids.user,
    senderName: v.name,
    /* A supervisor is a supervisor in the chat whichever account he typed from. */
    senderRole: ids.user ? 'STAFF' : v.kind === 'member' && v.isLeader ? 'LEADER' : 'MEMBER',
    body,
    imageUrl,
  });

  /* Push only where a message is for somebody: the channel, and private threads. */
  try {
    const text = body || '📷 صورة';
    const preview = text.length > 120 ? `${text.slice(0, 117)}…` : text;
    if (room === 'CHANNEL') {
      const people = await db
        .select({ teamMemberId: eventMembers.teamMemberId, token: eventMembers.token })
        .from(eventMembers)
        .where(
          and(
            eq(eventMembers.eventId, v.eventId),
            ne(eventMembers.status, 'CANCELLED'),
            isNull(eventMembers.declinedAt),
            or(isNotNull(eventMembers.notifiedAt), isNotNull(eventMembers.confirmedAt)),
          ),
        );
      await Promise.all(
        people.map((p) =>
          pushToMembers([p.teamMemberId], { title: `📢 ${pushTitle}`, body: preview, url: `/member/${p.token}/chat?room=CHANNEL`, tag: `chat:${v.eventId}:CHANNEL` }),
        ),
      );
    } else if (room.startsWith('DM:')) {
      const target = room.slice(3);
      const toOwner = ids.member !== target;
      if (toOwner) {
        const owner = await db.query.eventMembers.findFirst({ where: eq(eventMembers.id, target), columns: { teamMemberId: true, token: true } });
        if (owner) await pushToMembers([owner.teamMemberId], { title: `💬 ${v.name}`, body: preview, url: `/member/${owner.token}/chat?room=${room}`, tag: `chat:${room}` });
      } else {
        /* He wrote to his supervisors: the leaders of his post hear it on their phones. */
        const post = await postOf(target);
        if (post) {
          const leaders = (await postMembers(v.eventId, post)).filter((m) => m.isLeader && m.id !== target);
          await Promise.all(
            leaders.map((l) => pushToMembers([l.teamMemberId], { title: `💬 ${v.name}`, body: preview, url: `/member/${l.token}/chat?room=${room}`, tag: `chat:${room}` })),
          );
        }
      }
    }
  } catch {
    /* The message is saved; a missed notification is not worth failing it. */
  }
  return { ok: true };
}

async function dropChatImage(url: string | null) {
  const name = url?.startsWith('/uploads/chat-') ? url.slice('/uploads/'.length) : null;
  if (name) await db.delete(uploads).where(eq(uploads.name, name));
}

/* ---------- Moderation, staff only ---------- */

export async function deleteMessage(v: Viewer, id: string) {
  if (v.kind !== 'staff') return false;
  const row = await db.query.chatMessages.findFirst({ where: and(eq(chatMessages.id, id), eq(chatMessages.eventId, v.eventId)) });
  if (!row || !(await access(v, row.room)).read) return false;
  await db.update(chatMessages).set({ deletedAt: new Date() }).where(eq(chatMessages.id, id));
  await dropChatImage(row.imageUrl);
  return true;
}

export async function setMuted(v: Viewer, eventMemberId: string, muted: boolean) {
  if (v.kind !== 'staff' || !v.canManage) return false;
  await db
    .update(eventMembers)
    .set({ chatMutedAt: muted ? new Date() : null })
    .where(and(eq(eventMembers.id, eventMemberId), eq(eventMembers.eventId, v.eventId)));
  return true;
}

export async function mutedMembers(eventId: string) {
  const rows = await db
    .select({ id: eventMembers.id })
    .from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), isNotNull(eventMembers.chatMutedAt)));
  return rows.map((r) => r.id);
}

/** Who wrote a message, so a supervisor can silence him from the message itself. */
export async function senderOf(eventId: string, messageId: string) {
  const row = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.id, messageId), eq(chatMessages.eventId, eventId)),
    columns: { senderEventMemberId: true },
  });
  return row?.senderEventMemberId ?? null;
}

/* ---------- After the evening ---------- */

const ROOM_LABEL = (room: string, names: Map<string, string>) =>
  room === 'CHANNEL' ? 'القناة' : room === 'EVENT' ? 'كروب الفعالية' : room === 'CHAIRS' ? 'كروب الكراسي' : room.startsWith('DM:') ? `خاص: ${names.get(room.slice(3)) ?? room}` : names.get(room.split(':')[1]) ?? room;

/** The whole conversation of one event as plain text, room by room. */
export async function transcript(eventId: string) {
  const rows = await db.select().from(chatMessages).where(eq(chatMessages.eventId, eventId)).orderBy(asc(chatMessages.room), asc(chatMessages.createdAt));
  if (rows.length === 0) return null;
  const names = new Map<string, string>();
  for (const g of await db.select({ id: gates.id, name: gates.name }).from(gates).where(eq(gates.eventId, eventId))) names.set(g.id, g.name);
  for (const p of await db.select({ id: workingPoints.id, name: workingPoints.name }).from(workingPoints).where(eq(workingPoints.eventId, eventId))) names.set(p.id, p.name);
  const dmIds = [...new Set(rows.filter((r) => r.room.startsWith('DM:')).map((r) => r.room.slice(3)))];
  if (dmIds.length) {
    for (const m of await db
      .select({ id: eventMembers.id, name: teamMembers.fullName })
      .from(eventMembers)
      .innerJoin(teamMembers, eq(eventMembers.teamMemberId, teamMembers.id))
      .where(inArray(eventMembers.id, dmIds)))
      names.set(m.id, m.name);
  }
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const out: string[] = [];
  let current = '';
  for (const r of rows) {
    if (r.room !== current) {
      current = r.room;
      out.push('', `===== ${ROOM_LABEL(r.room, names)} =====`);
    }
    const tag = r.senderRole === 'STAFF' ? ' [مشرف]' : r.senderRole === 'LEADER' ? ' [قائد]' : '';
    const text = [r.body, r.imageUrl ? '[صورة]' : ''].filter(Boolean).join(' ');
    out.push(`[${clock.format(r.createdAt)}] ${r.senderName}${tag}: ${r.deletedAt ? `(محذوفة) ${text}` : text}`);
  }
  return { text: out.join('\n').trim(), count: rows.length };
}

export async function deleteEventChat(eventId: string) {
  const pictures = await db
    .select({ url: chatMessages.imageUrl })
    .from(chatMessages)
    .where(and(eq(chatMessages.eventId, eventId), isNotNull(chatMessages.imageUrl)));
  const names = pictures.map((p) => p.url?.replace('/uploads/', '')).filter((n): n is string => Boolean(n?.startsWith('chat-')));
  if (names.length) await db.delete(uploads).where(inArray(uploads.name, names));
  await db.delete(chatMessages).where(eq(chatMessages.eventId, eventId));
}

/** Events that finished at least a week ago and still have messages. */
export async function chatsToArchive() {
  const cutoff = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date(Date.now() - 7 * 86_400_000));
  return db
    .selectDistinct({ id: events.id, name: events.name, date: events.date })
    .from(chatMessages)
    .innerJoin(events, eq(chatMessages.eventId, events.id))
    .where(and(inArray(events.status, ['COMPLETED', 'ARCHIVED', 'CANCELLED']), sql`${events.date} <= ${cutoff}`));
}
