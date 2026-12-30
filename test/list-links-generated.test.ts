/**
 * list_links against get_links on generated brains.
 *
 * 1. Protects: whatever the mix of sources, visibility, readers, folder rules,
 *    link types, dates and authors, and whatever changes between two readings,
 *    list_links returns exactly the edges get_links returns page by page to the
 *    same caller, and a listing that is being read while the brain changes never
 *    returns an edge from a later page that its reader could no longer get.
 * 2. Fails when: the two reads decide visibility differently in any case the
 *    hand-written fixture of test/list-links.test.ts does not think of.
 * 3. Existing coverage: that file, with named cases.
 * 4. Every brain comes from a seed, named in the failure. LIST_LINKS_SEEDS=first-last
 *    runs others (default 1-3).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BrainEngine } from '../src/core/engine.ts';
import { PGLiteEngine } from '../src/core/pglite-engine.ts';
import { runAccess } from '../src/commands/access.ts';
import { setMemberLabelledOnly } from '../src/core/access/labelled-only.ts';
import { importFromContent } from '../src/core/import-file.ts';
import { mintLegacyToken } from '../src/core/token-mint.ts';
import { parseRescopeTokenArgs, rescopeLegacyToken } from '../src/core/grants/legacy-token.ts';
import { dispatchToolCall } from '../src/mcp/dispatch.ts';
import { __resetPrivateVisibilityCacheForTests } from '../src/core/search/private-visibility.ts';
import { edgeKey, linkReads, type Caller } from './helpers/link-listing.ts';
import { testBackends } from './helpers/test-backends.ts';
import { isolatedPersistencePostgres } from './helpers/persistence-postgres.ts';
import { readsUnscopedOnPurpose } from './helpers/reads-unscoped.ts';

const [FIRST, LAST] = (process.env.LIST_LINKS_SEEDS ?? '1-3').split('-').map(Number);
const SEEDS = Array.from({ length: LAST - FIRST + 1 }, (_, i) => FIRST + i);
const CHANGES = 8;

/** Deterministic random numbers (mulberry32). */
function randomOf(seed: number) {
  let s = seed * 0x9e3779b1;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
  const below = (n: number) => next() % n;
  return { below, chance: (percent: number) => below(100) < percent, pick: <T>(from: readonly T[]): T => from[below(from.length)] };
}

for (const kind of testBackends()) {
  describe(`list_links equals get_links on generated brains (${kind})`, () => {
    let engine: BrainEngine;
    let close: () => Promise<void>;
    const reads = linkReads(() => engine);

    beforeAll(async () => {
      if (kind === 'postgres') ({ engine, close } = await isolatedPersistencePostgres(process.env.DATABASE_URL!));
      else { engine = new PGLiteEngine(); await engine.connect({ engine: 'pglite' } as never); await engine.initSchema(); close = () => engine.disconnect(); }
    }, 240_000);
    afterAll(async () => { await close?.(); }, 60_000);

    test.each(SEEDS)('seed %d', async (seed) => {
      const r = randomOf(seed);
      const sources = ['a', 'b', 'c'].slice(0, 1 + r.below(3)).map(s => `gen${seed}-${s}`);
      const members = ['ann', 'ben', 'cat'].map(m => `${m}-example-${seed}`);
      const group = `team-${seed}`;
      const day = () => `${2018 + r.below(12)}-0${1 + r.below(9)}-1${r.below(10)}`;
      const front = () => [
        r.chance(20) ? `visibility: ${r.pick(['private', 'world', 'team'])}` : '',
        r.chance(35) ? `readable_by: ${r.pick([`[${r.pick(members)}]`, `[group:${group}]`, `[${members[0]}, group:${group}]`, '[not valid]', '[]', r.pick(members)])}` : '',
        r.chance(5) ? 'pinned_question: true' : '',
      ].filter(Boolean).join('\n');
      const put = async (sourceId: string, slug: string) => {
        const f = front();
        await importFromContent(engine, slug, `---\ntype: ${r.pick(['note', 'person', 'company'])}\ntitle: ${slug}\n${f ? `${f}\n` : ''}---\n# ${slug}\n\nGenerated ${r.below(1e6)}.`, { sourceId, noEmbed: true });
      };
      const pages = () => engine.executeRaw<{ id: number; slug: string; source_id: string; deleted: boolean }>(
        'SELECT id, slug, source_id, deleted_at IS NOT NULL AS deleted FROM pages WHERE source_id LIKE $1 ORDER BY id', [`gen${seed}-%`]);

      for (const id of sources) await engine.executeRaw(`INSERT INTO sources (id, name, config) VALUES ($1, $1, $2::text::jsonb)`, [id, JSON.stringify({ federated: r.chance(70) })]);
      for (const id of members) await engine.executeRaw('INSERT INTO access_members (id) VALUES ($1)', [id]);
      await engine.executeRaw('INSERT INTO access_groups (id) VALUES ($1)', [group]);
      await engine.executeRaw('INSERT INTO access_group_members (group_id, member_id) VALUES ($1, $2)', [group, members[1]]);
      for (const sourceId of sources) for (let i = 0, n = 6 + r.below(8); i < n; i++) await put(sourceId, `${r.pick(['notes', 'hr', 'people'])}/p${i}`);

      const link = async (onlyFrom?: number) => {
        const all = await pages();
        const from = onlyFrom ?? r.pick(all).id;
        await engine.executeRaw(`INSERT INTO links (from_page_id, to_page_id, link_type, context, link_source, origin_page_id) VALUES ($1, $2, $3, 'CTX-EDGE', $4, $5) ON CONFLICT DO NOTHING`,
          [from, r.pick(all).id, r.pick(['mentions', 'related', 'cites', 'amends', 'works_at', '']), r.pick(['manual', 'markdown', 'frontmatter', null]), r.chance(40) ? null : r.pick(all).id]);
      };
      /** A relationship with dates: past, present or not begun yet. Pages the writer refuses are fine. */
      const dated = async () => {
        const sourceId = r.pick(sources);
        const here = (await pages()).filter(p => p.source_id === sourceId && !p.deleted);
        if (here.length < 2) return;
        const [from, until] = [day(), day()].sort();
        await dispatchToolCall(engine, 'add_link', { from: r.pick(here).slug, to: r.pick(here).slug, link_type: r.pick(['works_at', 'invested_in', 'founded']), valid_from: from, ...(r.chance(50) && from !== until ? { valid_until: until } : {}) }, { remote: false, sourceId });
      };
      for (const p of await pages()) for (let i = r.below(6); i > 0; i--) await link(p.id);
      for (let i = 0; i < 8; i++) await dated();

      const callers: Record<string, Caller> = {
        'local, one source': async () => ({ remote: false, sourceId: sources[0] }),
        'local, federated': async () => ({ remote: false, sourceId: sources[0], localFederatedSourceIds: sources }),
        stdio: async () => ({ remote: true, transport: 'stdio', sourceId: sources.at(-1), takesHoldersAllowList: ['world'] }),
      };
      for (let i = 0; i < 5; i++) {
        const name = `gen-${seed}-${i}`;
        const grant = sources.filter(() => r.chance(60));
        const minted = await mintLegacyToken(engine, { name, scopes: ['read'], takesHolders: ['world'], sourceGrant: grant.length ? grant : [sources[0]] });
        const member = i < 3 ? members[i] : undefined;
        if (member) await engine.executeRaw('UPDATE access_tokens SET member_id = $2 WHERE id = $1::uuid', [minted.id, member]);
        else await readsUnscopedOnPurpose(engine, minted.id);
        if (r.chance(30)) await rescopeLegacyToken(engine, parseRescopeTokenArgs([name, '--private-pages', 'granted-sources']));
        callers[`token ${i}${member ? ` (${member})` : ''}`] = reads.tokenCaller(() => minted.token, sources[0]);
      }

      let edges = 0;
      const compare = async (after: string) => {
        __resetPrivateVisibilityCacheForTests();
        for (const [caller, as] of Object.entries(callers)) {
          const expected = await reads.pageByPage(as, `gen${seed}-%`);
          const listed = (await reads.all(as, 'list_links', { limit: r.pick([1 + r.below(9), 500]) })).map(edgeKey).sort();
          expect({ seed, after, caller, edges: listed }).toEqual({ seed, after, caller, edges: expected });
          edges += listed.length;
        }
      };

      const access = async (args: string[]) => {
        const log = console.log;
        console.log = () => {};
        try { await runAccess(engine, args); } finally { console.log = log; }
      };
      const live = async () => r.pick((await pages()).filter(p => !p.deleted));
      let renamed = 0;
      const changes: Record<string, () => Promise<unknown>> = {
        'a deleted page': async () => { const p = await live(); return engine.softDeletePage(p.slug, { sourceId: p.source_id }); },
        'a restored page': async () => { const p = (await pages()).find(x => x.deleted); return p && engine.restorePage(p.slug, { sourceId: p.source_id }); },
        'a renamed page': async () => { const p = await live(); return engine.updateSlug(p.slug, `hr/renamed-${renamed++}`, { sourceId: p.source_id }); },
        'a page with new readers': async () => { const p = await live(); return put(p.source_id, p.slug); },
        'a new page': async () => { const s = r.pick(sources); const slug = `notes/new-${r.below(1e6)}`; await put(s, slug); for (let i = 0; i < 3; i++) await link(); },
        'a new link': () => link(),
        'a dated relationship': dated,
        'a removed link': () => engine.executeRaw('DELETE FROM links WHERE id = (SELECT l.id FROM links l JOIN pages p ON p.id = l.from_page_id WHERE p.source_id LIKE $1 ORDER BY l.id OFFSET $2 LIMIT 1)', [`gen${seed}-%`, r.below(10)]),
        // One rule id per folder: adding it again changes its readers (a second rule for a folder is refused).
        'a folder rule': () => { const folder = r.pick(['hr', 'people']); return access(['rule', 'add', '--source', r.pick(sources), '--prefix', `${folder}/`, '--readers', r.pick([...members, `group:${group}`]), '--id', `rule-${folder}`, '--yes']); },
        'a changed group': async () => { await engine.executeRaw('DELETE FROM access_group_members WHERE group_id = $1', [group]); await engine.executeRaw('INSERT INTO access_group_members (group_id, member_id) VALUES ($1, $2)', [group, r.pick(members)]); },
        'a member limited to labelled pages': () => setMemberLabelledOnly(engine, r.pick(members), r.chance(50), { remote: false }),
        'an archived source': () => engine.executeRaw('UPDATE sources SET archived = NOT COALESCE(archived, false) WHERE id = $1', [sources.at(-1)]),
      };

      await compare('the start');
      for (let i = 0; i < CHANGES; i++) {
        const name = r.pick(Object.keys(changes));
        await changes[name]();
        await compare(`${name} (change ${i + 1})`);
      }

      // The brain changes while one listing is being read: what stays readable comes exactly as often as before,
      // and nothing after the change is an edge its reader can no longer get.
      for (const [caller, as] of Object.entries(callers)) {
        const before = await reads.pageByPage(as, `gen${seed}-%`);
        if (before.length < 4) continue;
        const name = r.pick(['a deleted page', 'a page with new readers', 'a renamed page', 'a removed link', 'a folder rule', 'a changed group']);
        let changed = 0;
        const rows = await reads.all(as, 'list_links', { limit: Math.floor(before.length / 2) }, async () => { if (changed++ === 0) await changes[name](); });
        const after = await reads.pageByPage(as, `gen${seed}-%`);
        const got = rows.map(edgeKey);
        const cut = Math.floor(before.length / 2);
        const where = { seed, caller, while: name };
        expect({ ...where, foreign: got.slice(0, cut).filter(k => !before.includes(k)) }).toEqual({ ...where, foreign: [] });
        expect({ ...where, leaked: got.slice(cut).filter(k => !after.includes(k)) }).toEqual({ ...where, leaked: [] });
        expect({ ...where, lost: before.filter(k => after.includes(k) && !got.includes(k)) }).toEqual({ ...where, lost: [] });
      }
      expect(edges).toBeGreaterThan(100);
    }, 240_000);
  });
}
