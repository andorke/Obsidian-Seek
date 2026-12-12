// Obsidian 1.12–1.15 stops at the first matching provider. The public
// registerEditorSuggest API appends providers after the core link completer.
// Keep the private registry access here and never replace other providers.
const originals = new WeakMap<object, { index: number; before?: unknown }>();

export function setWikiPriority(host: unknown, provider: object, active: boolean): boolean {
    const list = (host as { suggests?: unknown } | null)?.suggests;
    if (!Array.isArray(list) || Object.isFrozen(list) || Object.isSealed(list)) return false;
    const index = list.indexOf(provider);
    if (index < 0 || list.lastIndexOf(provider) !== index) return false;
    const old = originals.get(provider);
    if (!active && !old) return true;
    if (active && !old) originals.set(provider, { index, before: list[index - 1] });
    const previous = old?.before ? list.indexOf(old.before) : -1;
    const target = active ? 0 : previous >= 0 ? previous + (index < previous ? 0 : 1) : old!.index;
    if (index !== target) {
        list.splice(index, 1);
        list.splice(target, 0, provider);
    }
    if (!active) originals.delete(provider);
    return true;
}
