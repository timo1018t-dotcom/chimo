import type { Env } from './types.ts';
import { handleRequest } from './admin.ts';
import { runTick } from './engine.ts';

interface ScheduledEventLike { scheduledTime: number }
interface ExecutionContextLike { waitUntil(p: Promise<unknown>): void }

export default {
  async scheduled(event: ScheduledEventLike, env: Env, ctx: ExecutionContextLike): Promise<void> {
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
