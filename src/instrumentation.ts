/**
 * Runs once when a server instance starts, before it serves anything: the
 * schema upgrade lives here so no release can reach a database older than
 * itself. See src/db/upgrade.ts.
 */
export async function register() {
  /*
   * Written as a block, not an early return: the build replaces NEXT_RUNTIME
   * and drops the block from the edge copy of this file (made since the
   * middleware exists), which cannot load the database's Node modules.
   */
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureSchema } = await import('./db/upgrade');
    await ensureSchema();
  }
}

/**
 * Any server error a request meets: one line to the Alerts topic. Next calls
 * this for page, route and action errors alike; a notice that cannot be sent
 * is dropped, never thrown back into the request that already failed.
 */
export async function onRequestError(
  error: unknown,
  request: { path: string; method: string },
  context: { routeType: string },
) {
  /* A block, not an early return, for the same reason as in register(). */
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { alertTelegram } = await import('./server/services/telegram');
      const err = error as { message?: string; digest?: string };
      /* Redirects and not-found pages travel as errors too; they are not faults. */
      if (err.digest?.startsWith('NEXT_REDIRECT') || err.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK')) return;
      await alertTelegram(
        `خطأ بالسيرفر: ${request.method} ${request.path.split('?')[0]}`,
        `${err.message ?? String(error)}\n(${context.routeType}${err.digest ? ` · ${err.digest}` : ''})`,
      );
    } catch {
      /* Nothing left to tell. */
    }
  }
}
