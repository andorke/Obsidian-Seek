import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import type { App, TFile } from 'obsidian';
import { DEFAULT_SETTINGS, type ScoredChunk } from './types';
import { FakeVault, fakeEmbedder } from './test-harness/scenario';
import { IndexStore } from './index-store';
import { SearchOrchestrator } from './search';
import { pluginIdentity } from './identity';
import { EMBEDDING_DIM } from './embedder';
import { isCurrentWikiHit, searchWikiHits, type WikiSearchDeps } from './wikilink-search';

function mockIndex() {
    const paths = [
        'Источник.md',
        'Hidden/Секрет.md',
        'Absent.md',
        'База.base',
        'Gone.md',
        'Старый.md',
        'Без вектора.md',
        'Без тела.md',
        'Сломан.md',
        'Только слова.md',
        'Планы/Старт.md',
        'Планы/Старт.md',
        'Архив/Ритм.md',
    ];
    const entries = paths.map(
        (note_path, i) =>
            ({
                note_path,
                title: 'Не показывать заголовок фрагмента',
                chunk_id: String(i),
                lexicalOnly: i === 9,
                rank_chunk_id: i === 10 ? 'ranked' : undefined,
            }) as ScoredChunk,
    );
    const file = (p: string) =>
        p === 'Absent.md'
            ? null
            : ({
                  path: p,
                  basename: p.split('/').pop()!.slice(0, -3),
                  extension: p.split('.').pop(),
                  stat: { mtime: 1 },
              } as TFile);
    const search = vi.fn(async () => ({ results: entries }));
    const meta = { ...pluginIdentity(), embeddingDim: EMBEDDING_DIM };
    const store = {
        getMeta: vi.fn(async () => meta),
        getFileRecord: vi.fn(async (p: string) =>
            p === 'Gone.md'
                ? undefined
                : {
                      note_path: p,
                      embedFailedChunks: 0,
                      chunk_ids: p === 'Планы/Старт.md' ? ['ranked', '11'] : [String(paths.indexOf(p))],
                  },
        ),
        getTiersByIds: vi.fn(async (ids: string[]) =>
            ids.map((id) =>
                id === '6' || id === '7'
                    ? null
                    : {
                          chunk: { chunk_id: id, note_path: paths[id === 'ranked' ? 10 : Number(id)] },
                          sign: new Uint8Array(EMBEDDING_DIM / 8),
                          q: { q: new Int8Array(id === '8' ? 1 : EMBEDDING_DIM).fill(1), s: 0.01 },
                      },
            ),
        ),
    };
    const deps = {
        app: {
            vault: { getFileByPath: file },
            metadataCache: { isUserIgnored: (p: string) => p.startsWith('Hidden/') },
        },
        settings: { ...DEFAULT_SETTINGS, honorIgnoredFolders: true },
        store,
        indexAvailable: () => true,
        orchestrator: {
            search,
            isWriting: () => false,
            currentGeneration: () => 1,
            classifyLiveFile: async (f: TFile) => (f.path === 'Старый.md' ? 'dirty' : 'clean'),
        },
    } as unknown as WikiSearchDeps;
    return { deps, search, store, entries, paths, meta };
}

describe('indexed wikilinks', () => {
    it('keeps current verified Markdown targets in Seek order, not fragments or the source', async () => {
        const { deps, search, store } = mockIndex();
        const hits = await searchWikiHits('перестать откладывать', 'Источник.md', deps);
        expect(search).toHaveBeenCalledWith('перестать откладывать', 12, { purpose: 'wikilink' });
        expect(hits.map((h) => h.path)).toEqual(['Планы/Старт.md', 'Архив/Ритм.md']);
        expect(hits[0]).toMatchObject({ basename: 'Старт', chunkId: 'ranked', generation: 1 });
        expect(store.getTiersByIds).toHaveBeenCalledTimes(1);
        expect(await isCurrentWikiHit(hits[0], deps)).toBe(true);
        store.getFileRecord.mockResolvedValue(undefined);
        expect(await isCurrentWikiHit(hits[0], deps)).toBe(false);
    });
    it('rejects a stale generation, a mismatched chunk owner and a zero vector', async () => {
        const { deps, store } = mockIndex();
        const h = { path: 'Архив/Ритм.md', basename: 'Ритм', generation: 1, chunkId: '12' };
        expect(await isCurrentWikiHit({ ...h, generation: 0 }, deps)).toBe(false);
        const [tier] = await store.getTiersByIds(['12']);
        store.getTiersByIds.mockResolvedValueOnce([
            { ...tier!, chunk: { ...tier!.chunk, note_path: 'Другое.md' } },
        ]);
        expect(await isCurrentWikiHit(h, deps)).toBe(false);
        tier!.q.q.fill(0);
        store.getTiersByIds.mockResolvedValueOnce([tier]);
        expect(await isCurrentWikiHit(h, deps)).toBe(false);
    });
    it.each(['boot', 'write', 'model', 'revision', 'chunker', 'override'])(
        'blocks search and insertion on incompatible index (%s)',
        async (kind) => {
            const { deps, search, meta } = mockIndex();
            if (kind === 'boot') deps.indexAvailable = () => false;
            if (kind === 'write') deps.orchestrator.isWriting = () => true;
            if (kind === 'model') meta.modelId = 'previous-model';
            if (kind === 'revision') meta.revision = 'previous-revision';
            if (kind === 'chunker') meta.chunkerVersion--;
            if (kind === 'override') deps.settings.modelRepoOverride = 'local/different-encoder';
            const h = { path: 'Архив/Ритм.md', basename: 'Ритм', generation: 1, chunkId: '12' };
            expect(await isCurrentWikiHit(h, deps)).toBe(false);
            await expect(searchWikiHits('поиск', 'Источник.md', deps)).rejects.toThrow('Индекс Seek');
            expect(search).not.toHaveBeenCalled();
        },
    );
    it('skips partial files even when their highest ranked chunk is valid', async () => {
        const { store, deps } = mockIndex();
        const h = { path: 'Архив/Ритм.md', basename: 'Ритм', generation: 1, chunkId: '12' };
        store.getFileRecord.mockResolvedValue({ note_path: h.path, chunk_ids: ['12'], embedFailedChunks: 1 });
        expect(await isCurrentWikiHit(h, deps)).toBe(false);
        expect(await searchWikiHits('поиск', 'Источник.md', deps)).toEqual([]);
    });
    it('does not offer paths that cannot be inserted as wikilinks', async () => {
        const { entries, paths, deps } = mockIndex();
        paths[12] = entries[12].note_path = 'Архив/План #1.md';
        const hits = await searchWikiHits('запрос', 'Источник.md', deps);
        expect(hits.map((h) => h.path)).toEqual(['Планы/Старт.md']);
    });
    it('bounds the result and leaves regular search diagnostics intact', async () => {
        const vault = new FakeVault();
        for (let i = 0; i < 6; i++) vault.write('Note' + i + '.md', 'Interesting projects and first steps ' + i, 1);
        const app = {
            vault,
            metadataCache: { isUserIgnored: () => false, getFileCache: () => null },
        } as unknown as App;
        app.vault.getFileByPath = (p) => {
            const f = vault.getAbstractFileByPath(p);
            if (f) f.basename = p.slice(0, -3);
            return f;
        };
        const settings = { ...DEFAULT_SETTINGS, sidecarEnabled: false };
        const store = new IndexStore();
        await store.open('wikilinks', 'seek-test');
        const logger = { append: vi.fn(), appendError: vi.fn() };
        const orchestrator = new SearchOrchestrator(
            app,
            store,
            Object.assign(fakeEmbedder(), { modelId: pluginIdentity().modelId }),
            logger as never,
            settings,
        );
        try {
            const empty = await orchestrator.search('private', 12, { purpose: 'wikilink' });
            expect(empty.entry.searchId).not.toContain('private');
            expect(logger.append).not.toHaveBeenCalled();
            await orchestrator.reindexAll();
            logger.append.mockClear();
            const hits = await searchWikiHits('first steps', 'Source.md', {
                app,
                settings,
                store,
                orchestrator,
                indexAvailable: () => true,
            });
            expect(hits).toHaveLength(4);
            expect((await orchestrator.search('path:Note', 12, { purpose: 'wikilink' })).results).toEqual([]);
            expect(logger.append).not.toHaveBeenCalled();
            await orchestrator.search('first steps');
            expect(logger.append).toHaveBeenCalledOnce();
        } finally {
            orchestrator.dispose();
            store.close();
        }
    });
});
