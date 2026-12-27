/**
 * Escapes a value for use inside HTML text or a quoted attribute.
 * Entities already in the text (e.g. `&amp;` in names imported from WooCommerce) are kept,
 * so they still display as the character they stand for. They can't create markup.
 */
export function escapeHtml(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
