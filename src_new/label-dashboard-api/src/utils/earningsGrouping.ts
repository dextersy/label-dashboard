export interface SaleRow {
  name: string;
  amount: number;
  date: string;
}

interface MatchedRow {
  original_data: { [key: string]: string };
  earning_amount: number;
  matched_product?: { id: number } | null;
  fuzzy_match_score?: number;
}

// Earning descriptions hold 255 characters, and the dashboard adds a prefix to these names
const MAX_NAMES_LENGTH = 200;

/** Adds up sales with the same item name, ignoring letter case and extra spaces. */
export const groupSalesByName = (sales: SaleRow[], date: string): SaleRow[] => {
  const groups = new Map<string, SaleRow>();
  for (const sale of sales) {
    const name = sale.name.trim().replace(/\s+/g, ' ');
    const group = groups.get(name.toLowerCase());
    if (group) group.amount += sale.amount;
    else groups.set(name.toLowerCase(), { name, amount: sale.amount, date });
  }
  return [...groups.values()].map(group => ({ ...group, amount: parseFloat(group.amount.toFixed(2)) }));
};

/**
 * Merges rows that matched the same product, such as its variations or an old name.
 * The names are kept together so that a wrong match can still be seen in the preview.
 * Rows matched to a release stay separate: they can be different items, such as a CD and a shirt.
 */
export const mergeRowsByProduct = <T extends MatchedRow>(rows: T[]): T[] => {
  const merged: T[] = [];
  const byProduct = new Map<number, { row: T; names: string[] }>();

  for (const row of rows) {
    const productId = row.matched_product?.id;
    const group = productId ? byProduct.get(productId) : undefined;
    if (group) {
      group.row.earning_amount = parseFloat((group.row.earning_amount + row.earning_amount).toFixed(2));
      group.row.fuzzy_match_score = Math.min(group.row.fuzzy_match_score ?? 0, row.fuzzy_match_score ?? 0);
      group.names.push(row.original_data.name);
      continue;
    }
    const copy = { ...row, original_data: { ...row.original_data } };
    merged.push(copy);
    if (productId) byProduct.set(productId, { row: copy, names: [row.original_data.name] });
  }

  for (const { row, names } of byProduct.values()) {
    const joined = names.join(', ');
    row.original_data.name = joined.length > MAX_NAMES_LENGTH ? `${joined.slice(0, MAX_NAMES_LENGTH - 3)}...` : joined;
    row.original_data.amount = String(row.earning_amount);
  }
  return merged;
};
