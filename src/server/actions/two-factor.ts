'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';
import QRCode from 'qrcode';

import { db } from '@/db';
import { users } from '@/db/schema';
import { getT } from '@/lib/i18n/server';
import type { Role } from '@/lib/constants';
import { assertRole, currentUser, homeFor } from '@/server/auth/rbac';
import { clearPendingSignIn, createSession, readPendingSignIn } from '@/server/auth/session';
import { recordAudit } from '@/server/services/audit';
import { isLockedOut, recordAttempt } from '@/server/services/member-auth';
import {
  newRecoveryCodes,
  newTotpSecret,
  openSecret,
  otpauthUrl,
  sealSecret,
  spendRecoveryCode,
  verifyTotp,
} from '@/server/services/totp';

import { fail, ok, type ActionState } from './types';

export type SetupState = ActionState & { qr?: string; link?: string; secret?: string; codes?: string[] };

/* ---------- Sign-in, second step ---------- */

export async function verifySignInCodeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { t } = await getT();
  const pending = await readPendingSignIn();
  if (!pending) return fail(t.twoFactor.expired);

  const key = `2fa:${pending.userId}`;
  if (await isLockedOut(key)) return fail(t.auth.locked);

  const user = await db.query.users.findFirst({ where: eq(users.id, pending.userId) });
  if (!user || !user.active || !user.totpEnabledAt || !user.totpSecret) return fail(t.twoFactor.expired);

  const code = String(form.get('code') ?? '').trim();
  let usedRecovery = false;
  const step = verifyTotp(openSecret(user.totpSecret), code, user.totpLastStep ?? null);
  if (step !== null) {
    await db.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
  } else {
    const left = spendRecoveryCode(user.totpRecovery, code);
    if (left === null) {
      await recordAttempt(key, false);
      return fail(t.twoFactor.wrongCode);
    }
    await db.update(users).set({ totpRecovery: left }).where(eq(users.id, user.id));
    usedRecovery = true;
  }
  await recordAttempt(key, true);
  await clearPendingSignIn();

  await createSession({
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role as Role,
    systemDeveloper: user.systemDeveloper,
  });
  await recordAudit({
    actorId: user.id,
    actorName: user.name,
    action: 'LOGIN',
    entity: 'USER',
    entityId: user.id,
    entityLabel: user.name,
    summary: `${user.name} — ${t.enums.auditAction.LOGIN}${usedRecovery ? ` (${t.twoFactor.viaRecovery})` : ''}`,
  });
  /* A recovery code is the sign of a lost phone: that is worth a line in the group. */
  if (usedRecovery) {
    await recordAudit({
      actorId: user.id,
      actorName: user.name,
      action: 'UPDATE',
      entity: 'USER',
      entityId: user.id,
      entityLabel: user.name,
      summary: t.twoFactor.recoveryUsedAudit,
    });
  }

  const local = /^\/(?![\/\\])/.test(pending.next);
  redirect(local ? pending.next : homeFor(user.role as Role));
}

/* ---------- Turning it on and off, for the signed-in account ---------- */

export async function startTwoFactorAction(_prev: SetupState, _form: FormData): Promise<SetupState> {
  const { t } = await getT();
  const me = await currentUser();
  if (!me) return fail(t.errors.forbidden);
  const row = await db.query.users.findFirst({ where: eq(users.id, me.id), columns: { totpEnabledAt: true } });
  if (row?.totpEnabledAt) return fail(t.twoFactor.alreadyOn);

  const secret = newTotpSecret();
  await db.update(users).set({ totpSecret: sealSecret(secret), totpLastStep: null }).where(eq(users.id, me.id));
  const link = otpauthUrl(secret, me.username);
  const qr = await QRCode.toDataURL(link, { margin: 1, width: 240 });
  return { status: 'idle', qr, link, secret: secret.replace(/(.{4})/g, '$1 ').trim() };
}

export async function confirmTwoFactorAction(prev: SetupState, form: FormData): Promise<SetupState> {
  const { t } = await getT();
  const me = await currentUser();
  if (!me) return fail(t.errors.forbidden);
  const row = await db.query.users.findFirst({ where: eq(users.id, me.id) });
  if (!row?.totpSecret || row.totpEnabledAt) return { ...fail(t.twoFactor.expired) };

  const step = verifyTotp(openSecret(row.totpSecret), String(form.get('code') ?? ''), null);
  if (step === null) return { ...prev, status: 'error', message: t.twoFactor.wrongCode };

  const { codes, stored } = newRecoveryCodes();
  await db
    .update(users)
    .set({ totpEnabledAt: new Date(), totpRecovery: stored, totpLastStep: step })
    .where(eq(users.id, me.id));
  await recordAudit({
    actorId: me.id,
    actorName: me.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: me.id,
    entityLabel: me.name,
    summary: t.twoFactor.enabledAudit,
  });
  revalidatePath('/admin/settings');
  return { status: 'success', message: t.twoFactor.enabled, codes };
}

export async function disableTwoFactorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const { t } = await getT();
  const me = await currentUser();
  if (!me) return fail(t.errors.forbidden);
  const row = await db.query.users.findFirst({ where: eq(users.id, me.id) });
  if (!row?.totpEnabledAt || !row.totpSecret) return fail(t.twoFactor.expired);

  /* Turning the lock off needs the key: a borrowed open laptop is not enough. */
  const code = String(form.get('code') ?? '');
  const good =
    verifyTotp(openSecret(row.totpSecret), code, row.totpLastStep ?? null) !== null ||
    spendRecoveryCode(row.totpRecovery, code) !== null;
  if (!good) return fail(t.twoFactor.wrongCode);

  await db
    .update(users)
    .set({ totpSecret: null, totpEnabledAt: null, totpRecovery: null, totpLastStep: null })
    .where(eq(users.id, me.id));
  await recordAudit({
    actorId: me.id,
    actorName: me.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: me.id,
    entityLabel: me.name,
    summary: t.twoFactor.disabledAudit,
  });
  revalidatePath('/admin/settings');
  return ok(t.twoFactor.disabled);
}

/** For the developer: someone lost his phone and his recovery codes. */
export async function resetTwoFactorAction(form: FormData): Promise<void> {
  const { t } = await getT();
  const me = await assertRole('ADMIN').catch(() => null);
  if (!me?.systemDeveloper) return;
  const id = String(form.get('userId') ?? '');
  const row = await db.query.users.findFirst({ where: eq(users.id, id), columns: { name: true } });
  if (!row) return;
  await db
    .update(users)
    .set({ totpSecret: null, totpEnabledAt: null, totpRecovery: null, totpLastStep: null })
    .where(eq(users.id, id));
  await recordAudit({
    actorId: me.id,
    actorName: me.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: id,
    entityLabel: row.name,
    summary: `${t.twoFactor.resetAudit}: ${row.name}`,
  });
  revalidatePath('/admin/settings');
}
