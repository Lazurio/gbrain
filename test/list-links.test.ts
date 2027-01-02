/**
 * list_links: every edge of the graph in one listing, for the caller that asks.
 *
 * 1. Protects: for every kind of caller, list_links returns exactly the edges
 *    get_links returns when that caller asks for each page in turn: no private,
 *    restricted, deleted, foreign-source or former edge, whether the hidden page
 *    is the edge's from page, its to page or the page that authored it.
 * 2. Fails when: list_links reads under another policy than get_links, a cut
 *    listing skips or repeats an edge, or a changed visibility, a deletion, a
 *    rename or a former relationship reaches one of the two and not the other.
 *    Random brains and random changes: test/list-links-generated.test.ts.
 * 3. Existing coverage pins get_links alone: private-visibility, member-read-access,
 *    link-origin-scope, federated-link-reads-5827, link-temporal-reads.
 * 4. Real seams: tokens minted by the token service, dispatched through MCP
 *    dispatch as serve-http-mcp does. Edges with a foreign or hidden origin
 *    have no writer, so the random edges are inserted with SQL.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BrainEngine } from '../src/core/engine.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { importFromContent } from '../src/core/import-file.ts';
import { mintLegacyToken } from '../src/core/token-mint.ts';
import { parseRescopeTokenArgs, rescopeLegacyToken } from '../src/core/grants/legacy-token.ts';
import { dispatchToolCall } from '../src/mcp/dispatch.ts';
import { __resetPrivateVisibilityCacheForTests } from '../src/core/search/private-visibility.ts';
import { ENTITY_IDENTITY_UNION_CONFIG_KEY, linkEntityIdentity } from '../src/core/entity-identity.ts';
import { edgeKey as key, linkReads, type Caller, type Row } from './helpers/link-listing.ts';
import { testBackends } from './helpers/test-backends.ts';
import { isolatedPersistencePostgres } from './helpers/persistence-postgres.ts';
import { readsUnscopedOnPurpose } from './helpers/reads-unscoped.ts';
import { withEnv } from './helpers/with-env.ts';

const A = 'll-a';
const B = 'll-b';

/** Page kinds, each in both sources under the same slug. */
const KINDS: Record<string, string> = {
  open: '', private: 'visibility: private\n', alice: 'readable_by: [alice-example]\n', team: 'readable_by: [group:team-a]\n',
  odd: 'readable_by: [alice-example, not valid]\n', quiet: 'readable_by: [alice-example]\nvisibility: private\n', deleted: '',
};
const slugs = Object.keys(KINDS).flatMap(kind => [0, 1].map(i => `notes/${kind}-${i}`));

/** Deterministic random numbers, so a failure repeats. */
function randomOf(seed: number) {
  let s = seed;
  return (n: number) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; };
}

for (const kind of testBackends()) {
  describe(`list_links reads what get_links reads (${kind})`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    const tokens: Record<string, string> = {};
    const MEMBERS = ['alice', 'bob', 'unbound', 'both', 'alice-both', 'granted'] as const;
    const callers: Record<string, Caller> = {
      'local, one source': async () => ({ remote: false, sourceId: A }),
      'local, federated': async () => ({ remote: false, sourceId: A, localFederatedSourceIds: [A, B] }),
      'stdio, one source': async () => ({ remote: true, transport: 'stdio', sourceId: A, takesHoldersAllowList: ['world'] }),
      ...Object.fromEntries(MEMBERS.map(who => [`token ${who}`, linkReads(() => engine).tokenCaller(() => tokens[who], A)])),
    };

    const reads = linkReads(() => engine);
    const call = (caller: string, op: string, args: Row) => reads.call(callers[caller], op, args);
    const all = (caller: string, op: string, args: Row) => reads.all(callers[caller], op, args);
    const pageByPage = (caller: string) => reads.pageByPage(callers[caller]);

    /** Compares both reads for every caller; returns how many edges each caller sees. */
    async function compare(limit?: number): Promise<Record<string, number>> {
      const seen: Record<string, number> = {};
      for (const caller of Object.keys(callers)) {
        const expected = await pageByPage(caller);
        const listed = (await all(caller, 'list_links', limit === undefined ? {} : { limit })).map(key).sort();
        expect({ caller, edges: listed }).toEqual({ caller, edges: expected });
        seen[caller] = listed.length;
      }
      return seen;
    }

    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
      __resetPrivateVisibilityCacheForTests();
      for (const id of [A, B]) await engine.executeRaw(`INSERT INTO sources (id, name, config) VALUES ($1, $1, '{"federated": true}'::jsonb) ON CONFLICT (id) DO NOTHING`, [id]);
      for (const sourceId of [A, B]) for (const slug of slugs) {
        const front = KINDS[slug.slice('notes/'.length, -2)];
        await importFromContent(engine, slug, `---\ntype: note\ntitle: ${slug}\n${front}---\n# ${slug}\n\nSynthetic page ${slug} of ${sourceId}.`, { sourceId, noEmbed: true });
      }
      // Every page links to random pages of both sources; two of three edges name a random page as their author.
      const pages = await engine.executeRaw<{ id: number }>('SELECT id FROM pages WHERE source_id = ANY($1::text[]) ORDER BY source_id, slug', [[A, B]]);
      const random = randomOf(7);
      const pick = () => pages[random(pages.length)].id;
      for (const { id } of pages) for (let i = 0; i < 9; i++) {
        await engine.executeRaw(`INSERT INTO links (from_page_id, to_page_id, link_type, context, link_source, origin_page_id) VALUES ($1, $2, $3, 'CTX-EDGE', $4, $5) ON CONFLICT DO NOTHING`,
          [id, pick(), ['mentions', 'related', 'cites'][random(3)], ['manual', 'markdown', null][random(3)], random(3) === 0 ? null : pick()]);
      }
      for (const sourceId of [A, B]) {
        for (const [from, to, until] of [['notes/open-0', 'notes/open-1', '2020-01-01'], ['notes/open-1', 'notes/open-0', undefined]] as const) {
          const out = await dispatchToolCall(engine, 'add_link', { from, to, link_type: 'works_at', valid_from: '2019-01-01', ...(until ? { valid_until: until } : {}) }, { remote: false, sourceId });
          if (out.isError) throw new Error(out.content[0].text);
        }
        await engine.addLink('notes/open-1', 'notes/open-0', 'CTX-EDGE', 'mentions', 'manual', undefined, undefined, { fromSourceId: sourceId, toSourceId: sourceId });
        await engine.executeRaw(`UPDATE pages SET deleted_at = now() WHERE source_id = $1 AND slug LIKE 'notes/deleted-%'`, [sourceId]);
      }
      for (const id of ['alice-example', 'bob-example']) await engine.executeRaw('INSERT INTO access_members (id) VALUES ($1)', [id]);
      await engine.executeRaw("INSERT INTO access_groups (id) VALUES ('team-a')");
      await engine.executeRaw("INSERT INTO access_group_members (group_id, member_id) VALUES ('team-a', 'bob-example')");
      const mint = async (name: string, sourceGrant: string[], member?: string) => {
        const minted = await mintLegacyToken(engine, { name, scopes: ['read'], takesHolders: ['world'], sourceGrant });
        tokens[name] = minted.token;
        if (member) await engine.executeRaw('UPDATE access_tokens SET member_id = $2 WHERE id = $1::uuid', [minted.id, member]);
        else await readsUnscopedOnPurpose(engine, minted.id);
      };
      await mint('alice', [A], 'alice-example');
      await mint('bob', [A], 'bob-example');
      await mint('unbound', [A]);
      await mint('both', [A, B]);
      await mint('alice-both', [A, B], 'alice-example');
      await mint('granted', [A]);
      await rescopeLegacyToken(engine, parseRescopeTokenArgs(['granted', '--private-pages', 'granted-sources']));
    }, 240_000);
    afterAll(async () => { await close?.(); }, 60_000);

    test('the same edges for every caller, in one page and in many', async () => {
      const seen = await compare();
      expect(await compare(3)).toEqual(seen);
      // The fixture tells the callers apart, so an equal answer is not an empty or an unfiltered one.
      const [{ n }] = await engine.executeRaw<{ n: number }>('SELECT count(*)::int AS n FROM links');
      const of = (who: string) => seen[`token ${who}`];
      expect(of('unbound')).toBeGreaterThan(0);
      expect(of('alice')).toBeGreaterThan(of('unbound'));
      expect(of('bob')).toBeGreaterThan(of('unbound'));
      expect(of('granted')).toBeGreaterThan(of('unbound'));
      expect(of('both')).toBeGreaterThan(of('unbound'));
      expect(of('alice-both')).toBeGreaterThan(of('both'));
      expect(seen['local, federated']).toBeGreaterThan(of('alice-both'));
      expect(seen['local, federated']).toBeLessThan(n);
    }, 240_000);

    test('no hidden page is named, as an endpoint or in the raw answer', async () => {
      const text = JSON.stringify(await all('token unbound', 'list_links', { limit: 5 }));
      for (const hidden of ['private-', 'alice-', 'team-', 'odd-', 'quiet-', 'deleted-', B, 'CTX-EDGE', 'origin']) expect(text).not.toContain(hidden);
      const bob = JSON.stringify(await all('token bob', 'list_links', {}));
      expect(bob).toContain('notes/team-');
      expect(bob).not.toContain('notes/alice-');
    });

    test('former relationships stay out; with the policy off both reads show them', async () => {
      const worksAt = async () => (await all('token unbound', 'list_links', {})).filter(r => r.link_type === 'works_at').map(r => `${r.from_slug} ${r.to_slug}`);
      expect(await worksAt()).toEqual(['notes/open-1 notes/open-0']);
      await engine.setConfig('graph.edge_validity', 'off');
      try {
        expect((await worksAt()).sort()).toEqual(['notes/open-0 notes/open-1', 'notes/open-1 notes/open-0']);
        await compare();
      } finally { await engine.setConfig('graph.edge_validity', 'on'); }
    }, 240_000);

    test('an operator switch that shows private pages moves both reads alike', async () => {
      await withEnv({ GBRAIN_REMOTE_PRIVATE_PAGES: '1' }, async () => { await compare(); });
    }, 240_000);

    test('a cursor of another listing or reader scope is refused', async () => {
      const own = (await call('token unbound', 'list_links', { limit: 1 })).rows![0].next_cursor;
      const single = (await call('token unbound', 'get_links', { slug: 'notes/open-1', limit: 1 })).rows![0].next_cursor;
      expect(own).toBeString();
      expect(single).toBeString();
      expect((await call('token unbound', 'list_links', { cursor: single })).error).toBe('link_cursor_invalid');
      expect((await call('token unbound', 'get_links', { slug: 'notes/open-1', cursor: own })).error).toBe('link_cursor_invalid');
      expect((await call('token both', 'list_links', { cursor: own })).error).toBe('link_cursor_invalid');
      expect((await call('token unbound', 'list_links', { limit: 5001 })).error).toBe('invalid_params');
    });

    test('identity union: the same edges, each under its own page', async () => {
      await engine.setConfig(ENTITY_IDENTITY_UNION_CONFIG_KEY, 'true');
      try {
        for (const slug of ['notes/open-0', 'notes/open-1']) await linkEntityIdentity(engine, { entityId: 'thing/open', slug, sourceId: A });
        const listed = (await all('token unbound', 'list_links', {})).map(key);
        const one = (await all('token unbound', 'get_links', { slug: 'notes/open-0' })).map(key);
        expect(one.some(k => k.startsWith('["notes/open-1"'))).toBe(true); // get_links repeats the co-member's edges
        expect([...new Set(listed)].sort()).toEqual([...new Set(await pageByPage('token unbound'))].sort());
      } finally { await engine.setConfig(ENTITY_IDENTITY_UNION_CONFIG_KEY, 'false'); }
    }, 120_000);

    test('thousands of hidden links in a row neither end nor shorten a page', async () => {
      const before = (await all('token unbound', 'list_links', {})).map(key).sort();
      // More links than one read looks at, all from a private page, and one open link after them.
      await engine.executeRaw(`INSERT INTO links (from_page_id, to_page_id, link_type, context, link_source)
        SELECT f.id, t.id, 'hidden-' || i, '', 'manual' FROM generate_series(1, 5200) i
          JOIN pages f ON f.source_id = $1 AND f.slug = 'notes/private-0' JOIN pages t ON t.source_id = $1 AND t.slug = 'notes/open-0'`, [A]);
      await engine.addLink('notes/open-0', 'notes/open-1', '', 'after-hidden', 'manual', undefined, undefined, { fromSourceId: A, toSourceId: A });
      try {
        const page = (await call('token unbound', 'list_links', { limit: before.length + 1 })).rows!;
        expect(page).toHaveLength(before.length + 1);
        expect(page.at(-1)).toMatchObject({ from_slug: 'notes/open-0', link_type: 'after-hidden' });
        expect(page.at(-1)!.truncated).toBeUndefined();
        const one = (await call('token unbound', 'list_links', { limit: before.length })).rows!;
        expect(one.map(key).sort()).toEqual(before);
        expect(one.at(-1)!.truncated).toBe(true);
        const local = await all('local, one source', 'list_links', { limit: 5000 });
        expect(local.filter(r => String(r.link_type).startsWith('hidden-'))).toHaveLength(5200);
        expect(new Set(local.map(key)).size).toBeGreaterThan(5200);
      } finally { await engine.executeRaw(`DELETE FROM links WHERE link_type LIKE 'hidden-%' OR link_type = 'after-hidden'`); }
    }, 120_000);

    // Last: it changes the fixture.
    test('a page made private, restricted, deleted, restored or renamed between two readings', async () => {
      const before = await compare();
      const put = (slug: string, front: string) => importFromContent(engine, slug, `---\ntype: note\ntitle: ${slug}\n${front}---\n# ${slug}\n\nChanged.`, { sourceId: A, noEmbed: true });
      const links = async () => JSON.stringify(await all('token unbound', 'list_links', {}));
      expect(await links()).toContain('notes/open-0');
      await put('notes/open-0', 'visibility: private\n');
      expect(await links()).not.toContain('notes/open-0');
      expect((await compare())['token unbound']).toBeLessThan(before['token unbound']);
      await put('notes/open-0', 'readable_by: [alice-example]\n');
      expect(await links()).not.toContain('notes/open-0');
      await compare();
      await engine.executeRaw(`UPDATE pages SET deleted_at = now() WHERE source_id = $1 AND slug = 'notes/open-1'`, [A]);
      await engine.executeRaw(`UPDATE pages SET deleted_at = NULL WHERE source_id = $1 AND slug = 'notes/deleted-0'`, [A]);
      await engine.executeRaw(`UPDATE pages SET slug = 'notes/renamed' WHERE source_id = $1 AND slug = 'notes/deleted-1'`, [A]);
      await engine.executeRaw(`UPDATE pages SET deleted_at = NULL WHERE source_id = $1 AND slug = 'notes/renamed'`, [A]);
      await compare(4);
      const after = await links();
      expect(after).not.toContain('notes/open-1');
      expect(after).toContain('notes/renamed');
    }, 240_000);
  });
}
