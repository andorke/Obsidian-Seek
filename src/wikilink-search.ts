import type { App } from 'obsidian';
import { EMBEDDING_DIM } from './embedder';
import type { IndexStore } from './index-store';
import { shouldIndexPath, type SearchOrchestrator } from './search';
import type { SeekSettings } from './types';

export interface WikiHit {
    path: string;
    basename: string;
    chunkId: string;
    generation: number;
}

export interface WikiSearchDeps {
    app: App;
    settings: SeekSettings;
    store: IndexStore;
    orchestrator: SearchOrchestrator;
}

async function verified(hits: WikiHit[], deps: WikiSearchDeps): Promise<WikiHit[]> {
    const {app, store, settings, orchestrator} = deps;
    if (!hits.length || hits[0].generation !== orchestrator.currentGeneration()) return [];
    const [tiers, files] = await Promise.all([
        store.getTiersByIds(hits.map(hit => hit.chunkId)),
        Promise.all(hits.map(async hit => {
            const file = app.vault.getFileByPath(hit.path);
            if (!file || file.extension !== 'md' || !shouldIndexPath(app, settings, file.path)) return null;
            const mtime = file.stat.mtime;
            const record = await store.getFileRecord(file.path);
            if (!record?.chunk_ids.includes(hit.chunkId)) return null;
            if (await orchestrator.classifyLiveFile(file, record) !== 'clean') return null;
            return mtime;
        })),
    ]);
    if (hits[0].generation !== orchestrator.currentGeneration()) return [];
    return hits.filter((hit, i) => {
        const tier = tiers[i];
        if (!tier || files[i] === null || tier.chunk.note_path !== hit.path ||
            tier.chunk.chunk_id !== hit.chunkId || tier.chunk.lexicalOnly) return false;
        const {q, s} = tier.q;
        if (q.length !== EMBEDDING_DIM || tier.sign.length !== Math.ceil(EMBEDDING_DIM / 8) ||
            !Number.isFinite(s) || s <= 0 || !q.some(Boolean)) return false;
        const file = app.vault.getFileByPath(hit.path);
        return file?.stat.mtime === files[i] && file.basename === hit.basename &&
            shouldIndexPath(app, settings, hit.path);
    });
}

export async function isCurrentWikiHit(hit: WikiHit, deps: WikiSearchDeps): Promise<boolean> {
    return (await verified([hit], deps)).length === 1;
}

export async function searchWikiHits(query: string, sourcePath: string, deps: WikiSearchDeps): Promise<WikiHit[]> {
    const {app, settings, orchestrator} = deps;
    const generation = orchestrator.currentGeneration();
    const {results} = await orchestrator.search(query, 12, {purpose: 'wikilink'});
    const hits: WikiHit[] = [];
    const seen = new Set([sourcePath]);
    for (const result of results) {
        const path = result.note_path;
        if (seen.has(path) || result.lexicalOnly || !shouldIndexPath(app, settings, path)) continue;
        const file = app.vault.getFileByPath(path);
        if (!file || file.extension !== 'md') continue;
        seen.add(path);
        hits.push({path, basename: file.basename, chunkId: result.rank_chunk_id ?? result.chunk_id, generation});
    }
    return (await verified(hits, deps)).slice(0, 4);
}
