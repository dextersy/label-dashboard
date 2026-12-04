import { ProductVariant, ProductAttributeValue, ProductAttribute } from '../models';

/**
 * Resolves a human-readable label for a product variant from its attribute values.
 * Returns undefined if variantId is null/undefined.
 */
export const resolveVariantLabel = async (variantId: number | null | undefined): Promise<string | undefined> => {
  if (!variantId) return undefined;
  const variant = await ProductVariant.findByPk(variantId, {
    include: [{
      model: ProductAttributeValue,
      as: 'attributeValues',
      include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
    }],
  });
  if (!variant) return `Variant #${variantId}`;
  const avs = (variant as any).attributeValues;
  if (!avs?.length) return `Variant #${variantId}`;
  return avs
    .slice()
    .sort((a: any, b: any) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? ''))
    .map((av: any) => av.value)
    .join(' / ');
};
