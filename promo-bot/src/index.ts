import type { Env } from './types.ts';
import { handleRequest } from './admin.ts';
import { runTick } from './engine.ts';
import { runXWatchTick, XWATCH_CRON } from './xwatch.ts';

interface ScheduledEventLike { scheduledTime: number; cron?: string }
interface ExecutionContextLike { waitUntil(p: Promise<unknown>): void }

export default {
  async scheduled(event: ScheduledEventLike, env: Env, ctx: ExecutionContextLike): Promise<void> {
    // 約2分ごとの起動は、X 監視だけ(接続がなければ、何もせずに終わる)。15分ごとの起動が、通常の投稿。
    if (event.cron === XWATCH_CRON) {
      ctx.waitUntil(runXWatchTick(env, new Date(event.scheduledTime)).catch((e) => console.error('xwatch_error', String((e as Error)?.message ?? e).slice(0, 300))));
      return;
    }
    ctx.waitUntil(
      runTick(env, { now: new Date(event.scheduledTime) }).then(
        (actions) => { for (const a of actions) if (a.action !== 'noop') console.log(JSON.stringify(a)); },
        (e) => console.error('tick_error', String((e as Error)?.message ?? e).slice(0, 300)),
      ),
    );
  },
  async fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env);
  },
};
