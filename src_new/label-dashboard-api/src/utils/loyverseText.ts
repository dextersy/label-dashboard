/** Loyverse field-length limits. */
export const LOY_MAX_SKU_LEN = 40;
export const LOY_MAX_NAME_LEN = 64;

/** Truncate a string to Loyverse's field-length limits. */
export function loyTruncate(value: string, maxLen: number): string {
  return value.length <= maxLen ? value : value.slice(0, maxLen);
}

/**
 * Convert a dashboard (HTML) description to the plain text Loyverse expects: decode
 * entities, strip tags, collapse whitespace. Also used to compare descriptions, so
 * whatever is pushed always compares as in sync.
 */
export function toLoyverseDescription(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/<[^>]*>/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}
