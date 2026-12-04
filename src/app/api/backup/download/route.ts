import { currentUser } from '@/server/auth/rbac';
import { dumpDatabase } from '@/server/services/backup';

/**
 * A copy of the database, now, to the developer's own device. Without
 * `path` it is made on the spot; with one it is a stored daily copy.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user || user.role !== 'ADMIN' || !user.systemDeveloper) return new Response('Forbidden', { status: 403 });

  const path = new URL(request.url).searchParams.get('path');
  if (path) {
    if (!path.startsWith('backups/') || path.includes('..')) return new Response('Bad path', { status: 400 });
    const { get } = await import('@vercel/blob');
    const found = await get(path, { access: 'private', useCache: false });
    if (!found) return new Response('Not found', { status: 404 });
    return new Response(found.stream, {
      headers: {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${path.split('/').pop()}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const dump = await dumpDatabase();
  return new Response(new Uint8Array(dump.file), {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="${dump.name}"`,
      'Cache-Control': 'no-store',
    },
  });
}
