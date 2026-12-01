import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, STRATEGY_VALUE, strategyOf, nextStrategy } from './types';
import { isPhoneModal, formatMatchBadgePercent } from './mobile-ui';

describe('search strategy helpers', () => {
    it('maps denseWeight around 0.55 midpoint and toggles cleanly', () => {
        expect(strategyOf(DEFAULT_SETTINGS.denseWeight)).toBe('balanced');
        expect(strategyOf(0.3)).toBe('keyword');
        expect(nextStrategy(DEFAULT_SETTINGS.denseWeight)).toBe('keyword');
        expect(nextStrategy(0.3)).toBe('balanced');
        expect(STRATEGY_VALUE.balanced).toBe(DEFAULT_SETTINGS.denseWeight);
        expect(STRATEGY_VALUE.keyword).toBe(0.3);
    });
});

describe('mobile modal UI helpers', () => {
    it('enables phone bottom sheet only when mobile and not tablet', () => {
        expect(isPhoneModal(false, false)).toBe(false);
        expect(isPhoneModal(true, true)).toBe(false);
        expect(isPhoneModal(true, false)).toBe(true);
    });

    it('formats confidence badge independently of showScores but only when calibrated + text query', () => {
        expect(formatMatchBadgePercent(0.936, true, true)).toBe('94%');
        expect(formatMatchBadgePercent(0.8, false, true)).toBeNull();
        expect(formatMatchBadgePercent(0.8, true, false)).toBeNull();
        expect(formatMatchBadgePercent(null, true, true)).toBeNull();
        expect(formatMatchBadgePercent(undefined, true, true)).toBeNull();
        expect(formatMatchBadgePercent(Number.NaN, true, true)).toBeNull();
    });
});
