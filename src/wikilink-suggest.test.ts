import { Platform, type App, type Editor, type EditorSuggestContext, type TFile } from 'obsidian';
import { SeekWikilinkSuggest } from './wikilink-suggest';
import type { WikiHit } from './wikilink-search';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setWikiPriority } from './wikilink-priority';
import { DEFAULT_SETTINGS } from './types';

describe('wikilink provider priority', () => {
    it('leaves the feature off unless explicitly enabled', () => {
        expect(DEFAULT_SETTINGS.wikilinkSuggestions).toBe(false);
    });
    it('promotes only our provider and restores its place even across toggles', () => {
        const core = {},
            other = {},
            seek = {},
            late = {};
        const suggests = [core, other, seek];
        const host = { suggests };
        expect(setWikiPriority(host, seek, true)).toBe(true);
        expect(suggests[0]).toBe(seek);
        setWikiPriority(host, seek, true);
        suggests.push(late);
        setWikiPriority(host, seek, false);
        expect(suggests.map((x) => [core, other, seek, late].indexOf(x))).toEqual([0, 1, 2, 3]);
    });
    it('refuses unknown, frozen or duplicate registrations without mutations', () => {
        const seek = {};
        for (const host of [
            null,
            {},
            { suggests: [] },
            { suggests: [seek, seek] },
            { suggests: Object.freeze([{}, seek]) },
        ]) {
            expect(setWikiPriority(host, seek, true)).toBe(false);
        }
    });
});

const hit: WikiHit = {
    basename: '202601011200-Заметка с длинным именем',
    path: 'Folder/202601011200-Заметка с длинным именем.md',
    generation: 1,
    chunkId: 'one',
};

function makeSuggest() {
    const file = { path: 'Источник.md', extension: 'md' } as TFile;
    let line = '',
        cursor = { line: 0, ch: 0 };
    const cm = { composing: false };
    const editor = {
        cm,
        getLine: () => line,
        getCursor: () => cursor,
        hasFocus: () => true,
        somethingSelected: () => false,
        listSelections: () => [{}],
        transaction: vi.fn(),
    } as unknown as Editor;
    const suggests: object[] = [{}];
    const workspace = { editorSuggest: { suggests }, activeEditor: { editor, file } };
    const app = { workspace } as unknown as App;
    const search = vi.fn(async (_query: string, _source: string): Promise<WikiHit[]> => [hit]);
    const generation = vi.fn(() => 1);
    const warm = vi.fn(() => true);
    const suggest = new SeekWikilinkSuggest(app, search, generation, warm);
    suggests.push(suggest);
    suggest.setEnabled(true);
    const show = vi.spyOn(suggest as unknown as { showSuggestions(rows: unknown[]): void }, 'showSuggestions');
    function type(q: string) {
        line = '[[' + q + ']]';
        cursor = { line: 0, ch: 2 + q.length };
        const context: EditorSuggestContext = { editor, file, start: { line: 0, ch: 0 }, end: cursor, query: q };
        suggest.context = context;
        return suggest.getSuggestions(context);
    }
    return { suggest, search, show, type, workspace, editor, app, cm, generation, warm };
}

describe('inline results', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        (Platform as { isMobile: boolean }).isMobile = false;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('replaces old rows immediately and debounces the latest text only', async () => {
        const { search, show, type } = makeSuggest();
        type('фра');
        expect(type('новая фраза')).toMatchObject([{ kind: 'status' }]);
        await vi.advanceTimersByTimeAsync(149);
        expect(search).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(search).toHaveBeenCalledTimes(1);
        expect(search).toHaveBeenLastCalledWith('новая фраза', 'Источник.md');
        expect(show).toHaveBeenLastCalledWith([expect.objectContaining({ kind: 'hit', hit })]);
    });

    it('uses the mobile delay and never searches unfinished IME input', async () => {
        (Platform as { isMobile: boolean }).isMobile = true;
        const { type, cm, search } = makeSuggest();
        cm.composing = true;
        type('текст');
        await vi.advanceTimersByTimeAsync(410);
        expect(search).not.toHaveBeenCalled();
        cm.composing = false;
        type('текст!');
        await vi.advanceTimersByTimeAsync(399);
        expect(search).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(search).toHaveBeenCalledTimes(1);
    });

    it('keeps only the latest waiting search and never paints a stale answer', async () => {
        const { search, show, type } = makeSuggest();
        let finish!: (value: WikiHit[]) => void;
        search.mockImplementationOnce(
            () =>
                new Promise((r) => {
                    finish = r;
                }),
        );
        type('прежний');
        await vi.advanceTimersByTimeAsync(200);
        type('второй');
        await vi.advanceTimersByTimeAsync(200);
        type('новый');
        await vi.advanceTimersByTimeAsync(200);
        expect(search).toHaveBeenCalledTimes(1);
        finish([hit]);
        await vi.advanceTimersByTimeAsync(1);
        expect(search.mock.calls.map((x) => x[0])).toEqual(['прежний', 'новый']);
        expect(show).toHaveBeenCalledTimes(1);
    });

    it.each(['close', 'file', 'generation', 'disable'])('discards late results after %s', async (cause) => {
        const { search, show, type, suggest, workspace, generation } = makeSuggest();
        let finish!: (value: WikiHit[]) => void;
        search.mockImplementationOnce(
            () =>
                new Promise((r) => {
                    finish = r;
                }),
        );
        type('текст');
        await vi.advanceTimersByTimeAsync(150);
        if (cause === 'close') suggest.close();
        if (cause === 'disable') suggest.setEnabled(false);
        if (cause === 'file') workspace.activeEditor.file = { path: 'Else.md' } as TFile;
        if (cause === 'generation') generation.mockReturnValue(2);
        finish([hit]);
        await vi.advanceTimersByTimeAsync(1);
        expect(show).not.toHaveBeenCalled();
    });

    it('distinguishes model startup from an ordinary lookup', async () => {
        const { type, warm, show } = makeSuggest();
        warm.mockReturnValue(false);
        type('прогрев');
        await vi.advanceTimersByTimeAsync(150);
        expect(show.mock.calls[0][0]).toEqual([{ kind: 'status', text: 'Загружаю модель…' }]);
    });

    it('keeps the original basename and labels only duplicate results', async () => {
        const { type, search, show, suggest } = makeSuggest();
        search.mockResolvedValueOnce([
            hit,
            { ...hit, path: 'Other/' + hit.basename + '.md' },
            { ...hit, basename: 'Another', path: 'Another.md' },
        ]);
        type('заметка');
        await vi.advanceTimersByTimeAsync(150);
        const rows = show.mock.calls[0][0] as Parameters<typeof suggest.renderSuggestion>[0][];
        expect(rows.map((row) => (row.kind === 'hit' ? row.folder : undefined))).toEqual([
            'Folder',
            'Other',
            undefined,
        ]);
        const parts: string[] = [];
        const name = {
            createSpan: ({ text }: { text: string }) => parts.push(text),
            appendText: (text: string) => parts.push(text),
        };
        const el = { addClass: vi.fn(), createSpan: () => name } as unknown as HTMLElement;
        suggest.renderSuggestion(rows[0], el);
        expect(parts).toEqual(['202601011200-', 'Заметка с длинным именем']);
        expect(parts.join('')).toBe(hit.basename);
    });

    it('keeps empty queries, no hits and errors non-selectable', async () => {
        const { type, search, show } = makeSuggest();
        expect(type('')).toMatchObject([{ kind: 'status' }]);
        expect(type('а')).toMatchObject([{ kind: 'status' }]);
        search.mockResolvedValueOnce([]);
        type('нет');
        await vi.advanceTimersByTimeAsync(160);
        expect(show).toHaveBeenLastCalledWith([expect.objectContaining({ kind: 'status' })]);
        search.mockRejectedValueOnce(Error('unavailable'));
        type('ошибка');
        await vi.advanceTimersByTimeAsync(160);
        expect(show).toHaveBeenLastCalledWith([expect.objectContaining({ kind: 'status' })]);
    });
});
