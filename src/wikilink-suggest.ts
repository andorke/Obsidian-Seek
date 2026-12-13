import {
    EditorSuggest,
    Platform,
    type App,
    type EditorSuggestContext,
    type Editor,
    type EditorPosition,
    type TFile,
} from 'obsidian';
import { buildWikiTarget, isInsertableMarkdownFile } from './insert-link';
import { insideCode, parseWikiTarget } from './wikilink-context';
import { setWikiPriority } from './wikilink-priority';
import { WikiIndexUnavailable, type WikiHit } from './wikilink-search';

type WikiRow = { kind: 'hit'; hit: WikiHit; folder?: string } | { kind: 'status'; text: string };
interface Request {
    context: EditorSuggestContext;
    source: string;
    line: string;
    generation: number;
    waiting?: boolean;
}

// EditorSuggest's promise handler can paint after Esc or over a newer query.
// Keep rendering inside the host, but publish only the currently active request.
type Presenter = { showSuggestions?: (rows: WikiRow[]) => void };

function composing(editor: Editor): boolean {
    return !!(editor as Editor & { cm?: { composing: boolean } }).cm?.composing;
}

function resultRows(hits: WikiHit[]): WikiRow[] {
    const names = hits.map((hit) => hit.basename.normalize('NFC').toLowerCase());
    return hits.map((hit, i) => {
        if (names.indexOf(names[i]) === names.lastIndexOf(names[i])) return { kind: 'hit', hit };
        const folder = hit.path.split('/').slice(0, -1).join('/') || '/';
        return { kind: 'hit', hit, folder };
    });
}

export class SeekWikilinkSuggest extends EditorSuggest<WikiRow> {
    private enabled = false;
    private request?: Request;
    private timer?: number;
    private running = false;
    private queued?: Request;
    private rows: WikiRow[] = [];
    private confirming?: Request;

    constructor(
        app: App,
        private readonly search: (query: string, source: string) => Promise<WikiHit[]>,
        private readonly generation: () => number,
        private readonly modelLoaded: () => boolean,
        private readonly validate: (hit: WikiHit) => Promise<boolean>,
        private readonly indexUpdating: () => boolean,
    ) {
        super(app);
        this.limit = 4;
    }

    setEnabled(enabled: boolean): boolean {
        const supported = typeof (this as Presenter).showSuggestions === 'function';
        const host = (this.app.workspace as { editorSuggest?: unknown }).editorSuggest;
        const ok = setWikiPriority(host, this, enabled && supported);
        this.enabled = enabled && supported && ok;
        if (!this.enabled) this.close();
        return !enabled || this.enabled;
    }

    onTrigger(pos: EditorPosition, editor: Editor, file: TFile | null) {
        if (!this.enabled || file?.extension !== 'md' || editor.somethingSelected()) return null;
        const target = parseWikiTarget(editor.getLine(pos.line), pos.ch);
        if (!target || editor.listSelections().length !== 1 || insideCode(editor, pos)) return null;
        return { start: { line: pos.line, ch: target.from }, end: pos, query: target.query };
    }

    private invalidate(): void {
        window.clearTimeout(this.timer);
        this.queued = this.request = undefined;
        this.rows = [];
    }

    close(): void {
        this.invalidate();
        super.close();
    }

    private sameInput(req: Request): boolean {
        const { editor, end, file } = req.context;
        const active = this.app.workspace.activeEditor;
        if (
            !this.enabled ||
            this.request !== req ||
            this.context !== req.context ||
            active?.editor !== editor ||
            active.file?.path !== req.source ||
            file?.path !== req.source ||
            !editor.hasFocus() ||
            editor.somethingSelected() ||
            editor.listSelections().length !== 1
        )
            return false;
        const pos = editor.getCursor();
        return pos.line === end.line && pos.ch === end.ch && editor.getLine(pos.line) === req.line;
    }

    private current(req: Request): boolean {
        return this.sameInput(req) && this.generation() === req.generation;
    }

    getSuggestions(context: EditorSuggestContext): WikiRow[] {
        this.invalidate();
        const q = context.query.trim();
        if (q.length < 2 || !context.file) return [{ kind: 'status', text: 'Введите запрос для Seek' }];
        const req = (this.request = {
            context,
            source: context.file.path,
            line: context.editor.getLine(context.end.line),
            generation: this.generation(),
        });
        this.schedule(req);
        return [{ kind: 'status', text: 'Ищу…' }];
    }

    private schedule(req: Request, delay = Platform.isMobile ? 400 : 150): void {
        this.timer = window.setTimeout(() => void this.run(req), delay);
    }

    // A mobile sidecar sync can take tens of seconds. Check only in-memory
    // flags while waiting. close() and new input both cancel this timer.
    private waitForIndex(req: Request): void {
        if (!req.waiting) {
            req.waiting = true;
            (this as Presenter).showSuggestions?.([{ kind: 'status', text: 'Обновляю индекс…' }]);
        }
        this.schedule(req, 1000);
    }

    private async run(req: Request): Promise<void> {
        if (!this.sameInput(req)) {
            if (this.request === req) this.close();
            return;
        }
        if (composing(req.context.editor)) {
            this.schedule(req);
            return;
        }
        if (this.running) {
            this.queued = req;
            return;
        }
        if (this.indexUpdating()) return this.waitForIndex(req);
        // Only a new search can use the refreshed generation. Previously
        // published rows and a pending insertion keep their original guard.
        req.generation = this.generation();
        if (!this.modelLoaded()) {
            (this as Presenter).showSuggestions?.([{ kind: 'status', text: 'Загружаю модель…' }]);
        } else if (req.waiting) {
            (this as Presenter).showSuggestions?.([{ kind: 'status', text: 'Ищу…' }]);
        }
        req.waiting = false;
        this.running = true;
        let rows: WikiRow[];
        try {
            const hits = await this.search(req.context.query.trim(), req.source);
            rows = hits.length ? resultRows(hits) : [{ kind: 'status', text: 'В индексе ничего не нашлось' }];
        } catch (error) {
            const text = error instanceof WikiIndexUnavailable ? error.message : 'Поиск Seek недоступен';
            rows = [{ kind: 'status', text }];
        } finally {
            this.running = false;
            const next = this.queued;
            this.queued = undefined;
            if (next) void this.run(next);
        }
        if (this.request !== req) return;
        if (!this.sameInput(req)) return this.close();
        if (composing(req.context.editor)) return this.schedule(req);
        if (this.indexUpdating()) return this.waitForIndex(req);
        if (this.generation() !== req.generation) return this.schedule(req);
        this.rows = rows;
        (this as Presenter).showSuggestions?.(rows);
    }

    renderSuggestion(row: WikiRow, el: HTMLElement): void {
        el.addClass('seek-wikilink-row');
        if (row.kind === 'status') {
            el.addClass('seek-wikilink-status');
            el.textContent = row.text;
            el.setAttribute('aria-disabled', 'true');
            return;
        }
        const name = el.createSpan({ cls: 'seek-wikilink-name' });
        const prefix = /^\d{12}-/.exec(row.hit.basename)?.[0] ?? '';
        if (prefix) name.createSpan({ cls: 'seek-wikilink-prefix', text: prefix });
        name.appendText(row.hit.basename.slice(prefix.length));
        if (row.folder) el.createSpan({ cls: 'seek-wikilink-folder', text: row.folder });
    }

    selectSuggestion(row: WikiRow, evt: MouseEvent | KeyboardEvent): void {
        const req = this.request;
        if (
            !req ||
            row.kind !== 'hit' ||
            !this.rows.includes(row) ||
            this.confirming === req ||
            composing(req.context.editor) ||
            ('isComposing' in evt && evt.isComposing) ||
            !this.current(req)
        )
            return;
        this.confirming = req;
        void this.insert(req, row.hit);
    }

    private async insert(req: Request, hit: WikiHit): Promise<void> {
        try {
            if (!(await this.validate(hit)) || !this.current(req) || composing(req.context.editor)) return;
            const file = this.app.vault.getFileByPath(hit.path);
            if (!isInsertableMarkdownFile(file) || file.path !== hit.path) return;
            const { editor, start, end, query } = req.context;
            const target = parseWikiTarget(req.line, end.ch);
            if (!target || target.from !== start.ch || target.query !== query || insideCode(editor, end)) return;
            const link = buildWikiTarget(this.app, file, req.source, target.alias, target.aliasSeparator);
            if (!link) return;
            const to = { line: end.line, ch: target.to };
            const after = { line: end.line, ch: start.ch + link.length };
            editor.transaction(
                {
                    changes: [{ from: start, to, text: link }],
                    selection: { from: after },
                },
                'input.complete',
            );
        } catch {
            // The index/vault can disappear during validation. Never fall back to
            // inserting an unverified path or logging the contents of the line.
        } finally {
            if (this.confirming === req) this.confirming = undefined;
            if (this.request === req) this.close();
        }
    }
}
