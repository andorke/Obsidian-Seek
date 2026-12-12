import { EditorSuggest, type App, type EditorSuggestContext, type Editor, type EditorPosition, type TFile } from 'obsidian';
import { insideCode, parseWikiTarget } from './wikilink-context';
import { setWikiPriority } from './wikilink-priority';

import type { WikiHit } from './wikilink-search';

type WikiRow = { kind: 'hit'; hit: WikiHit } | { kind: 'status'; text: string };

export class SeekWikilinkSuggest extends EditorSuggest<WikiRow> {
    private enabled = false;

    constructor(app: App, private search: (query: string, source: string) => Promise<WikiHit[]>) {
        super(app);
        this.limit = 4;
    }

    setEnabled(enabled: boolean): boolean {
        if (!enabled) this.close();
        const host = (this.app.workspace as { editorSuggest?: unknown }).editorSuggest;
        const ok = setWikiPriority(host, this, enabled);
        this.enabled = enabled && ok;
        return !enabled || ok;
    }

    onTrigger(pos: EditorPosition, editor: Editor, file: TFile | null) {
        if (!this.enabled || file?.extension !== 'md' || editor.somethingSelected()) return null;
        const target = parseWikiTarget(editor.getLine(pos.line), pos.ch);
        if (!target || editor.listSelections().length !== 1 || insideCode(editor, pos)) return null;
        return { start: { line: pos.line, ch: target.from }, end: pos, query: target.query };
    }

    async getSuggestions(context: EditorSuggestContext): Promise<WikiRow[]> {
        const q = context.query.trim();
        if (q.length < 2 || !context.file) return [{ kind: 'status', text: 'Введите запрос для Seek' }];
        try {
            const hits = await this.search(q, context.file.path);
            if (hits.length) return hits.map(hit => ({kind: 'hit', hit}));
            return [{kind: 'status', text: 'В индексе ничего не нашлось'}];
        } catch {
            return [{kind: 'status', text: 'Поиск Seek недоступен'}];
        }
    }

    renderSuggestion(row: WikiRow, el: HTMLElement): void {
        if (row.kind === 'hit') { el.textContent = row.hit.basename; return; }
        el.textContent = row.text;
        el.setAttribute('aria-disabled', 'true');
    }

    selectSuggestion(): void {}
}
