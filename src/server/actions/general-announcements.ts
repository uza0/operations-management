'use server';

import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';

import { db } from '@/db';
import { generalAnnouncements } from '@/db/schema';
import { getT } from '@/lib/i18n/server';
import { newId } from '@/lib/ids';
import { assertRole } from '@/server/auth/rbac';
import { recordAudit } from '@/server/services/audit';
import { dropAnnouncementImage, saveAnnouncementImage } from '@/server/services/announcement-image';
import { generalAudience } from '@/server/services/general-announcements';
import { pushToMembers } from '@/server/services/push';

import { fail, ok, type ActionState } from './types';

const PRIORITIES = ['NORMAL', 'IMPORTANT', 'URGENT'];

function revalidateAll() {
  revalidatePath('/admin/announcements');
  revalidatePath('/me');
}

/** A home-page announcement for everybody (or everybody active), with push. */
export async function createGeneralAnnouncementAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { t } = await getT();
  const user = await assertRole('ADMIN').catch(() => null);
  if (!user) return fail(t.errors.forbidden);

  const title = String(form.get('title') ?? '').trim().slice(0, 120);
  const message = String(form.get('message') ?? '').trim().slice(0, 2000);
  if (!title || !message) return fail(t.errors.required);
  const priority = PRIORITIES.includes(String(form.get('priority'))) ? String(form.get('priority')) : 'NORMAL';
  const audience = form.get('audience') === 'ACTIVE' ? 'ACTIVE' : 'ALL';
  const pinned = form.get('pinned') === 'on';
  const days = Number(form.get('days') ?? 0);
  const expiresAt = Number.isFinite(days) && days > 0 && days <= 365 ? new Date(Date.now() + days * 86_400_000) : null;

  let imageUrl: string | null = null;
  let imageExpiresAt: Date | null = null;
  const picture = form.get('image');
  if (picture instanceof File && picture.size > 0) {
    const saved = await saveAnnouncementImage(picture, user.id);
    if (!saved.ok) return fail(saved.reason === 'TOO_LARGE' ? t.announcement.imageTooLarge : t.announcement.imageBad);
    imageUrl = saved.url;
    /* The picture goes with the announcement: when it expires, so does the image. */
    imageExpiresAt = expiresAt;
  }

  const people = await generalAudience(audience);
  const id = newId();
  await db.insert(generalAnnouncements).values({
    id,
    title,
    message,
    priority,
    audience,
    pinned,
    imageUrl,
    imageExpiresAt,
    expiresAt,
    audienceSize: people.length,
    createdById: user.id,
    createdByName: user.name,
  });

  await recordAudit({
    eventId: null,
    actorId: user.id,
    actorName: user.name,
    action: 'ANNOUNCE',
    entity: 'ANNOUNCEMENT',
    entityId: id,
    entityLabel: title,
    newValues: { audience, pinned, recipients: people.length },
    summary: `${t.generalAnn.title}: ${title}`,
  });

  try {
    await pushToMembers(people, { title: t.generalAnn.pushTitle, body: title, url: '/me', tag: `gann:${id}` });
  } catch {
    /* Delivery is best effort; the announcement is already on their home page. */
  }

  revalidateAll();
  return ok(t.announcement.sent);
}

export async function deleteGeneralAnnouncementAction(form: FormData): Promise<void> {
  const user = await assertRole('ADMIN').catch(() => null);
  if (!user) return;
  const id = String(form.get('id') ?? '');
  const row = await db.query.generalAnnouncements.findFirst({ where: eq(generalAnnouncements.id, id) });
  if (!row) return;
  await db.delete(generalAnnouncements).where(eq(generalAnnouncements.id, id));
  await dropAnnouncementImage(row.imageUrl).catch(() => undefined);
  revalidateAll();
}

export async function togglePinGeneralAnnouncementAction(form: FormData): Promise<void> {
  const user = await assertRole('ADMIN').catch(() => null);
  if (!user) return;
  const id = String(form.get('id') ?? '');
  const row = await db.query.generalAnnouncements.findFirst({ where: eq(generalAnnouncements.id, id) });
  if (!row) return;
  await db.update(generalAnnouncements).set({ pinned: !row.pinned }).where(eq(generalAnnouncements.id, id));
  revalidateAll();
}
