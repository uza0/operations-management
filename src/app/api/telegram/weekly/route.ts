import { sql } from 'drizzle-orm';

import { db } from '@/db';
import { dumpDatabase } from '@/server/services/backup';
import { sendTelegram } from '@/server/services/telegram';

/**
 * Friday's note to the Database topic: how big the data has grown, and —
 * when a Turso API token is set — how much of the free plan the month has used.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FREE = { rowsRead: 500_000_000, rowsWritten: 10_000_000, storage: 5 * 1024 ** 3 };

async function count(table: string, where = '') {
  const rows = await db.all<{ n: number }>(sql.raw(`select count(*) as n from ${table} ${where}`));
  return Number(rows[0]?.n ?? 0);
}

async function tursoUsage() {
  const token = process.env.TURSO_API_TOKEN;
  const org = process.env.TURSO_ORG;
  if (!token || !org) return null;
  try {
    const res = await fetch(`https://api.turso.tech/v1/organizations/${org}/usage`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    type Usage = { rows_read?: number; rows_written?: number; storage_bytes?: number };
    const data = (await res.json()) as { organization?: { usage?: Usage; databases?: { total?: Usage }[] } };
    /* Per-database totals when listed, summed; otherwise the organisation's own figure. */
    const dbs = data.organization?.databases?.filter((d) => d.total) ?? [];
    if (dbs.length) {
      return dbs.reduce<Usage>(
        (sum, d) => ({
          rows_read: (sum.rows_read ?? 0) + (d.total!.rows_read ?? 0),
          rows_written: (sum.rows_written ?? 0) + (d.total!.rows_written ?? 0),
          storage_bytes: (sum.storage_bytes ?? 0) + (d.total!.storage_bytes ?? 0),
        }),
        {},
      );
    }
    return data.organization?.usage ?? null;
  } catch {
    return null;
  }
}

const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(1)}%`;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
  }
  const [members, events, attendance, audit, dump, usage] = await Promise.all([
    count('team_members', 'where removed_at is null'),
    count('events'),
    count('attendance'),
    count('audit_logs'),
    dumpDatabase(),
    tursoUsage(),
  ]);
  const lines = [
    '📊 <b>التقرير الأسبوعي لقاعدة البيانات</b>',
    `الأعضاء: ${members} · الفعاليات: ${events}`,
    `سجلات الحضور: ${attendance.toLocaleString('en')} · سجل العمليات: ${audit.toLocaleString('en')}`,
    `كل الصفوف: ${dump.rows.toLocaleString('en')} بـ ${dump.tables} جدول`,
    `حجم النسخة المضغوطة: ${(dump.file.length / 1024 / 1024).toFixed(1)} MB`,
  ];
  if (usage) {
    lines.push(
      '',
      '<b>استهلاك Turso هذا الشهر</b>',
      `قراءة: ${(usage.rows_read ?? 0).toLocaleString('en')} (${pct(usage.rows_read ?? 0, FREE.rowsRead)})`,
      `كتابة: ${(usage.rows_written ?? 0).toLocaleString('en')} (${pct(usage.rows_written ?? 0, FREE.rowsWritten)})`,
      `تخزين: ${((usage.storage_bytes ?? 0) / 1024 / 1024).toFixed(1)} MB (${pct(usage.storage_bytes ?? 0, FREE.storage)})`,
    );
  }
  const sent = await sendTelegram('database', lines.join('\n'));
  return Response.json({ sent }, { headers: { 'Cache-Control': 'no-store' } });
}
