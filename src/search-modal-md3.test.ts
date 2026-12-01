import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Platform, TFile } from 'obsidian';
import { SeekSearchModal } from './search-modal';
import type { ScoredChunk, SeekSettings } from './types';
import { DEFAULT_SETTINGS } from './types';

interface FakeNode {
    tagName: string;
    classList: Set<string>;
    children: FakeNode[];
    parentElement: FakeNode | null;
    textContent: string;
    contentEditable: string;
    spellcheck: boolean;
    style: Record<string, unknown> & { setProperty(k: string, v: string): void; removeProperty(k: string): void };
    dataset: Record<string, string>;
    hidden: boolean;
    attrs: Record<string, string>;
    listeners: Record<string, Array<(e: unknown) => void>>;
    firstChild: FakeNode | null;
    createDiv(opts?: { cls?: string; text?: string }): FakeNode;
    createSpan(opts?: { cls?: string; text?: string }): FakeNode;
    createEl(tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeNode;
    appendText(t: string): void;
    addClass(...cls: string[]): void;
    removeClass(...cls: string[]): void;
    toggleClass(cls: string, force: boolean): void;
    hasClass(cls: string): boolean;
    setAttr(k: string, v: string): void;
    setAttribute(k: string, v: string): void;
    setText(t: string): void;
    empty(): void;
    show(): void;
    hide(): void;
    toggle(visible: boolean): void;
    focus(): void;
    blur(): void;
    closest(selector: string): FakeNode | null;
    querySelector(selector: string): FakeNode | null;
    querySelectorAll(selector: string): FakeNode[];
    addEventListener(ev: string, fn: (e: unknown) => void): void;
    click(): void;
    insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode;
    appendChild(node: FakeNode): FakeNode;
    remove(): void;
}

function makeEl(tagName = 'div', cls?: string, text?: string): FakeNode {
    const classList = new Set<string>(cls ? cls.split(/\s+/).filter(Boolean) : []);
    const node: FakeNode = {
        tagName: tagName.toUpperCase(),
        classList,
        children: [],
        parentElement: null,
        textContent: text ?? '',
        contentEditable: 'inherit',
        spellcheck: true,
        style: {
            setProperty(k: string, v: string) {
                (this as Record<string, unknown>)[k] = v;
            },
            removeProperty(k: string) {
                delete (this as Record<string, unknown>)[k];
            },
        },
        dataset: {},
        hidden: false,
        attrs: {},
        listeners: {},
        get firstChild() {
            return node.children[0] ?? null;
        },
        createDiv(opts) {
            const c = makeEl('div', opts?.cls, opts?.text);
            return node.appendChild(c);
        },
        createSpan(opts) {
            const c = makeEl('span', opts?.cls, opts?.text);
            return node.appendChild(c);
        },
        createEl(tag, opts) {
            const c = makeEl(tag, opts?.cls, opts?.text);
            if (opts?.attr) Object.assign(c.attrs, opts.attr);
            return node.appendChild(c);
        },
        appendText(t) {
            node.textContent += t;
        },
        addClass(...names) {
            names.flatMap(n => n.split(/\s+/)).filter(Boolean).forEach(n => classList.add(n));
        },
        removeClass(...names) {
            names.flatMap(n => n.split(/\s+/)).filter(Boolean).forEach(n => classList.delete(n));
        },
        toggleClass(name, force) {
            if (force) classList.add(name);
            else classList.delete(name);
        },
        hasClass(name) {
            return classList.has(name);
        },
        setAttr(k, v) {
            node.attrs[k] = v;
        },
        setAttribute(k, v) {
            node.attrs[k] = v;
        },
        setText(t) {
            node.textContent = t;
        },
        empty() {
            node.children.length = 0;
            node.textContent = '';
        },
        show() {
            node.hidden = false;
            node.style.display = '';
        },
        hide() {
            node.hidden = true;
            node.style.display = 'none';
        },
        toggle(visible) {
            if (visible) node.show();
            else node.hide();
        },
        focus() {
            const g = globalThis as Record<string, unknown>;
            const prev = g.__fakeFocused as FakeNode | null | undefined;
            if (prev === node) return;
            g.__fakeFocused = node;
            for (const fn of node.listeners['focus'] ?? []) fn({ target: node });
        },
        blur() {
            const g = globalThis as Record<string, unknown>;
            if (g.__fakeFocused === node) {
                g.__fakeFocused = null;
                for (const fn of node.listeners['blur'] ?? []) fn({ target: node });
            }
        },
        closest(selector) {
            const isClass = selector.startsWith('.');
            const clsTarget = selector.slice(1);
            const tagTarget = selector.toUpperCase();
            let cur: FakeNode | null = node;
            while (cur) {
                if (isClass ? cur.classList.has(clsTarget) : cur.tagName === tagTarget) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        querySelector(selector) {
            return node.querySelectorAll(selector)[0] ?? null;
        },
        querySelectorAll(selector) {
            const directOnly = selector.startsWith(':scope > ');
            const clsName = selector.replace(/^:scope > /, '').replace(/^\./, '');
            const matches: FakeNode[] = [];
            const visit = (n: FakeNode, depth: number) => {
                for (const c of n.children) {
                    if (c.classList.has(clsName)) matches.push(c);
                    if (!directOnly || depth === 0) {
                        if (!directOnly) visit(c, depth + 1);
                    }
                }
            };
            visit(node, 0);
            return matches;
        },
        addEventListener(ev, fn) {
            node.listeners[ev] ??= [];
            node.listeners[ev].push(fn);
        },
        click() {
            let stopped = false;
            const ev = {
                target: node,
                stopPropagation: vi.fn(() => { stopped = true; }),
                preventDefault: vi.fn(),
            };
            let cur: FakeNode | null = node;
            while (cur && !stopped) {
                for (const fn of cur.listeners['click'] ?? []) fn(ev);
                cur = cur.parentElement;
            }
        },
        insertBefore(child, ref) {
            child.parentElement = node;
            const idx = ref ? node.children.indexOf(ref) : -1;
            if (idx >= 0) node.children.splice(idx, 0, child);
            else node.children.push(child);
            return child;
        },
        appendChild(child) {
            child.parentElement = node;
            node.children.push(child);
            return child;
        },
        remove() {
            if (!node.parentElement) return;
            const idx = node.parentElement.children.indexOf(node);
            if (idx >= 0) node.parentElement.children.splice(idx, 1);
            node.parentElement = null;
        },
    };
    return node;
}

function makeResultChunk(notePath: string, title = 'Note Title'): ScoredChunk {
    return {
        chunk_id: `${notePath}#0`,
        note_path: notePath,
        content: 'offline search notes body',
        snippet: 'offline search notes body',
        score: 0.9,
        start_line: 1,
        end_line: 3,
        heading_path: ['Architecture'],
        title,
        metadata: { tags: ['work'], aliases: [], created: '2026-11-30', modified: '2026-11-30', props: {} },
        ranking_signals: {
            dense: 0.92,
            denseRaw: 0.92,
            bm25: 0.85,
            hybrid: 0.9,
            recency: 0,
            title_boost: 0,
            confidence: 0.936,
        },
    } as unknown as ScoredChunk;
}

function installFakeDomGlobals() {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__fakeFocused = null;
    g.createSpan = (opts?: { cls?: string; text?: string }) => makeEl('span', opts?.cls, opts?.text);
    g.activeDocument = {
        get activeElement() {
            return g.__fakeFocused ?? null;
        },
        createRange: () => ({
            selectNodeContents: () => {},
            collapse: () => {},
        }),
        createElement: (t: string) => makeEl(t),
        createTreeWalker: () => ({ nextNode: () => null }),
        createDocumentFragment: () => makeEl('frag'),
        createTextNode: (t: string) => makeEl('#text', undefined, t),
    };
    g.activeWindow = {
        ...globalThis,
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        getSelection: () => ({
            rangeCount: 0,
            removeAllRanges: () => {},
            addRange: () => {},
        }),
    };
    g.window = g.activeWindow;
}

function setupModal(opts?: {
    recencyEpsilon?: number;
    showScores?: boolean;
    vaultNoteCount?: number;
    results?: ScoredChunk[];
}) {
    const settings: SeekSettings = {
        ...DEFAULT_SETTINGS,
        ...(opts?.recencyEpsilon !== undefined ? { recencyEpsilon: opts.recencyEpsilon } : {}),
        ...(opts?.showScores !== undefined ? { showScores: opts.showScores } : {}),
    };
    const saveSpy = vi.fn(async () => {});
    const searchSpy = vi.fn(async (query: string) => ({
        results: opts?.results ?? [makeResultChunk('Architecture.md')],
        entry: {
            type: 'search',
            timestamp: new Date().toISOString(),
            searchId: 's-1',
            query,
            cleanedQuery: query.replace(/#\S+/g, '').trim(),
            filters: null,
            denseWeight: settings.denseWeight,
            totalMs: 5,
            embedMs: 2,
            scoreMs: 1,
            resultCount: 1,
            rawDenseTop5: [],
            rawBm25Top5: [],
            fusedTop50: [],
            alpha: settings.denseWeight,
            recencyWeight: settings.recencyEpsilon,
            recencyKey: settings.recencyKey,
        },
    }));
    const noteCount = opts?.vaultNoteCount ?? 250;
    const files = Array.from({ length: noteCount }, (_, i) => Object.assign(new TFile(), { path: `N${i}.md`, extension: 'md' }));
    const app = {
        vault: {
            getMarkdownFiles: () => files,
            getAbstractFileByPath: (p: string) => Object.assign(new TFile(), { path: p, basename: p.replace(/\.md$/, ''), extension: 'md' }),
            getAllLoadedFiles: () => files,
        },
        metadataCache: {
            getTags: () => ({ '#work': 12, '#pixel': 4 }),
            getFileCache: () => null,
            isUserIgnored: () => false,
            fileToLinktext: (f: TFile) => f.basename ?? f.path,
        },
        workspace: {
            getActiveViewOfType: () => null,
            getLeaf: () => ({ openFile: vi.fn(async () => {}) }),
        },
    };
    const orchestrator = {
        warmCaches: vi.fn(async () => {}),
        indexedChunkCount: vi.fn(async () => 100),
        search: searchSpy,
    };
    const logger = { append: vi.fn(async () => {}) };
    const modal = new SeekSearchModal(
        app as never,
        orchestrator as never,
        logger as never,
        { ready: true, promise: Promise.resolve() },
        settings,
        undefined, undefined, undefined, '', null, undefined, undefined,
        'seek-gemma',
        'Seek Gemma',
        saveSpy,
    );
    const m = modal as unknown as {
        containerEl: FakeNode;
        modalEl: FakeNode;
        contentEl: FakeNode;
        onOpen(): void;
        onClose(): void;
        toggleSearchStrategy(): void;
        lastQuery: string;
        resultsEl: FakeNode | null;
        insertResultLink: ReturnType<typeof vi.fn>;
    };
    m.containerEl = makeEl('div', 'modal-container');
    m.modalEl = makeEl('div', 'modal');
    m.contentEl = makeEl('div', 'modal-content');
    (modal as unknown as { markdownComponent: { load(): void; unload(): void } }).markdownComponent = {
        load: () => {},
        unload: () => {},
    };
    return { modal, m, settings, saveSpy, searchSpy };
}

describe('SeekSearchModal MD3 Bottom Sheet behavior', () => {
    const savedMobile = Platform.isMobile;
    const savedTablet = Platform.isTablet;

    beforeEach(() => {
        installFakeDomGlobals();
    });

    afterEach(() => {
        Platform.isMobile = savedMobile;
        Platform.isTablet = savedTablet;
        vi.restoreAllMocks();
    });

    it('adds bottom-sheet chrome & chips on phone, and omits after: when recencyEpsilon is 0', () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const { m } = setupModal({ recencyEpsilon: 0 });
        m.onOpen();

        expect(m.containerEl.hasClass('seek-mobile-sheet')).toBe(true);
        expect(m.modalEl.hasClass('seek-mobile')).toBe(true);
        expect(m.contentEl.querySelector('.seek-sheet-head')).not.toBeNull();
        const chipBar = m.contentEl.querySelector('.seek-mobile-chips');
        expect(chipBar).not.toBeNull();
        const labels = chipBar!.querySelectorAll('.seek-chip').map(el => el.textContent);
        expect(labels).toContain('#tag');
        expect(labels).toContain('folder/');
        expect(labels).not.toContain('after:');
        m.onClose();
        expect(m.containerEl.hasClass('seek-mobile-sheet')).toBe(false);
    });

    it('shows after: chip when recencyEpsilon > 0 and keeps desktop/tablet free of phone sheet chrome', () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const phone = setupModal({ recencyEpsilon: 0.04 });
        phone.m.onOpen();
        const phoneLabels = phone.m.contentEl.querySelectorAll('.seek-chip').map(el => el.textContent);
        expect(phoneLabels).toContain('after:');
        phone.m.onClose();

        Platform.isMobile = true;
        Platform.isTablet = true;
        const tablet = setupModal({ recencyEpsilon: 0.04 });
        tablet.m.onOpen();
        expect(tablet.m.containerEl.hasClass('seek-mobile-sheet')).toBe(false);
        expect(tablet.m.contentEl.querySelector('.seek-sheet-head')).toBeNull();
        expect(tablet.m.contentEl.querySelector('.seek-mobile-chips')).toBeNull();
        tablet.m.onClose();
    });

    it('toggles Balanced <-> Keyword strategy, saves settings, and re-runs active non-empty query', async () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const { m, settings, saveSpy, searchSpy } = setupModal();
        m.onOpen();
        m.lastQuery = 'offline architecture';
        const modeChip = m.contentEl.querySelector('.seek-chip-mode');
        expect(modeChip?.textContent).toBe('Mode: Balanced');

        m.toggleSearchStrategy();
        expect(settings.denseWeight).toBe(0.3);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(modeChip?.textContent).toBe('Mode: Keyword');
        expect(modeChip?.hasClass('is-active')).toBe(true);
        await Promise.resolve();
        expect(searchSpy).toHaveBeenCalledWith('offline architecture', 50);

        m.toggleSearchStrategy();
        expect(settings.denseWeight).toBe(DEFAULT_SETTINGS.denseWeight);
        expect(saveSpy).toHaveBeenCalledTimes(2);
        expect(modeChip?.textContent).toBe('Mode: Balanced');
        expect(modeChip?.hasClass('is-active')).toBe(false);
    });

    it('renders mobile match % badge even with showScores=false and routes [[Link]] button without opening the note', async () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const { modal, m, searchSpy } = setupModal({ showScores: false, vaultNoteCount: 250 });
        const insertSpy = vi.fn();
        (modal as unknown as { insertResultLink: (r: ScoredChunk) => void }).insertResultLink = insertSpy;
        const openSpy = vi.fn(async () => {});
        (modal as unknown as { openResult: (...a: unknown[]) => Promise<void> }).openResult = openSpy;

        m.onOpen();
        await (modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('offline');

        expect(searchSpy).toHaveBeenCalled();
        const badge = m.contentEl.querySelector('.seek-result-badge');
        expect(badge).not.toBeNull();
        expect(badge!.hidden).toBe(false);
        expect(badge!.textContent).toMatch(/^\d+%$/);

        const linkBtn = m.contentEl.querySelector('.seek-result-linkbtn');
        expect(linkBtn).not.toBeNull();
        linkBtn!.click();
        expect(insertSpy).toHaveBeenCalledTimes(1);
        expect(openSpy).not.toHaveBeenCalled();

        // Clicking elsewhere inside the card must bubble to openResult (verifying linkBtn stopped propagation)
        const titleEl = m.contentEl.querySelector('.seek-result-title');
        expect(titleEl).not.toBeNull();
        titleEl!.click();
        expect(openSpy).toHaveBeenCalledTimes(1);

        // Filter-only query (#work -> cleanedQuery='') must hide confidence badge
        await (modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('#work');
        expect(m.contentEl.querySelector('.seek-result-badge')!.hidden).toBe(true);
        m.onClose();

        // Desktop hides confidence badge AND [[Link]] button even with text query and calibrated corpus
        Platform.isMobile = false;
        Platform.isTablet = false;
        const desktop = setupModal({ showScores: false, vaultNoteCount: 250 });
        desktop.m.onOpen();
        await (desktop.modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('offline');
        expect(desktop.m.contentEl.querySelector('.seek-result-badge')!.hidden).toBe(true);
        expect(desktop.m.contentEl.querySelector('.seek-result-linkbtn')!.hidden).toBe(true);
        desktop.m.onClose();

        // Phone hides confidence badge below calibrated vault floor (< 200 notes) or when confidence is missing,
        // and hides [[Link]] button on .base results
        Platform.isMobile = true;
        Platform.isTablet = false;
        const smallVault = setupModal({ showScores: false, vaultNoteCount: 50 });
        smallVault.m.onOpen();
        await (smallVault.modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('offline');
        expect(smallVault.m.contentEl.querySelector('.seek-result-badge')!.hidden).toBe(true);
        smallVault.m.onClose();

        const noConf = makeResultChunk('Dashboard.base');
        delete (noConf.ranking_signals as { confidence?: number }).confidence;
        const uncal = setupModal({ showScores: false, vaultNoteCount: 250, results: [noConf] });
        uncal.m.onOpen();
        await (uncal.modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('offline');
        expect(uncal.m.contentEl.querySelector('.seek-result-badge')!.hidden).toBe(true);
        expect(uncal.m.contentEl.querySelector('.seek-result-linkbtn')!.hidden).toBe(true);
        uncal.m.onClose();
    });

    it('opens suggestions via #tag chip, closes them on blur, and clears query via .seek-q-clear', () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const { m } = setupModal();
        m.onOpen();

        const tagChip = m.contentEl.querySelectorAll('.seek-chip').find(el => el.textContent === '#tag');
        expect(tagChip).toBeDefined();
        tagChip!.click();
        expect(m.contentEl.hasClass('seek-sugg-open')).toBe(true);
        expect(m.contentEl.querySelector('.seek-q')!.hasClass('has-query')).toBe(true);

        const editEl = m.contentEl.querySelector('.seek-edit');
        expect(editEl).not.toBeNull();
        editEl!.blur();
        expect(m.contentEl.hasClass('seek-sugg-open')).toBe(false);

        const clearBtn = m.contentEl.querySelector('.seek-q-clear');
        expect(clearBtn).not.toBeNull();
        clearBtn!.click();
        expect(m.contentEl.querySelector('.seek-q')!.hasClass('has-query')).toBe(false);
        m.onClose();
    });

    it('mirrors visualViewport keyboard bottom inset onto containerEl and cleans up on close', () => {
        Platform.isMobile = true;
        Platform.isTablet = false;
        const listeners: Record<string, Array<() => void>> = {};
        const vv = {
            height: 480,
            offsetTop: 0,
            addEventListener: (ev: string, fn: () => void) => { (listeners[ev] ??= []).push(fn); },
            removeEventListener: (ev: string, fn: () => void) => {
                listeners[ev] = (listeners[ev] ?? []).filter(f => f !== fn);
            },
        };
        const g = globalThis as unknown as Record<string, unknown>;
        const win = g.window as Record<string, unknown>;
        const prevInnerH = win.innerHeight;
        const prevVV = win.visualViewport;
        win.innerHeight = 840;
        win.visualViewport = vv;

        try {
            const { m } = setupModal();
            m.onOpen();
            expect(m.containerEl.style['--seek-vvh']).toBe('480px');
            expect(m.containerEl.style['--seek-kbd-bottom']).toBe('360px');
            expect(m.modalEl.hasClass('has-kbd')).toBe(true);

            vv.height = 840;
            for (const fn of listeners['resize'] ?? []) fn();
            expect(m.containerEl.style['--seek-kbd-bottom']).toBe('0px');
            expect(m.modalEl.hasClass('has-kbd')).toBe(false);

            m.onClose();
            expect(m.containerEl.hasClass('seek-mobile-sheet')).toBe(false);
            expect(m.modalEl.hasClass('has-kbd')).toBe(false);
            expect(listeners['resize']).toHaveLength(0);
        } finally {
            win.innerHeight = prevInnerH;
            win.visualViewport = prevVV;
        }
    });

    it('appends folder boost to score debug line when showScores is true and folder_boost is non-zero', async () => {
        Platform.isMobile = false;
        Platform.isTablet = false;
        const boosted = makeResultChunk('ZETTELKASTEN/BRAIN/Concept.md');
        boosted.ranking_signals.folder_boost = 0.25;
        const { modal, m } = setupModal({ showScores: true, vaultNoteCount: 250, results: [boosted] });
        m.onOpen();
        await (modal as unknown as { runSearch(q: string): Promise<void> }).runSearch('offline');
        const scoreEl = m.contentEl.querySelector('.seek-result-score');
        expect(scoreEl).not.toBeNull();
        expect(scoreEl!.textContent).toContain('· folder +0.25');
        m.onClose();
    });
});
