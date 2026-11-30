import { describe, it, expect } from 'vitest';
import { WGSL_SELFTEST } from './wgsl-selftest';
import { ACTIVE_MODEL_SPEC, ML97_GBQ4 } from './model-registry';
import { buildChildScript } from './iframe-runner';

describe('Seek engine load-time self-test', () => {
    it('reference matches the WGSL-supported Granite spec (or active spec if WGSL-enabled)', () => {
        const wgslSpec = ACTIVE_MODEL_SPEC.supportsWgsl ? ACTIVE_MODEL_SPEC : ML97_GBQ4;
        expect(WGSL_SELFTEST.modelId).toBe(wgslSpec.repo);
        expect(WGSL_SELFTEST.revision).toBe(wgslSpec.revision);
        expect(WGSL_SELFTEST.vec.length).toBe(wgslSpec.dim);
        const norm = Math.hypot(...WGSL_SELFTEST.vec);
        expect(norm).toBeCloseTo(1, 4);
    });

    it('is injected into the iframe, alongside the CPU-only fallback', () => {
        const s = buildChildScript('https://cdn.example/x.js', ACTIVE_MODEL_SPEC.dim);
        expect(s).toContain('const WGSL_SELFTEST = {');
        expect(s).toContain("requestedDevice === 'wgsl-wasm' ? 'wasm' : 'auto'");
    });
});
