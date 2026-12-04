import 'server-only';
import { gzipSync } from 'node:zlib';
import { alertTelegram, sendTelegramFile, telegramTokenSet } from '@/server/services/telegram';
import { sql } from 'drizzle-orm';
import { db } from '@/db';

/*
 * A copy of the whole database, as one gzipped JSON file.
 *
 * Every table, every row, read straight from SQLite's own catalogue so a
 * table added next month is in tomorrow's copy without anybody remembering
 * to list it. Bytes (photos, posters) travel as base64. It is meant to be
 * read back by a person or a script on the day something went wrong, so it
 * favours being plain over being small.
 */

type Dump = { version: 1; createdAt: string; tables: Record<string, Record<string, unknown>[]> };

function plain(value: unknown): unknown {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return { $bytes: Buffer.from(value as Uint8Array).toString('base64') };
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

export async function dumpDatabase(): Promise<{ file: Buffer; name: string; tables: number; rows: number }> {
  const names = (await db.all<{ name: string }>(
    sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`,
  )).map((row) => row.name);

  const dump: Dump = { version: 1, createdAt: new Date().toISOString(), tables: {} };
  let rows = 0;
  for (const name of names) {
    /* Chat pictures live a week and are not worth carrying in every copy. */
    const where = name === 'uploads' ? ` where name not like 'chat-%'` : '';
    const data = await db.all<Record<string, unknown>>(sql.raw(`select * from "${name.replace(/"/g, '""')}"${where}`));
    dump.tables[name] = data.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, plain(v)])));
    rows += data.length;
  }

  const stamp = dump.createdAt.replace(/[:]/g, '-').slice(0, 16);
  return { file: gzipSync(Buffer.from(JSON.stringify(dump))), name: `ops-backup-${stamp}.json.gz`, tables: names.length, rows };
}

/** How long stored copies are kept. */
export const KEEP_DAYS = 14;

export const backupStorageReady = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

export type BackupKind = 'daily' | 'event' | 'before-payment';

/**
 * Writes a copy to Vercel Blob and drops copies older than fourteen days.
 * Three moments write one: every night, when an event is marked finished
 * (its attendance and pay are settled then), and just before a payment
 * file is issued (the one action that is hard to undo). Without a Blob store
 * connected it does nothing; the download button still works.
 */
export async function storeBackup(kind: BackupKind) {
  const telegram = telegramTokenSet();
  if (!backupStorageReady() && !telegram) return { stored: false as const, reason: 'NO_BLOB_STORE' };
  const dump = await dumpDatabase();

  /* A second copy outside Vercel: the Backup topic of the operations group. */
  const sentToTelegram = telegram
    ? await sendTelegramFile(
        'backup',
        dump.file,
        `${kind}-${dump.name}`,
        `💾 <b>${KIND_LABEL[kind]}</b>\n${dump.tables} جدول · ${dump.rows.toLocaleString('en')} صف · ${(dump.file.length / 1024).toFixed(0)} KB`,
        'application/gzip',
      )
    : false;

  if (!backupStorageReady()) return { stored: false as const, reason: 'NO_BLOB_STORE', telegram: sentToTelegram };
  const { put, list, del } = await import('@vercel/blob');
  const saved = await put(`backups/${kind}-${dump.name}`, dump.file, {
    access: 'private',
    contentType: 'application/gzip',
    addRandomSuffix: false,
    allowOverwrite: true,
  });
  const { blobs } = await list({ prefix: 'backups/' });
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const old = blobs.filter((b) => +new Date(b.uploadedAt) < cutoff);
  if (old.length) await del(old.map((b) => b.url));
  return { stored: true as const, pathname: saved.pathname, size: dump.file.length, tables: dump.tables, rows: dump.rows, pruned: old.length, telegram: sentToTelegram };
}

const KIND_LABEL: Record<BackupKind, string> = {
  daily: 'النسخة اليومية',
  event: 'نسخة نهاية فعالية',
  'before-payment': 'نسخة قبل سحب الرواتب',
};

/** For the moments that must not wait on it: logs instead of throwing. */
export async function storeBackupQuietly(kind: BackupKind) {
  try {
    return await storeBackup(kind);
  } catch (error) {
    console.error('[backup]', kind, error);
    await alertTelegram(`فشلت النسخة الاحتياطية (${KIND_LABEL[kind]})`, String(error));
    return { stored: false as const, reason: 'FAILED' };
  }
}

export async function listStoredBackups() {
  if (!backupStorageReady()) return [];
  const { list } = await import('@vercel/blob');
  const { blobs } = await list({ prefix: 'backups/' });
  return blobs
    .sort((a, b) => +new Date(b.uploadedAt) - +new Date(a.uploadedAt))
    .map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: b.uploadedAt.toISOString() }));
}
