import { describe, it, expect } from 'vitest';
import {
    normalizeFolderPrefix,
    sanitizeFolderPriorities,
    matchFolderRule,
    resolveFolderBoost,
    upsertFolderPriority,
    removeFolderPriority,
    collectVaultFolders,
    buildBoostCandidateMask,
    priorityBm25Candidates,
} from './folder-priority';
import { priorityPoolCaps } from './pool';
import type { FolderPriorityRule } from './types';

describe('normalizeFolderPrefix', () => {
    it('trims slashes, backslashes, whitespace, and maps vault root to empty string', () => {
        expect(normalizeFolderPrefix('/ZETTELKASTEN/BRAIN/')).toBe('ZETTELKASTEN/BRAIN');
        expect(normalizeFolderPrefix('  \\ZETTELKASTEN\\BRAIN\\  ')).toBe('ZETTELKASTEN/BRAIN');
        expect(normalizeFolderPrefix('/')).toBe('');
        expect(normalizeFolderPrefix('   ')).toBe('');
        // macOS HFS+/APFS NFD ('И' + U+0306) must canonicalize to NFC ('Й')
        expect(normalizeFolderPrefix('БАЗА ЗНАНИ\u0418\u0306/')).toBe('БАЗА ЗНАНИЙ');
    });
});

describe('sanitizeFolderPriorities', () => {
    it('drops invalid entries, normalizes paths, and deduplicates case-insensitively (last wins)', () => {
        const cleaned = sanitizeFolderPriorities([
            null,
            { path: '', level: 'high' },
            { path: 'bad', level: 'invalid' },
            { path: '/ZETTELKASTEN/BRAIN/', level: 'low' },
            { path: 'zettelkasten/brain', level: 'high' },
            { path: 'UNSORTED WORK/', level: 'demote' },
        ]);
        expect(cleaned).toEqual([
            { path: 'zettelkasten/brain', level: 'high' },
            { path: 'UNSORTED WORK', level: 'demote' },
        ]);
    });

    it('returns empty array for non-array input', () => {
        expect(sanitizeFolderPriorities(undefined)).toEqual([]);
        expect(sanitizeFolderPriorities('BRAIN')).toEqual([]);
    });
});

describe('matchFolderRule & resolveFolderBoost', () => {
    const rules: FolderPriorityRule[] = [
        { path: 'ZETTELKASTEN', level: 'low' },
        { path: 'ZETTELKASTEN/BRAIN', level: 'high' },
        { path: 'ZETTELKASTEN/BRAIN/Archive', level: 'demote' },
        { path: 'UNSORTED WORK', level: 'demote' },
    ];

    it('uses longest-prefix match instead of stacking nested rules', () => {
        expect(matchFolderRule('ZETTELKASTEN/INBOX/note.md', rules)?.level).toBe('low');
        expect(resolveFolderBoost('ZETTELKASTEN/INBOX/note.md', rules)).toBe(0.06);

        expect(matchFolderRule('ZETTELKASTEN/BRAIN/Ideas/foo.md', rules)?.level).toBe('high');
        expect(resolveFolderBoost('ZETTELKASTEN/BRAIN/Ideas/foo.md', rules)).toBe(0.25);

        expect(matchFolderRule('ZETTELKASTEN/BRAIN/Archive/old.md', rules)?.level).toBe('demote');
        expect(resolveFolderBoost('ZETTELKASTEN/BRAIN/Archive/old.md', rules)).toBe(-0.12);
    });

    it('matches case-insensitively and enforces path-segment boundaries', () => {
        expect(resolveFolderBoost('zettelkasten/brain/Note.md', rules)).toBe(0.25);
        expect(resolveFolderBoost('ZETTELKASTEN/BRAIN2/Note.md', rules)).toBe(0.06); // matches ZETTELKASTEN, NOT BRAIN
        expect(resolveFolderBoost('UNSORTED WORKSPACE/Note.md', rules)).toBe(0);
        expect(resolveFolderBoost('RootNote.md', rules)).toBe(0);
    });

    it('matches across macOS NFD vs Android/keyboard NFC folder paths', () => {
        const cyrillicRules: FolderPriorityRule[] = [{ path: 'БАЗА ЗНАНИЙ', level: 'medium' }];
        const nfdNote = 'БАЗА ЗНАНИ\u0418\u0306/Заметка.md';
        expect(matchFolderRule(nfdNote, cyrillicRules)?.path).toBe('БАЗА ЗНАНИЙ');
        expect(resolveFolderBoost(nfdNote, cyrillicRules)).toBe(0.12);
    });
});

describe('upsertFolderPriority & removeFolderPriority', () => {
    it('updates immutably without mutating input array and ignores empty root paths', () => {
        const initial: FolderPriorityRule[] = [{ path: 'ZETTELKASTEN/BRAIN', level: 'low' }];
        const updated = upsertFolderPriority(initial, 'zettelkasten/brain/', 'high');
        expect(initial[0].level).toBe('low');
        expect(updated).toEqual([{ path: 'zettelkasten/brain', level: 'high' }]);

        const added = upsertFolderPriority(updated, 'UNSORTED WORK', 'demote');
        expect(added).toHaveLength(2);
        expect(upsertFolderPriority(added, '/', 'high')).toBe(added);

        const removed = removeFolderPriority(added, 'ZETTELKASTEN/BRAIN');
        expect(removed).toEqual([{ path: 'UNSORTED WORK', level: 'demote' }]);
        expect(added).toHaveLength(2);
    });
});

describe('collectVaultFolders', () => {
    it('collects non-hidden folders with nested markdown/base counts from vault files', () => {
        const fakeApp = {
            vault: {
                getAllLoadedFiles: () => [
                    { path: '/' },
                    { path: '.obsidian', children: [] },
                    { path: '.obsidian/plugins', children: [] },
                    { path: 'ZETTELKASTEN', children: [] },
                    { path: 'ZETTELKASTEN/BRAIN', children: [] },
                    { path: 'ZETTELKASTEN/BRAIN/Sub', children: [] },
                    { path: 'EmptyFolder', children: [] },
                    { path: 'ZETTELKASTEN/BRAIN/a.md', extension: 'md' },
                    { path: 'ZETTELKASTEN/BRAIN/Sub/b.md', extension: 'md' },
                    { path: 'ZETTELKASTEN/board.base', extension: 'base' },
                    { path: 'ZETTELKASTEN/BRAIN/img.png', extension: 'png' },
                    { path: '.trash/deleted.md', extension: 'md' },
                ],
            },
        };
        expect(collectVaultFolders(fakeApp)).toEqual([
            { path: 'EmptyFolder', noteCount: 0 },
            { path: 'ZETTELKASTEN', noteCount: 3 },
            { path: 'ZETTELKASTEN/BRAIN', noteCount: 2 },
            { path: 'ZETTELKASTEN/BRAIN/Sub', noteCount: 1 },
        ]);
    });
});

describe('buildBoostCandidateMask', () => {
    const rules: FolderPriorityRule[] = [
        { path: 'ZETTELKASTEN/BRAIN', level: 'high' },
        { path: 'ZETTELKASTEN/BRAIN/Drafts', level: 'demote' },
        { path: 'UNSORTED WORK', level: 'demote' },
    ];

    it('selects only chunks with strictly positive resolved boost AND allowed by baseMask', () => {
        const chunks = [
            { note_path: 'ZETTELKASTEN/BRAIN/good.md' },
            { note_path: 'ZETTELKASTEN/BRAIN/filtered.md' },
            { note_path: 'ZETTELKASTEN/BRAIN/Drafts/wip.md' },
            { note_path: 'UNSORTED WORK/noise.md' },
            { note_path: 'Other/plain.md' },
        ];
        const baseMask = [true, false, true, true, true];
        expect(buildBoostCandidateMask(chunks, baseMask, rules)).toEqual([
            true, false, false, false, false,
        ]);
    });

    it('returns null when no positive rules exist or no chunk matches', () => {
        expect(buildBoostCandidateMask([{ note_path: 'Other/a.md' }], null, rules)).toBeNull();
        expect(buildBoostCandidateMask([{ note_path: 'UNSORTED WORK/a.md' }], null, [
            { path: 'UNSORTED WORK', level: 'demote' },
        ])).toBeNull();
    });

    it('bounds Stage-1 priority recall caps under active pool caps', () => {
        expect(priorityPoolCaps({ binary: 200, bm25: 100, recency: 50 })).toEqual({ binary: 100, bm25: 60 });
        expect(priorityPoolCaps({ binary: 40, bm25: 30, recency: 50 })).toEqual({ binary: 40, bm25: 30 });
    });

    it('priorityBm25Candidates admits only strictly positive BM25 scores matching boostMask', () => {
        const scores = new Float64Array([0, 4.2, 0, 1.5, 9.0]);
        const boostMask = [true, true, true, false, true];
        expect(priorityBm25Candidates(scores, 60, boostMask)).toEqual([4, 1]);
        expect(priorityBm25Candidates(new Float64Array([0, 0, 0, 0, 0]), 60, boostMask)).toEqual([]);
        expect(priorityBm25Candidates(scores, 60, null)).toEqual([]);
    });
});
