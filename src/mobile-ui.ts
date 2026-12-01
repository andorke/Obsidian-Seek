/**
 * Returns true only for handheld phones (mobile viewport excluding tablets,
 * which keep the centered column modal layout).
 */
export function isPhoneModal(isMobile: boolean, isTablet: boolean): boolean {
    return isMobile && !isTablet;
}

/**
 * Formats the mobile confidence pill (e.g. "94%") only when a text query was
 * scored against a calibrated corpus; returns null when hidden.
 */
export function formatMatchBadgePercent(
    strength: number | null | undefined,
    hasTextQuery: boolean,
    scoresMeaningful: boolean,
): string | null {
    if (!scoresMeaningful || !hasTextQuery || strength == null || !Number.isFinite(strength)) return null;
    const clamped = Math.max(0, Math.min(1, strength));
    return `${Math.round(clamped * 100)}%`;
}
