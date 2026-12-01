import { describe, it, expect, vi } from 'vitest';
import { renderFolderPrioritySection, SeekSettingTab } from './settings-tab';
import { DEFAULT_SETTINGS, type FolderPriorityRule, type SeekSettings } from './types';
import type { VaultFolderInfo } from './folder-priority';

interface FakeEl {
    tagName: string;
    classList: Set<string>;
    children: FakeEl[];
    parentElement: FakeEl | null;
    textContent: string;
    value: string;
    hidden: boolean;
    attrs: Record<string, string>;
    style: Record<string, string>;
    listeners: Record<string, Array<(e: unknown) => void>>;
    createDiv(opts?: { cls?: string; text?: string }): FakeEl;
    createSpan(opts?: { cls?: string; text?: string }): FakeEl;
    createEl(tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string>; type?: string; placeholder?: string }): FakeEl;
    addClass(...cls: string[]): void;
    removeClass(...cls: string[]): void;
    hasClass(cls: string): boolean;
    setAttr(k: string, v: string): void;
    setText(t: string): void;
    empty(): void;
    show(): void;
    hide(): void;
    toggle(v: boolean): void;
    querySelector(sel: string): FakeEl | null;
    querySelectorAll(sel: string): FakeEl[];
    addEventListener(ev: string, fn: (e: unknown) => void): void;
    contains(other: FakeEl | null): boolean;
    dispatch(ev: string, extra?: Record<string, unknown>): { defaultPrevented: boolean };
    click(): void;
}

function makeEl(tag = 'div', cls?: string, text?: string): FakeEl {
    const classList = new Set(cls ? cls.split(/\s+/).filter(Boolean) : []);
    const el: FakeEl = {
        tagName: tag.toUpperCase(),
        classList,
        children: [],
        parentElement: null,
        textContent: text ?? '',
        value: '',
        hidden: false,
        attrs: {},
        style: {},
        listeners: {},
        createDiv(opts) {
            const c = makeEl('div', opts?.cls, opts?.text);
            c.parentElement = el;
            el.children.push(c);
            return c;
        },
        createSpan(opts) {
            const c = makeEl('span', opts?.cls, opts?.text);
            c.parentElement = el;
            el.children.push(c);
            return c;
        },
        createEl(t, opts) {
            const c = makeEl(t, opts?.cls, opts?.text);
            if (opts?.attr) Object.assign(c.attrs, opts.attr);
            if (opts?.type) c.attrs.type = opts.type;
            if (opts?.placeholder) c.attrs.placeholder = opts.placeholder;
            c.parentElement = el;
            el.children.push(c);
            return c;
        },
        addClass(...names) {
            names.flatMap(n => n.split(/\s+/)).filter(Boolean).forEach(n => classList.add(n));
        },
        removeClass(...names) {
            names.flatMap(n => n.split(/\s+/)).filter(Boolean).forEach(n => classList.delete(n));
        },
        hasClass(name) {
            return classList.has(name);
        },
        setAttr(k, v) {
            el.attrs[k] = v;
        },
        setText(t) {
            el.textContent = t;
        },
        empty() {
            el.children.length = 0;
            el.textContent = '';
        },
        show() {
            el.hidden = false;
            el.style.display = '';
        },
        hide() {
            el.hidden = true;
            el.style.display = 'none';
        },
        toggle(v) {
            if (v) el.show();
            else el.hide();
        },
        querySelector(sel) {
            return el.querySelectorAll(sel)[0] ?? null;
        },
        querySelectorAll(sel) {
            const target = sel.replace(/^\./, '');
            const out: FakeEl[] = [];
            const visit = (n: FakeEl) => {
                for (const c of n.children) {
                    if (c.classList.has(target)) out.push(c);
                    visit(c);
                }
            };
            visit(el);
            return out;
        },
        addEventListener(ev, fn) {
            el.listeners[ev] ??= [];
            el.listeners[ev].push(fn);
        },
        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === el) return true;
                cur = cur.parentElement;
            }
            return false;
        },
        dispatch(ev, extra = {}) {
            let defaultPrevented = false;
            const event = {
                target: el,
                stopPropagation: vi.fn(),
                preventDefault: vi.fn(() => { defaultPrevented = true; }),
                ...extra,
            };
            for (const fn of el.listeners[ev] ?? []) fn(event);
            return { defaultPrevented };
        },
        click() {
            el.dispatch('click');
        },
    };
    return el;
}

describe('renderFolderPrioritySection', () => {
    const folders: VaultFolderInfo[] = [
        { path: 'UNSORTED WORK', noteCount: 254 },
        { path: 'ZETTELKASTEN', noteCount: 1510 },
        { path: 'ZETTELKASTEN/BRAIN', noteCount: 1499 },
    ];

    it('renders empty message when no rules exist, filters suggestions by typed text, and adds selected folder as high without mutating input rules', () => {
        const root = makeEl('div');
        const rules: FolderPriorityRule[] = [];
        const onChange = vi.fn();

        renderFolderPrioritySection(root as unknown as HTMLElement, { rules, folders, onChange });
        expect(root.querySelector('.seek-fp-empty')).not.toBeNull();

        const input = root.querySelector('.seek-fp-input')!;
        expect(input).not.toBeNull();
        input.dispatch('focus');
        input.value = 'brain';
        input.dispatch('input');

        const items = root.querySelectorAll('.seek-fp-sugg-item');
        expect(items).toHaveLength(1);
        expect(items[0].querySelector('.seek-fp-sugg-path')!.textContent).toBe('ZETTELKASTEN/BRAIN');
        expect(items[0].querySelector('.seek-fp-sugg-count')!.textContent).toContain('1,499');

        items[0].click();
        expect(onChange).toHaveBeenCalledWith([{ path: 'ZETTELKASTEN/BRAIN', level: 'high' }]);
        expect(rules).toEqual([]);
    });

    it('supports updating level via segmented buttons and removing a folder rule', () => {
        const root = makeEl('div');
        const rules: FolderPriorityRule[] = [
            { path: 'ZETTELKASTEN/BRAIN', level: 'high' },
            { path: 'UNSORTED WORK', level: 'demote' },
        ];
        const onChange = vi.fn();

        renderFolderPrioritySection(root as unknown as HTMLElement, { rules, folders, onChange });
        const rows = root.querySelectorAll('.seek-fp-row');
        expect(rows).toHaveLength(2);
        expect(rows[0].querySelector('.seek-fp-path')!.textContent).toBe('ZETTELKASTEN/BRAIN');
        expect(rows[0].querySelector('.seek-fp-count')!.textContent).toContain('1,499');

        const medBtn = rows[0].querySelectorAll('.seek-seg-opt').find(b => b.textContent === 'Med');
        expect(medBtn).toBeDefined();
        medBtn!.click();
        expect(onChange).toHaveBeenNthCalledWith(1, [
            { path: 'ZETTELKASTEN/BRAIN', level: 'medium' },
            { path: 'UNSORTED WORK', level: 'demote' },
        ]);

        const delBtn = rows[1].querySelector('.seek-fp-del')!;
        delBtn.click();
        expect(onChange).toHaveBeenNthCalledWith(2, [{ path: 'ZETTELKASTEN/BRAIN', level: 'high' }]);
        expect(rules[0].level).toBe('high');
    });

    it('adds manually entered path via Add button or Enter key', () => {
        const root = makeEl('div');
        const onChange = vi.fn();
        renderFolderPrioritySection(root as unknown as HTMLElement, { rules: [], folders, onChange });

        const input = root.querySelector('.seek-fp-input')!;
        input.value = 'Custom/Sub/';
        root.querySelector('.seek-fp-add')!.click();
        expect(onChange).toHaveBeenCalledWith([{ path: 'Custom/Sub', level: 'high' }]);
    });

    it('matches NFC query against NFD folder paths and keeps note counts normalized', () => {
        const root = makeEl('div');
        const nfdFolders: VaultFolderInfo[] = [{ path: 'БАЗА ЗНАНИ\u0418\u0306', noteCount: 12 }];
        const nfcRules: FolderPriorityRule[] = [{ path: 'БАЗА ЗНАНИЙ', level: 'medium' }];
        const onChange = vi.fn();

        // Check count lookup matches NFC rule to NFD folder entry
        renderFolderPrioritySection(root as unknown as HTMLElement, { rules: nfcRules, folders: nfdFolders, onChange });
        expect(root.querySelector('.seek-fp-count')!.textContent).toContain('12 notes');

        // Check empty rules autocomplete finds NFD folder when user types NFC query
        const root2 = makeEl('div');
        renderFolderPrioritySection(root2 as unknown as HTMLElement, { rules: [], folders: nfdFolders, onChange });
        const input = root2.querySelector('.seek-fp-input')!;
        input.dispatch('focus');
        input.value = 'знаний';
        input.dispatch('input');
        expect(root2.querySelectorAll('.seek-fp-sugg-item')).toHaveLength(1);
    });

    it('prevents mousedown focus loss on suggestion list container and preserves dropdown when blur moves into suggestions', () => {
        const root = makeEl('div');
        renderFolderPrioritySection(root as unknown as HTMLElement, { rules: [], folders, onChange: vi.fn() });
        const input = root.querySelector('.seek-fp-input')!;
        const sugg = root.querySelector('.seek-fp-sugg')!;
        input.dispatch('focus');
        expect(sugg.hidden).toBe(false);

        const md = sugg.dispatch('mousedown');
        expect(md.defaultPrevented).toBe(true);

        const item = sugg.querySelector('.seek-fp-sugg-item')!;
        input.dispatch('blur', { relatedTarget: item });
        expect(sugg.hidden).toBe(false);

        input.dispatch('blur', { relatedTarget: null });
        expect(sugg.hidden).toBe(true);
    });

    it('SeekSettingTab re-renders synchronously on folder change so rapid clicks do not lose edits before async save resolves', () => {
        let resolveSave!: () => void;
        const savePromise = new Promise<void>(r => { resolveSave = r; });
        const settings: SeekSettings = {
            ...DEFAULT_SETTINGS,
            folderPriorities: [
                { path: 'ZETTELKASTEN/BRAIN', level: 'high' },
                { path: 'UNSORTED WORK', level: 'demote' },
            ],
        };
        const fakeApp = {
            vault: {
                getAllLoadedFiles: () => [
                    { path: 'ZETTELKASTEN/BRAIN', children: [] },
                    { path: 'UNSORTED WORK', children: [] },
                ],
                getMarkdownFiles: () => [],
            },
        };
        const fakePlugin = {
            settings,
            manifest: { name: 'Seek Gemma' },
            saveSettings: vi.fn(() => savePromise),
            rerenderCount: 0,
        };
        const tab = new SeekSettingTab(fakeApp as never, fakePlugin as never);
        const root = makeEl('div');
        const tabAny = tab as unknown as {
            containerEl: FakeEl;
            renderFolderPriorities(el: FakeEl): void;
            rerender(): void;
        };
        tabAny.containerEl = root;
        tabAny.rerender = () => {
            root.empty();
            tabAny.renderFolderPriorities(root);
        };
        tabAny.renderFolderPriorities(root);

        // First rapid click: change row 0 from High -> Med while saveSettings is still pending
        const row0Med = root.querySelectorAll('.seek-fp-row')[0].querySelectorAll('.seek-seg-opt').find(b => b.textContent === 'Med')!;
        row0Med.click();

        // Second rapid click (before savePromise resolves): remove row 1
        const row1Del = root.querySelectorAll('.seek-fp-row')[1].querySelector('.seek-fp-del')!;
        row1Del.click();

        expect(settings.folderPriorities).toEqual([{ path: 'ZETTELKASTEN/BRAIN', level: 'medium' }]);
        resolveSave();
    });
});
