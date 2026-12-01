import {
    FOLDER_PRIORITY_BOOST,
    normalizeFolderPrefix,
    sanitizeFolderPriorities,
    type FolderPriorityLevel,
    type FolderPriorityRule,
} from './types';
import { selectTopNIndices } from './select';

export { normalizeFolderPrefix, sanitizeFolderPriorities };

export interface VaultFolderInfo {
    path: string;
    noteCount: number;
}

export interface VaultFolderSource {
    vault?: {
        getAllLoadedFiles?: () => unknown[];
        getMarkdownFiles?: () => Array<{ path: string; extension?: string }>;
    };
}

function isHiddenPath(norm: string): boolean {
    return norm.split('/').some(seg => seg.startsWith('.'));
}

/** Returns the rule with the longest segment-aligned folder prefix match, or null. */
export function matchFolderRule(
    notePath: string,
    rules: readonly FolderPriorityRule[],
): FolderPriorityRule | null {
    if (!notePath || rules.length === 0) return null;
    const normNote = normalizeFolderPrefix(notePath);
    if (!normNote) return null;
    const noteLower = normNote.toLowerCase();

    let best: FolderPriorityRule | null = null;
    let bestLen = -1;
    for (const rule of rules) {
        const prefix = normalizeFolderPrefix(rule.path);
        if (!prefix) continue;
        const prefixLower = prefix.toLowerCase();
        if (noteLower === prefixLower || noteLower.startsWith(`${prefixLower}/`)) {
            if (prefixLower.length >= bestLen) {
                bestLen = prefixLower.length;
                best = { path: prefix, level: rule.level };
            }
        }
    }
    return best;
}

/** Scalar score boost (or demote penalty) for `notePath` under the active folder rules. */
export function resolveFolderBoost(
    notePath: string,
    rules: readonly FolderPriorityRule[],
): number {
    const matched = matchFolderRule(notePath, rules);
    return matched ? FOLDER_PRIORITY_BOOST[matched.level] : 0;
}

/** Inserts or updates a folder rule immutably (case-insensitive on normalized path). */
export function upsertFolderPriority(
    rules: readonly FolderPriorityRule[],
    path: string,
    level: FolderPriorityLevel,
): FolderPriorityRule[] {
    const norm = normalizeFolderPrefix(path);
    if (!norm) return rules as FolderPriorityRule[];
    const key = norm.toLowerCase();
    let replaced = false;
    const next = rules.map(r => {
        if (normalizeFolderPrefix(r.path).toLowerCase() === key) {
            replaced = true;
            return { path: norm, level };
        }
        return r;
    });
    if (!replaced) next.push({ path: norm, level });
    return next;
}

/** Removes a folder rule immutably by normalized path (case-insensitive). */
export function removeFolderPriority(
    rules: readonly FolderPriorityRule[],
    path: string,
): FolderPriorityRule[] {
    const norm = normalizeFolderPrefix(path).toLowerCase();
    if (!norm) return [...rules];
    return rules.filter(r => normalizeFolderPrefix(r.path).toLowerCase() !== norm);
}

/** Lists non-hidden folders in the vault along with nested markdown/Base note counts. */
export function collectVaultFolders(app: VaultFolderSource): VaultFolderInfo[] {
    const entries = app?.vault?.getAllLoadedFiles?.() ?? app?.vault?.getMarkdownFiles?.() ?? [];
    const counts = new Map<string, number>();

    for (const raw of entries) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as { path?: unknown; children?: unknown; extension?: unknown };
        if (typeof entry.path !== 'string') continue;
        const norm = normalizeFolderPrefix(entry.path);
        if (!norm || isHiddenPath(norm)) continue;

        if (Array.isArray(entry.children)) {
            if (!counts.has(norm)) counts.set(norm, 0);
            continue;
        }

        const ext = typeof entry.extension === 'string'
            ? entry.extension.toLowerCase()
            : norm.endsWith('.md')
                ? 'md'
                : norm.endsWith('.base')
                    ? 'base'
                    : '';
        if (ext !== 'md' && ext !== 'base') continue;

        let idx = norm.indexOf('/');
        while (idx !== -1) {
            const parent = norm.slice(0, idx);
            if (parent && !isHiddenPath(parent)) {
                counts.set(parent, (counts.get(parent) ?? 0) + 1);
            }
            idx = norm.indexOf('/', idx + 1);
        }
    }

    return Array.from(counts.entries())
        .map(([path, noteCount]) => ({ path, noteCount }))
        .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Builds a Stage-1 guarantee mask selecting chunks allowed by `baseMask` whose
 * resolved folder boost is strictly positive. Returns `null` when nothing qualifies.
 */
export function buildBoostCandidateMask(
    chunks: ReadonlyArray<{ note_path: string }>,
    baseMask: boolean[] | null | undefined,
    rules: readonly FolderPriorityRule[],
): boolean[] | null {
    if (!rules || rules.length === 0) return null;
    if (!rules.some(r => FOLDER_PRIORITY_BOOST[r.level] > 0)) return null;

    const mask = new Array<boolean>(chunks.length);
    let any = false;
    for (let i = 0; i < chunks.length; i++) {
        const allowed = (!baseMask || baseMask[i]) && resolveFolderBoost(chunks[i].note_path, rules) > 0;
        mask[i] = allowed;
        if (allowed) any = true;
    }
    return any ? mask : null;
}

/** Picks up to `limit` positive-BM25 chunks within `boostMask` (skips zero-score noise). */
export function priorityBm25Candidates(
    scores: Float64Array,
    limit: number,
    boostMask: boolean[] | null,
): number[] {
    if (!boostMask || limit <= 0) return [];
    return selectTopNIndices(scores.length, limit, i => scores[i], i => boostMask[i] && scores[i] > 0);
}
