// 只宣告 Fugle 閘道用到的部分。完整的 @cloudflare/workers-types 會和 DOM 型別衝突
declare module 'cloudflare:workers' {
  export class DurableObject<Env = unknown> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}

interface DurableObjectState {
  waitUntil(task: Promise<unknown>): void;
  storage: {
    sql: {
      exec<Row = Record<string, unknown>>(query: string, ...bindings: (string | number)[]): { toArray(): Row[] };
    };
  };
}
