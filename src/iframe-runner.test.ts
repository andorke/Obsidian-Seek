import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    IframeRunner,
    buildChildScript,
    formatQueryText,
    createSentenceEmbeddingRunner,
} from './iframe-runner';
import { ACTIVE_MODEL_SPEC } from './model-registry';

// F5 — per-RPC timeout. A jetsam-killed iframe child never replies; without the
// timeout the parent promise hangs forever, stranding the embed catch's
// recycle+retry (search.ts embedOneBatch). We can't build a real srcdoc iframe in
// the node test env, so inject a live-looking iframe whose contentWindow.postMessage
// is a no-op (the child never answers) and drive the timer with fake timers.
afterEach(() => { vi.useRealTimers(); });

function withDeadIframe(): IframeRunner {
    const r = new IframeRunner();
    (r as unknown as { iframe: { contentWindow: { postMessage: () => void } } }).iframe = {
        contentWindow: { postMessage: () => { /* child never replies */ } },
    };
    return r;
}

describe('IframeRunner per-RPC timeout (F5)', () => {
    it('rejects a never-answered embedBatch with a recoverable TIMEOUT error', async () => {
        vi.useFakeTimers();
        const r = withDeadIframe();
        const p = r.embedBatch(['hello']);
        // tagged TIMEOUT (not DISPOSED) so the embed catch recycles+retries.
        const assertion = expect(p).rejects.toMatchObject({ code: 'TIMEOUT' });
        await vi.advanceTimersByTimeAsync(60_001);   // RPC_TIMEOUT_MS + 1
        await assertion;
    });

    it('a load RPC uses the longer ceiling (still pending past the embed timeout)', async () => {
        vi.useFakeTimers();
        const r = withDeadIframe();
        const p = r.load('some/repo', 'wasm', 'q4', true);
        let settled = false;
        p.then(() => { settled = true; }, () => { settled = true; });
        await vi.advanceTimersByTimeAsync(60_001);   // past the 60s embed ceiling
        expect(settled).toBe(false);                 // load gets LOAD_RPC_TIMEOUT_MS (180s), not 60s
        const assertion = expect(p).rejects.toMatchObject({ code: 'TIMEOUT' });
        await vi.advanceTimersByTimeAsync(120_001);   // total > 180s
        await assertion;
    });

    it('an uninitialized runner rejects immediately, not via the timeout', async () => {
        const r = new IframeRunner();   // no iframe injected
        await expect(r.embedBatch(['x'])).rejects.toThrow(/not initialized/);
    });
});

// Iframe child's RPC dispatch runs inside a srcdoc'd module script, which we
// can't execute in the node test env — so assert on the emitted source text
// that the child rejects postMessage events not sourced from window.parent
// before it ever reaches the RPC dispatcher (mirrors the parent-side
// `event.source !== this.iframe.contentWindow` guard in buildIframe()).
describe('iframe child message handler — source check', () => {
    it('gates RPC dispatch on event.source === window.parent', () => {
        const script = buildChildScript('https://example.com/cdn', 384);
        const handlerStart = script.indexOf("addEventListener('message', async (event)");
        expect(handlerStart).toBeGreaterThan(-1);
        const guardIdx = script.indexOf('event.source !== window.parent', handlerStart);
        const dispatchIdx = script.indexOf("data.type === 'load'", handlerStart);
        expect(guardIdx).toBeGreaterThan(handlerStart);
        expect(guardIdx).toBeLessThan(dispatchIdx);
    });
});

// tx.js pins non-WebKit engines to the asyncify ORT build for EVERY device,
// but that build has no CPU GatherBlockQuantized kernel — a device:'wasm'
// session can never load the shipped GBQ4 model on it (the r/ObsidianMD
// desktop failure; also all of Android). The child must rewrite the asyncify
// pin back to the plain build on BOTH wasm attempts (initial + SIMD retry).
describe('iframe child WASM path — plain-glue pin (CPU GBQ kernel)', () => {
    it('emits the asyncify→plain wasmPaths rewrite and applies it on the wasm path', () => {
        const script = buildChildScript('https://example.com/cdn', 384);
        // The override rewrites BOTH the .mjs glue and the .wasm binary.
        expect(script).toContain("'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.mjs'");
        expect(script).toContain("'ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.wasm'");
        // Applied on the wasm fallback: initial attempt + the 'no available
        // backend' SIMD retry each get a fresh module instance, so each must
        // re-apply the override. Match the call-site text (assignment form),
        // not the bare identifier — indexOf on the identifier alone would
        // count the function DECLARATION as the first hit and pass even if
        // the retry-path re-application were deleted.
        const first = script.indexOf('wasmGlue = overrideGlueForWasm(env)');
        const second = script.indexOf('wasmGlue = overrideGlueForWasm(env)', first + 1);
        expect(first).toBeGreaterThan(-1);
        expect(second).toBeGreaterThan(first);
    });

    it('no-ops when wasmPaths is not the asyncify pin (WebKit plain path)', () => {
        const script = buildChildScript('https://example.com/cdn', 384);
        const fnStart = script.indexOf('function overrideGlueForWasm');
        expect(fnStart).toBeGreaterThan(-1);
        const guardIdx = script.indexOf("includes('ort-wasm-simd-threaded.asyncify.mjs')", fnStart);
        const rewriteIdx = script.indexOf('wp.mjs = ', fnStart);
        expect(guardIdx).toBeGreaterThan(fnStart);
        expect(guardIdx).toBeLessThan(rewriteIdx);
    });
});

// When 'auto' falls through to WASM and WASM ALSO fails, the child must not
// throw only the terminal wasm error — that discards webgpuError before
// loadModel can return a LoadResult, so the diagnostic report shows the wasm
// session error but never WHY WebGPU fell back (the blind spot in the
// r/ObsidianMD report). Assert the emitted child preserves both causes, on
// both wasm attempts.
describe('iframe child WASM fallback — preserves the WebGPU failure cause', () => {
    it('re-throws with both webgpu and wasm error context when webgpu was attempted', () => {
        const script = buildChildScript('https://example.com/cdn', 384);
        // The combined throw fires only when a WebGPU attempt recorded an error.
        expect(script).toContain('webgpuAttempted && webgpuError');
        expect(script).toContain('model load failed on both paths');
        expect(script).toMatch(/webgpu: '\s*\+\s*webgpuError/);
        // Both the initial wasm attempt and the SIMD retry route their
        // failures through the combining helper.
        const first = script.indexOf('wasmFail(e)');
        const second = script.indexOf('wasmFail(e2)');
        expect(first).toBeGreaterThan(-1);
        expect(second).toBeGreaterThan(first);
    });
});

// A WebGPU call that hangs (rather than rejects) must not strand the Seek-engine
// load until the parent's 180 s RPC timeout: each GPU step is bounded so the
// load throws and loadModel falls back to ORT WASM (Android WebView drivers).
describe('iframe child Seek engine — bounded GPU steps', () => {
    const script = buildChildScript('https://example.com/cdn', 384);

    it('bounds adapter, device, encoder create and self-test, not the weight download', () => {
        const fnStart = script.indexOf('async function loadWgsl');
        const body = script.slice(fnStart, script.indexOf('async function loadModel', fnStart));
        expect(body).toContain("gpuStep(navigator.gpu.requestAdapter(), 'requestAdapter')");
        expect(body).toContain("gpuStep(deviceP, 'requestDevice')");
        expect(body).toContain("'encoder create'");
        expect(body).toContain("gpuStep(enc.embed([WGSL_SELFTEST.ids]), 'self-test')");
        expect(body).not.toMatch(/gpuStep\(\s*wgslFetch/);
        // A device that resolves after its timeout is released.
        expect(body).toContain('deviceP.then((d) => { try { d.destroy(); }');
    });

    it('gpuStep rejects a hung promise and passes a settled one through', async () => {
        const start = script.indexOf('function gpuStep');
        const end = script.indexOf('\n}\n', start) + 2;
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const gpuStep = new Function('WGSL_GPU_STEP_MS', script.slice(start, end) + '\nreturn gpuStep;')(20000) as
            (p: Promise<unknown>, label: string, ms?: number) => Promise<unknown>;
        await expect(gpuStep(new Promise(() => {}), 'requestDevice', 20)).rejects.toThrow('WGSL requestDevice timed out after 20 ms');
        await expect(gpuStep(Promise.resolve('dev'), 'requestDevice', 20)).resolves.toBe('dev');
    });
});

describe('EmbeddingGemma runtime helpers (sentence_embedding + query prefix)', () => {
    it('formatQueryText prepends prefix when non-empty and leaves text unchanged when empty', () => {
        expect(formatQueryText('как починить vpn', 'task: search result | query: '))
            .toBe('task: search result | query: как починить vpn');
        expect(formatQueryText('как починить vpn', '')).toBe('как починить vpn');
    });

    it('createSentenceEmbeddingRunner reads outputs.sentence_embedding and disposes inputs + last_hidden_state', async () => {
        const disposed: string[] = [];
        const mkTensor = (tag: string, data: Float32Array, dims: number[]) => ({
            data,
            dims,
            dispose: () => { disposed.push(tag); },
        });
        const inputIds = mkTensor('input_ids', new Float32Array([1, 2]), [1, 2]);
        const attnMask = mkTensor('attention_mask', new Float32Array([1, 1]), [1, 2]);
        const lastHidden = mkTensor('last_hidden_state', new Float32Array([9, 9, 9]), [1, 2, 3]);
        const sentEmb = mkTensor('sentence_embedding', new Float32Array([0.5, 0.5, 0.5]), [1, 3]);

        const tokenizer = vi.fn(async () => ({ input_ids: inputIds, attention_mask: attnMask }));
        const model = vi.fn(async () => ({ last_hidden_state: lastHidden, sentence_embedding: sentEmb }));

        const runner = createSentenceEmbeddingRunner(model, tokenizer);
        expect(runner.tokenizer).toBe(tokenizer);
        expect(runner.model).toBe(model);

        const out = await runner(['привет'], { padding: true, truncation: true, max_length: 32 });
        expect(out).toBe(sentEmb);
        expect(disposed).toEqual(['input_ids', 'attention_mask', 'last_hidden_state']);
        out.dispose?.();
        expect(disposed).toContain('sentence_embedding');
    });

    it('createSentenceEmbeddingRunner throws explicitly if sentence_embedding is missing (never falls back to last_hidden_state)', async () => {
        const disposed: string[] = [];
        const mkTensor = (tag: string) => ({
            data: new Float32Array([1]),
            dims: [1, 1],
            dispose: () => { disposed.push(tag); },
        });
        const tokenizer = vi.fn(async () => ({ input_ids: mkTensor('input_ids'), attention_mask: mkTensor('attention_mask') }));
        const model = vi.fn(async () => ({ last_hidden_state: mkTensor('last_hidden_state') }));

        const runner = createSentenceEmbeddingRunner(model, tokenizer);
        await expect(runner(['привет'], { padding: true, truncation: true, max_length: 32 }))
            .rejects.toThrow(/sentence_embedding output missing/);
        expect(disposed).toEqual(['input_ids', 'attention_mask', 'last_hidden_state']);
    });

    it('emitted iframe child injects Gemma spec constants, applies QUERY_PREFIX before bucketing, and tries model_no_gather on WebGPU', () => {
        const script = buildChildScript('https://example.com/cdn', ACTIVE_MODEL_SPEC.dim);
        expect(script).toContain('const OUTPUT_DIM = 768;');
        expect(script).toContain('const OUTPUT_MODE = "sentence_embedding";');
        expect(script).toContain('const SUPPORTS_WGSL = false;');
        expect(script).toContain('const WEBGPU_MODEL_FILE_NAME = "model_no_gather";');
        expect(script).toContain('const QUERY_PREFIX = "task: search result | query: ";');

        // QUERY_PREFIX must be applied BEFORE tokenizing for selectQueryBucket.
        const embedStart = script.indexOf('async function embedText(text)');
        const embedEnd = script.indexOf('async function embedBatch', embedStart);
        const embedBody = script.slice(embedStart, embedEnd);
        const prefixIdx = embedBody.indexOf('formatQueryText(text, QUERY_PREFIX)');
        const tokIdx = embedBody.indexOf('pipeline.tokenizer(queryText)');
        expect(prefixIdx).toBeGreaterThan(-1);
        expect(tokIdx).toBeGreaterThan(prefixIdx);

        // tryWebgpu attempts WEBGPU_MODEL_FILE_NAME before falling back to stock model_q4.
        const gpuStart = script.indexOf('async function tryWebgpu');
        const gpuEnd = script.indexOf('async function loadWgsl', gpuStart);
        const gpuBody = script.slice(gpuStart, gpuEnd);
        expect(gpuBody).toContain('WEBGPU_MODEL_FILE_NAME');
        expect(gpuBody).toContain('opts.model_file_name');

        // Emitted child script parses cleanly as JS (catches stray template escapes/syntax bugs).
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        expect(() => new Function(script)).not.toThrow();

        // Emitted createSentenceEmbeddingRunner behaves identically inside the iframe realm.
        const fnStart = script.indexOf('function createSentenceEmbeddingRunner');
        const fnEnd = script.indexOf('\n// Dtype ladder', fnStart);
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const emittedFactory = new Function(script.slice(fnStart, fnEnd) + '\nreturn createSentenceEmbeddingRunner;')() as typeof createSentenceEmbeddingRunner;
        expect(typeof emittedFactory).toBe('function');
    });
});
