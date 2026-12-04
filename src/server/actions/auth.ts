'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, eq, inArray, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';

import { db } from '@/db';
import { eventAccess, teamMembers, users } from '@/db/schema';
import { getT } from '@/lib/i18n/server';
import { createSession, destroySession, readSession, startPendingSignIn } from '@/server/auth/session';
import { currentUser, homeFor } from '@/server/auth/rbac';
import { newId } from '@/lib/ids';
import { recordAudit } from '@/server/services/audit';
import type { Role } from '@/lib/constants';

import { fail, ok, type ActionState } from './types';
import { isLockedOut, recordAttempt } from '@/server/services/member-auth';
import { issueReset, openReset, spendReset } from '@/server/services/password-reset';

export async function loginAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { t } = await getT();
  const username = String(formData.get('username') ?? '')
    .trim()
    .toLowerCase();
  const password = String(formData.get('password') ?? '');
  const next = String(formData.get('next') ?? '');

  if (!username || !password) return fail(t.errors.required);

  /*
   * Five wrong passwords in a row and the account rests for a quarter of an
   * hour. The promoters' door has had this from the start; the office door,
   * which opens onto everybody's pay, had nothing, and a password can be
   * guessed at a few hundred tries a minute by anything that can post a form.
   * Counted per username, in the same ledger, under a prefix a phone number
   * can never collide with.
   */
  const attemptKey = `staff:${username.slice(0, 64)}`;
  if (await isLockedOut(attemptKey)) return fail(t.auth.locked);

  const user = await db.query.users.findFirst({
    where: eq(users.username, username),
  });

  // Always run a hash comparison so a wrong username and a wrong password cost
  // the same time — no account enumeration through response timing.
  const hash =
    user?.passwordHash ?? '$2b$10$ZZZZZZZZZZZZZZZZZZZZZeZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ';
  const valid = await bcrypt.compare(password, hash).catch(() => false);

  if (!user || !valid) {
    await recordAttempt(attemptKey, false);
    return fail(t.auth.invalidCredentials);
  }
  await recordAttempt(attemptKey, true);
  if (!user.active) return fail(t.auth.accountDisabled);

  /* A second step for accounts that turned it on: the code page finishes the sign-in. */
  if (user.totpEnabledAt) {
    await startPendingSignIn(user.id, next);
    redirect('/login/verify');
  }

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
    summary: `${user.name} — ${t.enums.auditAction.LOGIN}`,
  });

  /*
   * Only a path on this site. `//elsewhere.example` also starts with a slash
   * and a browser reads it as another host, so a sign-in link could be made
   * to end on somebody else's page wearing this one's address until the
   * last moment.
   */
  const local = /^\/(?![\/\\])/.test(next);
  redirect(local ? next : homeFor(user.role as Role));
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  redirect('/login');
}

/**
 * Changing your own password, and nobody else's.
 *
 * The accounts are created with first-use passwords that are written in the
 * source and therefore known to anyone who can read it, so being able to
 * change one from inside the app is not a convenience — it is the step that
 * makes the account yours. The current password is required even though the
 * person is already signed in: a session left open on an unattended laptop
 * should not be enough to lock its owner out.
 */
export async function changePasswordAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { t } = await getT();
  const me = await readSession();
  if (!me) return fail(t.errors.forbidden);

  const current = String(formData.get('currentPassword') ?? '');
  const next = String(formData.get('newPassword') ?? '');
  const confirm = String(formData.get('confirmPassword') ?? '');

  if (!current || !next || !confirm) return fail(t.errors.required);
  if (next !== confirm) return fail(t.auth.passwordsDiffer);
  if (next.length < 8) return fail(t.auth.passwordTooShort);
  if (next === current) return fail(t.auth.passwordUnchanged);

  const user = await db.query.users.findFirst({ where: eq(users.id, me.id) });
  if (!user) return fail(t.errors.forbidden);

  const valid = await bcrypt.compare(current, user.passwordHash).catch(() => false);
  if (!valid) return fail(t.auth.currentPasswordWrong);

  await db
    .update(users)
    .set({ passwordHash: bcrypt.hashSync(next, 10), updatedAt: new Date() })
    .where(eq(users.id, user.id));

  // The log records that it happened and by whom. Neither password goes in it.
  await recordAudit({
    actorId: user.id,
    actorName: user.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: user.id,
    entityLabel: user.name,
    summary: `${user.name} — ${t.auth.passwordChanged}`,
  });

  revalidatePath('/admin/settings');
  return ok(t.auth.passwordChanged);
}

const ACCOUNT_ROLES: Role[] = ['ADMIN', 'TEAM_LEADER', 'GATE_LEADER', 'MAP_EDITOR'];

/** Admin-created accounts receive a one-time random password, shown only here. */
export async function createAccountAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { t } = await getT();
  const actor = await currentUser();
  if (!actor?.systemDeveloper) return fail(t.errors.forbidden);

  const name = String(formData.get('name') ?? '').trim().slice(0, 100);
  const username = String(formData.get('username') ?? '').trim().toLowerCase();
  const role = String(formData.get('role') ?? '') as Role;
  const systemDeveloper = formData.get('systemDeveloper') === 'on';
  if (!name || !/^[a-z0-9._-]{3,32}$/.test(username) || !ACCOUNT_ROLES.includes(role)) {
    return fail(t.auth.accountCreateFailed);
  }
  const existing = await db.query.users.findFirst({ where: eq(users.username, username) });
  if (existing) return fail(t.auth.usernameTaken);

  const password = randomBytes(12).toString('base64url');
  const id = newId();
  await db.insert(users).values({
    id,
    username,
    email: null,
    name,
    passwordHash: bcrypt.hashSync(password, 10),
    role: systemDeveloper ? 'ADMIN' : role,
    systemDeveloper,
    active: true,
    teamMemberId: null,
  });
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'CREATE',
    entity: 'USER',
    entityId: id,
    entityLabel: name,
    newValues: { username, role: systemDeveloper ? 'ADMIN' : role, systemDeveloper },
    summary: `${t.enums.auditAction.CREATE}: ${name}`,
  });
  revalidatePath('/admin/settings');
  return ok(`${t.auth.accountCreated} ${password}`);
}

/** Only a system developer can change account roles. */
export async function changeAccountRoleAction(formData: FormData): Promise<void> {
  const actor = await currentUser();
  if (!actor?.systemDeveloper) return;
  const userId = String(formData.get('userId') ?? '');
  const role = String(formData.get('role') ?? '') as Role;
  if (!userId || !ACCOUNT_ROLES.includes(role) || userId === actor.id) return;

  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target || target.role === role) return;
  if (target.systemDeveloper && role !== 'ADMIN') return;
  await db.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, userId));
  // ADMIN accounts can still be appointed as an event's team leader; the
  // event grant is separate from the account's system-wide role.
  if (role !== 'TEAM_LEADER' && role !== 'ADMIN') {
    await db.delete(eventAccess).where(and(
      eq(eventAccess.userId, userId),
      inArray(eventAccess.role, ['TEAM_LEADER', 'TEAM_LEADER_ASSISTANT']),
    ));
  }
  if (role !== 'GATE_LEADER') {
    await db.delete(eventAccess).where(and(eq(eventAccess.userId, userId), eq(eventAccess.role, 'GATE_LEADER')));
  }
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: target.id,
    entityLabel: target.name,
    oldValues: { role: target.role },
    newValues: { role },
    summary: `${target.name}: ${target.role} → ${role}`,
  });
  revalidatePath('/admin/settings');
}

export async function setSystemDeveloperAction(formData: FormData): Promise<void> {
  const actor = await currentUser();
  if (!actor?.systemDeveloper) return;
  const userId = String(formData.get('userId') ?? '');
  if (!userId || userId === actor.id) return;
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return;
  const next = formData.get('systemDeveloper') === 'on';
  if (target.systemDeveloper === next) return;
  if (!next) {
    const remaining = await db.get<{ count: number }>(
      sql`select count(*) as count from users where system_developer = 1 and active = 1 and id <> ${userId}`,
    );
    if ((remaining?.count ?? 0) === 0) return;
  }
  await db.update(users).set({
    systemDeveloper: next,
    ...(next ? { role: 'ADMIN' } : {}),
    updatedAt: new Date(),
  }).where(eq(users.id, userId));
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: target.id,
    entityLabel: target.name,
    oldValues: { systemDeveloper: target.systemDeveloper, role: target.role },
    newValues: { systemDeveloper: next, role: next ? 'ADMIN' : target.role },
    summary: `${target.name}: ${next ? 'SYSTEM_DEVELOPER_GRANTED' : 'SYSTEM_DEVELOPER_REVOKED'}`,
  });
  revalidatePath('/admin/settings');
}

export async function deleteAccountAction(formData: FormData): Promise<void> {
  const { t } = await getT();
  const actor = await currentUser();
  if (!actor?.systemDeveloper) return;
  const userId = String(formData.get('userId') ?? '');
  if (!userId || userId === actor.id) return;
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return;
  if (target.systemDeveloper) {
    const remaining = await db.get<{ count: number }>(
      sql`select count(*) as count from users where system_developer = 1 and active = 1 and id <> ${userId}`,
    );
    if ((remaining?.count ?? 0) === 0) return;
  }
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'DELETE',
    entity: 'USER',
    entityId: target.id,
    entityLabel: target.name,
    oldValues: { username: target.username, role: target.role, systemDeveloper: target.systemDeveloper },
    summary: `${target.name} — ${t.auth.accountDeleted}`,
  });
  /*
   * Five references to a user were added to existing tables with ALTER TABLE,
   * and SQLite drops the ON DELETE clause on that path: the schema says
   * "set null", the live database says "no action", and the delete failed
   * on any account that had ever published a board, approved an arrival or
   * been handed an issue. Let go of them by hand, then delete — together, so
   * a failure leaves the account and its records exactly as they were.
   */
  await db.batch([
    db.run(sql`update events set board_published_by_id = null where board_published_by_id = ${userId}`),
    db.run(sql`update event_members set notified_by_id = null where notified_by_id = ${userId}`),
    db.run(sql`update attendance set approved_by_id = null where approved_by_id = ${userId}`),
    db.run(sql`update seat_setup_members set approved_by_id = null where approved_by_id = ${userId}`),
    db.run(sql`update issues set assignee_user_id = null where assignee_user_id = ${userId}`),
    db.delete(users).where(eq(users.id, userId)),
  ]);
  revalidatePath('/admin/settings');
}

/**
 * A one-time link for a colleague who has forgotten their password.
 *
 * Only the system's developer, the same person who creates and removes the
 * accounts. He is told on the phone, issues the link, and sends it himself —
 * which is the check: the link reaches whoever he sends it to, and he knows
 * who that is. The link is shown once, here, and never stored in the clear.
 *
 * Not for one's own account. Somebody signed in can change their password
 * with the old one, and somebody who cannot sign in cannot reach this.
 */
export async function issuePasswordResetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { t } = await getT();
  const actor = await currentUser();
  if (!actor?.systemDeveloper) return fail(t.errors.forbidden);

  const userId = String(formData.get('userId') ?? '');
  if (!userId || userId === actor.id) return fail(t.errors.forbidden);
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target || !target.active) return fail(t.errors.notFound);

  const token = await issueReset(target.id, actor.id);

  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: target.id,
    entityLabel: target.name,
    summary: `${target.name} — ${t.auth.resetLinkIssued}`,
  });

  /* The path only; the screen that shows it knows which site it is on. */
  return ok(`/reset/${token}`);
}

/**
 * Choosing the new password, by whoever holds the link.
 *
 * Nobody is signed in here, so the link is checked again at the moment it is
 * used rather than trusted from the page that showed the form: an hour may
 * have passed on an open tab. It is spent before the password is written, so
 * a link can never set two passwords.
 */
export async function completePasswordResetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { t } = await getT();
  const token = String(formData.get('token') ?? '');
  const next = String(formData.get('newPassword') ?? '');
  const confirm = String(formData.get('confirmPassword') ?? '');

  if (!next || !confirm) return fail(t.errors.required);
  if (next !== confirm) return fail(t.auth.passwordsDiffer);
  if (next.length < 8) return fail(t.auth.passwordTooShort);

  const reset = await openReset(token);
  if (!reset) return fail(t.auth.resetLinkDead);
  if (!(await spendReset(reset.id))) return fail(t.auth.resetLinkDead);

  await db
    .update(users)
    .set({ passwordHash: bcrypt.hashSync(next, 10), updatedAt: new Date() })
    .where(eq(users.id, reset.userId));

  /* A forgotten password usually arrives with a locked account behind it. */
  await recordAttempt(`staff:${reset.username.toLowerCase().slice(0, 64)}`, true);

  await recordAudit({
    actorId: reset.userId,
    actorName: reset.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: reset.userId,
    entityLabel: reset.name,
    summary: `${reset.name} — ${t.auth.resetLinkUsed}`,
  });

  return ok(t.auth.resetDone);
}

/**
 * One person, two doors: a staff account tied to his own promoter record, so
 * the chat (and phone notices) know both are the same man.
 */
export async function linkPromoterAction(formData: FormData): Promise<void> {
  const actor = await currentUser();
  if (!actor || actor.role !== 'ADMIN') return;
  const userId = String(formData.get('userId') ?? '');
  const teamMemberId = String(formData.get('teamMemberId') ?? '') || null;
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target || target.teamMemberId === teamMemberId) return;
  let label = '—';
  if (teamMemberId) {
    const member = await db.query.teamMembers.findFirst({ where: eq(teamMembers.id, teamMemberId), columns: { fullName: true } });
    if (!member) return;
    label = member.fullName;
    /* A promoter record belongs to one staff account at most. */
    await db.update(users).set({ teamMemberId: null, updatedAt: new Date() }).where(eq(users.teamMemberId, teamMemberId));
  }
  await db.update(users).set({ teamMemberId, updatedAt: new Date() }).where(eq(users.id, userId));
  await recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'UPDATE',
    entity: 'USER',
    entityId: target.id,
    entityLabel: target.name,
    oldValues: { teamMemberId: target.teamMemberId },
    newValues: { teamMemberId },
    summary: `${target.name}: ربط بحساب البروموتر ← ${label}`,
  });
  revalidatePath('/admin/settings');
}
