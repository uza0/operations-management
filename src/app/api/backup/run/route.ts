import { storeBackup } from '@/server/services/backup';
import { alertTelegram } from '@/server/services/telegram';

/**
 * The daily copy, called by Vercel Cron (vercel.json). Vercel signs its cron
 * calls with CRON_SECRET; when that is set, nothing else may run this.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
  }
  try {
    return Response.json(await storeBackup('daily'), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    await alertTelegram('فشلت النسخة الاحتياطية اليومية', String(error));
    return Response.json({ stored: false, error: String(error) }, { status: 500 });
  }
}
