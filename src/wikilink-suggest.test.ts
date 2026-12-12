import { describe, expect, it } from 'vitest';
import { setWikiPriority } from './wikilink-priority';
import { DEFAULT_SETTINGS } from './types';

describe('wikilink provider priority', () => {
    it('leaves the feature off unless explicitly enabled', () => {
        expect(DEFAULT_SETTINGS.wikilinkSuggestions).toBe(false);
    });
    it('promotes only our provider and restores its place even across toggles', () => {
        const core = {}, other = {}, seek = {}, late = {};
        const suggests = [core, other, seek];
        const host = { suggests };
        expect(setWikiPriority(host, seek, true)).toBe(true);
        expect(suggests[0]).toBe(seek);
        setWikiPriority(host, seek, true);
        suggests.push(late);
        setWikiPriority(host, seek, false);
        expect(suggests.map(x => [core, other, seek, late].indexOf(x))).toEqual([0, 1, 2, 3]);
    });
    it('refuses unknown, frozen or duplicate registrations without mutations', () => {
        const seek = {};
        for (const host of [null, {}, { suggests: [] }, { suggests: [seek, seek] },
            { suggests: Object.freeze([{}, seek]) }]) {
            expect(setWikiPriority(host, seek, true)).toBe(false);
        }
    });
});
