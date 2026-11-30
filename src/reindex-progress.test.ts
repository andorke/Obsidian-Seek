import { describe, it, expect, vi, afterEach } from 'vitest';
import { Scenario } from './test-harness/scenario';
import { formatReindexProgressLabel, parseReindexProgress } from './settings-tab';

vi.mock('obsidian', async importOriginal => {
    const orig = await importOriginal<typeof import('obsidian')>();
    return { ...orig, Notice: vi.fn() };
});

describe('reindex progress visibility for large notes', () => {
    let active: Scenario | null = null;
    afterEach(async () => {
        await active?.teardown();
        active = null;
        vi.restoreAllMocks();
    });

    it('emits intra-file chunk progress while a giant multi-chunk note is embedding', async () => {
        const s = new Scenario();
        await s.boot();
        active = s;

        const sections = Array.from({ length: 12 }, (_, i) =>
            `## Section ${i}\n\n${('слово заметка поиск контекст фрагмент ').repeat(45)}`
        ).join('\n\n');
        s.vault.write('giant.md', sections, 1000);

        let fakeNow = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
        const realEmbedBatch = s.embedder.embedBatch.bind(s.embedder);
        vi.spyOn(s.embedder, 'embedBatch').mockImplementation(async (texts, bucket) => {
            fakeNow += 3000;
            return realEmbedBatch(texts, bucket);
        });

        const msgs: string[] = [];
        await s.orch.reindexAll((m) => msgs.push(m));

        // Before giant.md commits (files=0), intra-file progress updates chunks at least once.
        expect(msgs.some(m => /^Indexed 0 files · [1-9]\d* chunks/.test(m))).toBe(true);
        expect(msgs[msgs.length - 1]).toMatch(/^Indexed 1 files · \d+ chunks/);
    });

    it('parses files and chunks and formats progress label with chunk count when present', () => {
        expect(parseReindexProgress('Indexed 2 files · 1,450 chunks')).toEqual({ files: 2, chunks: 1450 });
        expect(parseReindexProgress('Indexed 10 files')).toEqual({ files: 10, chunks: undefined });
        expect(formatReindexProgressLabel(2, 2660, 1450)).toBe('2 / 2,660 notes · 0% · 1,450 chunks');
        expect(formatReindexProgressLabel(2, 2660, 0)).toBe('2 / 2,660 notes · 0%');
    });
});
