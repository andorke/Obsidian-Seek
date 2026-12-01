// Regression tests for co-installation & plugin-id isolation (seek-gemma vs upstream seek).
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { App } from 'obsidian';
import {
    EMBEDDING_GEMMA_300M_Q4,
    ML97_GBQ4,
    MODEL_REGISTRY,
    evictStaleModelCaches,
    shouldEvictCacheUrl,
} from './model-registry';
import {
    setPlatformStorageScope,
    setBackendOverride,
    getBackendOverride,
    recordActiveBackend,
    maybeDemoteOnCrash,
    isWebgpuDemoted,
} from './platform';
import { warmupFingerprint, warmupFingerprintKey } from './embedder';
import { iframeDomId } from './iframe-runner';
import { reportPathsFor } from './logger';
import { buildSearchDeepLink, SeekSearchModal } from './search-modal';
import { sidecarVisibleDirLabel } from './settings-tab';
import { Platform } from 'obsidian';

function installLocalStorage() {
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { for (const k of Object.keys(store)) delete store[k]; },
    });
    return store;
}

describe('co-installation isolation (seek-gemma vs upstream seek)', () => {
    let store: Record<string, string>;

    beforeEach(() => {
        store = installLocalStorage();
        setPlatformStorageScope('seek');
    });

    afterEach(() => {
        setPlatformStorageScope('seek');
    });

    it('Finding #1: SeekSearchModal opens settings tab for its own pluginId (not hardcoded seek) and builds scoped deep links', () => {
        const openedTabs: string[] = [];
        const app = new App() as unknown as Record<string, unknown>;
        app.setting = { open: vi.fn(), openTabById: (id: string) => openedTabs.push(id) };

        const modal = new SeekSearchModal(
            app as unknown as App,
            {} as never,
            {} as never,
            { ready: true, promise: Promise.resolve() },
            {} as never,
            undefined, undefined, undefined, '', null, undefined, undefined,
            'seek-gemma',
            'Seek Gemma',
        );
        (modal as unknown as { openSeekSettings(): void }).openSeekSettings();
        expect(openedTabs).toEqual(['seek-gemma']);

        expect(buildSearchDeepLink('seek-gemma', 'astorage', 'привет #тег'))
            .toBe('obsidian://seek-gemma?vault=astorage&query=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82%20%23%D1%82%D0%B5%D0%B3');
    });

    it('Finding #2: evictStaleModelCaches preserves all registered sibling repos (Granite + Gemma) while deleting unknown repos', async () => {
        const keepRepos = Object.values(MODEL_REGISTRY).map(m => m.repo);
        const gemmaUrl = `https://huggingface.co/${EMBEDDING_GEMMA_300M_Q4.repo}/resolve/main/onnx/model_q4.onnx_data`;
        const graniteUrl = `https://huggingface.co/${ML97_GBQ4.repo}/resolve/main/onnx/model_q4.onnx`;
        const staleUrl = 'https://huggingface.co/acme/old-embedder/resolve/main/onnx/model.onnx';
        expect(shouldEvictCacheUrl(gemmaUrl, keepRepos)).toBe(false);
        expect(shouldEvictCacheUrl(graniteUrl, keepRepos)).toBe(false);
        expect(shouldEvictCacheUrl(staleUrl, keepRepos)).toBe(true);

        let reqs = [gemmaUrl, graniteUrl, staleUrl].map(url => ({ url }));
        const cs = {
            has: async () => true,
            open: async () => ({
                keys: async () => reqs.slice(),
                delete: async (r: { url: string }) => {
                    const before = reqs.length;
                    reqs = reqs.filter(x => x.url !== r.url);
                    return reqs.length < before;
                },
            }),
        } as unknown as CacheStorage;

        const res = await evictStaleModelCaches(cs, keepRepos);
        expect(res).toEqual({ seen: 3, deleted: 1 });
        expect(reqs.map(r => r.url)).toEqual([gemmaUrl, graniteUrl]);
    });

    it('Finding #3: localStorage backend keys and warmup fingerprint key are isolated by pluginId', () => {
        Platform.isMobile = true;
        setPlatformStorageScope('seek-gemma');
        setBackendOverride('wasm');
        recordActiveBackend('webgpu');
        maybeDemoteOnCrash('crash-while-indexing-foreground');
        expect(getBackendOverride()).toBe('wasm');
        expect(isWebgpuDemoted()).toBe(true);
        expect(store['seek-gemma-backend-override']).toBe('wasm');
        expect(store['seek-gemma-webgpu-demoted']).toBe('1');
        expect(store['seek-backend-override']).toBeUndefined();
        expect(store['seek-webgpu-demoted']).toBeUndefined();

        setPlatformStorageScope('seek');
        expect(getBackendOverride()).toBe('auto');
        expect(isWebgpuDemoted()).toBe(false);

        expect(warmupFingerprintKey('seek')).toBe('seek:warmup-fingerprint:v1');
        expect(warmupFingerprintKey('seek-gemma')).toBe('seek-gemma:warmup-fingerprint:v1');

        const fpDefault = warmupFingerprint(EMBEDDING_GEMMA_300M_Q4.repo, 'q4', EMBEDDING_GEMMA_300M_Q4.revision, 'full');
        const fpNoGather = warmupFingerprint(EMBEDDING_GEMMA_300M_Q4.repo, 'q4', EMBEDDING_GEMMA_300M_Q4.revision, 'full', 'model_no_gather');
        expect(fpDefault).toContain('modelFile=default');
        expect(fpNoGather).toContain('modelFile=model_no_gather');
        expect(fpDefault).not.toBe(fpNoGather);
    });

    it('Finding #4: iframe DOM id and report file paths are scoped by pluginId', () => {
        expect(iframeDomId('seek')).toBe('seek-runtime-iframe');
        expect(iframeDomId('seek-gemma')).toBe('seek-gemma-runtime-iframe');

        expect(reportPathsFor('seek')).toEqual({ md: 'seek-report.md', json: 'seek-report.json' });
        expect(reportPathsFor('seek-gemma')).toEqual({ md: 'seek-gemma-report.md', json: 'seek-gemma-report.json' });
    });

    it('Finding #5: visible sidecar directory label matches manifest.name Index', () => {
        expect(sidecarVisibleDirLabel('Seek')).toBe('Seek Index');
        expect(sidecarVisibleDirLabel('Seek Gemma')).toBe('Seek Gemma Index');
    });

    it('Android/mobile search modal honors --safe-area-inset-top and header offset', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');
        const mobileBlockStart = css.indexOf('.seek-modal.seek-mobile.modal {');
        const mobileBlockEnd = css.indexOf('}', mobileBlockStart);
        const block = css.slice(mobileBlockStart, mobileBlockEnd);
        expect(block).toContain('var(--safe-area-inset-top');
        expect(block).toContain('var(--header-height');
    });

    it('Phone MD3 section defines bottom sheet, upward suggestions, 2-line snippets, and mobile settings cards without hardcoded hex colors', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');
        const marker = '/* === Mobile Material Design 3';
        const idx = css.indexOf(marker);
        expect(idx).toBeGreaterThan(-1);
        const md3Section = css.slice(idx);

        expect(md3Section).toContain('--seek-md-surface');
        expect(md3Section).toContain('--seek-md-surface-high: var(--background-secondary-alt, var(--background-secondary))');
        expect(md3Section).toContain('.seek-mobile-sheet');
        expect(md3Section).toContain('--seek-kbd-bottom');
        expect(md3Section).toContain('border-radius: 28px 28px 0 0');
        expect(md3Section).toContain('bottom: calc(100% + 8px)');
        expect(md3Section).toContain('top: auto');
        expect(md3Section).toContain('-webkit-line-clamp: 2');
        expect(md3Section).toContain('.seek-status-metrics');
        expect(md3Section).toContain('.is-phone .seek-settings .setting-item');
        expect(md3Section).not.toMatch(/#[0-9a-f]{3,8}\b/i);

        // Critical isolation invariants:
        // 1. Desktop/Tablet must never get `all: unset` on .seek-q-clear or .seek-result-linkbtn
        //    without scoping to phone or preserving display:none.
        expect(md3Section).not.toMatch(/^\s*\.seek-modal\s+\.seek-q\s+\.seek-q-clear\s*\{/m);
        expect(md3Section).not.toMatch(/^\s*\.seek-modal\s+\.seek-result-foot\s+\.seek-result-linkbtn\s*\{/m);
        expect(md3Section).toContain('.seek-modal.seek-mobile:not(.seek-tablet) .seek-q .seek-q-clear');
        expect(md3Section).toContain('.seek-modal.seek-mobile:not(.seek-tablet) .seek-result-foot .seek-result-linkbtn');

        // 2. High-specificity .seek-mobile-sheet .modal-content must not clamp min-height: 0
        //    above .seek-sugg-open / .has-results rules.
        const sheetContentMatch = md3Section.match(
            /\.modal-container\.seek-mobile-sheet\s+\.modal\.seek-modal\.seek-mobile:not\(\.seek-tablet\)\s+\.modal-content\s*\{([^}]*)\}/,
        );
        expect(sheetContentMatch).not.toBeNull();
        expect(sheetContentMatch![1]).not.toContain('min-height: 0');
        expect(md3Section).toContain('.modal-container.seek-mobile-sheet .modal.seek-modal.seek-mobile:not(.seek-tablet) .modal-content.seek-sugg-open');
    });

    it('Folder priorities settings UI styles exist for desktop and mobile without hardcoded hex colors', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'styles.css'), 'utf8');
        const fpMarker = '/* ---- Relevance: folder priorities ---- */';
        const fpIdx = css.indexOf(fpMarker);
        expect(fpIdx).toBeGreaterThan(-1);
        const fpEnd = css.indexOf('/* =', fpIdx);
        const fpDesktopSection = fpEnd > -1 ? css.slice(fpIdx, fpEnd) : css.slice(fpIdx);
        expect(fpDesktopSection).toContain('.seek-settings .seek-fp-box');
        expect(fpDesktopSection).toContain('.seek-settings .seek-fp-picker');
        expect(fpDesktopSection).toContain('.seek-settings .seek-fp-row');
        expect(fpDesktopSection).not.toMatch(/#[0-9a-f]{3,8}\b/i);

        expect(css).toContain('.is-phone .seek-settings .seek-fp-row');
    });
});
