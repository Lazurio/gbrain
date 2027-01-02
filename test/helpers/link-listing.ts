/** Reads the links of a brain twice, as list_links and as get_links page by page, for one caller; shared by the list-links tests. */
import type { BrainEngine } from '../../src/core/engine.ts';
import { GBrainOAuthProvider } from '../../src/core/oauth-provider.ts';
import { sqlQueryForEngine } from '../../src/core/sql-query.ts';
import { noGrantFederatedScope } from '../../src/core/source-resolver.ts';
import { dispatchToolCall } from '../../src/mcp/dispatch.ts';
import type { AuthInfo } from '../../src/core/ops/contract.ts';

export type Row = Record<string, unknown>;
export type Caller = () => Promise<Record<string, unknown>>;
const FIELDS = ['from_slug', 'from_source_id', 'to_slug', 'to_source_id', 'link_type', 'link_source'] as const;
/** What identifies an edge in both reads. */
export const edgeKey = (r: Row) => JSON.stringify(FIELDS.map(f => r[f] ?? null));

export function linkReads(engine: () => BrainEngine) {
  /** A caller over HTTP with a token, as serve-http-mcp dispatches it. */
  const tokenCaller = (token: () => string, fallbackSource: string): Caller => async () => {
    const provider = new GBrainOAuthProvider({ sql: sqlQueryForEngine(engine()), transaction: fn => engine().transaction(tx => fn(sqlQueryForEngine(tx))) });
    const auth = await provider.verifyAccessToken(token()) as unknown as AuthInfo;
    const sourceId = auth.sourceId ?? fallbackSource;
    const federated = await noGrantFederatedScope(engine(), auth.hasSourceGrant, sourceId);
    return { remote: true, transport: 'http', auth, sourceId, takesHoldersAllowList: auth.takesHoldersAllowList ?? ['world'], ...(federated ? { localFederatedSourceIds: federated } : {}) };
  };

  async function call(caller: Caller, op: string, args: Row): Promise<{ rows?: Row[]; error?: string }> {
    const out = await dispatchToolCall(engine(), op, args, await caller() as never);
    const value = JSON.parse(out.content[0].text);
    return out.isError ? { error: String(value.error?.code ?? value.code ?? value.error) } : { rows: value as Row[] };
  }

  /** Every row of a listing, following its cursor; `between` runs after each page that is not the last. */
  async function all(caller: Caller, op: string, args: Row, between?: () => Promise<void>): Promise<Row[]> {
    const rows: Row[] = [];
    for (let cursor: unknown; ;) {
      const page = await call(caller, op, { ...args, ...(cursor ? { cursor } : {}) });
      if (page.error === 'page_not_found') return rows;
      if (!page.rows) throw new Error(`${op}: ${page.error}`);
      rows.push(...page.rows);
      const last = page.rows.at(-1);
      if (last?.truncated !== true) return rows;
      cursor = last.next_cursor;
      await between?.();
    }
  }

  /** The edges a caller reads page by page: get_links for every slug in the database, readable or not. */
  async function pageByPage(caller: Caller, like = '%'): Promise<string[]> {
    const every = await engine().executeRaw<{ slug: string }>('SELECT DISTINCT slug FROM pages WHERE source_id LIKE $1', [like]);
    const out: string[] = [];
    for (const { slug } of every) out.push(...(await all(caller, 'get_links', { slug })).map(edgeKey));
    return out.sort();
  }
  return { tokenCaller, call, all, pageByPage };
}
