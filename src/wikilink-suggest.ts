import { EditorSuggest, type App, type Editor, type EditorPosition, type TFile } from 'obsidian';
import { insideCode, parseWikiTarget } from './wikilink-context';
import { setWikiPriority } from './wikilink-priority';

type WikiRow = { kind: 'status'; text: string };

export class SeekWikilinkSuggest extends EditorSuggest<WikiRow> {
    private enabled = false;

    constructor(app: App) {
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

    getSuggestions(): WikiRow[] {
        return [{ kind: 'status', text: 'Введите запрос для Seek' }];
    }

    renderSuggestion(row: WikiRow, el: HTMLElement): void {
        el.textContent = row.text;
        el.setAttribute('aria-disabled', 'true');
    }

    selectSuggestion(): void {}
}
