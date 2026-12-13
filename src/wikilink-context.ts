import type { Editor, EditorPosition } from 'obsidian';

export interface WikiTarget {
    from: number;
    to: number;
    query: string;
    alias?: string;
    aliasSeparator?: '\\|';
}

function escaped(line: string, at: number): boolean {
    let slashes = 0;
    while (line[--at] === '\\') slashes++;
    return slashes % 2 !== 0;
}

// Only the current wiki target. Leave the suffix of an unfinished line alone.
export function parseWikiTarget(line: string, ch: number): WikiTarget | null {
    if (ch < 2 || ch > line.length) return null;
    const from = line.lastIndexOf('[[', ch - 2);
    if (from < 0 || escaped(line, from) || line[from - 1] === '!' || line[from - 1] === '[') return null;
    if (/[\[\]#^|]/.test(line.slice(from + 2, ch))) return null;

    let ticks = 0;
    for (const run of line.slice(0, from).matchAll(/`+/g)) {
        if (escaped(line, run.index!)) continue;
        if (!ticks) ticks = run[0].length;
        else if (ticks === run[0].length) ticks = 0;
    }
    if (ticks) return null;

    const rest = line.slice(ch);
    const tail = /^([^\[\]]*)\]\]/.exec(rest);
    const end = tail ? ch + tail[1].length : ch;
    const inner = line.slice(from + 2, end);
    const bar = inner.indexOf('|');
    const tableAlias = bar > 0 && escaped(inner, bar);
    const query = bar < 0 ? inner : inner.slice(0, tableAlias ? bar - 1 : bar);
    if (/[#^]/.test(query)) return null;
    const to = tail ? end + 2 : ch + (rest.startsWith(']') ? 1 : 0);
    const target: WikiTarget = { from, to, query };
    if (bar >= 0) target.alias = inner.slice(bar + 1);
    if (tableAlias) target.aliasSeparator = '\\|';
    return target;
}

// Consult Obsidian's live CM6 tree rather than cached file metadata (unsaved
// fences). Older/non-CM editors use the line scan only inside an open target.
export function insideCode(editor: Editor, at: EditorPosition): boolean {
    const cm = (editor as Editor & { cm?: { state: unknown } }).cm;
    if (cm?.state) {
        try {
            const { syntaxTree } = require('@codemirror/language');
            const pos = editor.posToOffset(at);
            const tree = syntaxTree(cm.state);
            if (tree.length >= pos) {
                for (let n = tree.resolveInner(pos, -1); n; n = n.parent) {
                    if (/codeblock|inline-code|inlinecode|fencedcode/i.test(n.name)) return true;
                }
                return false;
            }
        } catch {
            /* No language package in this host. */
        }
    }
    let fence = '';
    for (let i = 0; i <= at.line; i++) {
        const match = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(editor.getLine(i));
        if (!match) continue;
        if (!fence) fence = match[1];
        else if (match[1].startsWith(fence) && !match[2].trim()) fence = '';
    }
    return !!fence;
}
