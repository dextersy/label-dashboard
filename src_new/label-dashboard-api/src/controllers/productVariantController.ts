import { Request, Response } from 'express';
import {
  sequelize,
  Product,
  ProductVariant,
  ProductVariantAttribute,
  ProductAttributeValue,
  ProductAttribute,
  ProductInventory,
  ProductImage,
} from '../models';
import {
  pushVariantChangesToWooCommerce,
  pushVariantChangesToLoyverse,
  pushFullProductToWooCommerce,
  pushFullProductToLoyverse,
} from '../utils/inventorySync';
import { pushProductToLinkedLazadaListing } from '../utils/lazadaSync';

interface AuthRequest extends Request {
  user?: any;
}

const IMAGE_ATTRIBUTES = ['id', 'path', 'is_primary', 'sort_order', 'woocommerce_image_id'];

/** Load a variant with its attribute values (including attribute name) and image. */
async function loadVariantWithAttributes(variantId: number): Promise<any> {
  return ProductVariant.findByPk(variantId, {
    include: [
      {
        model: ProductAttributeValue,
        as: 'attributeValues',
        include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
      },
      {
        model: ProductImage,
        as: 'image',
        attributes: IMAGE_ATTRIBUTES,
        required: false,
      },
    ],
  });
}

/** Validate that image_id belongs to the given product (or is null). Returns error string or null. */
async function validateImageId(imageId: number | null | undefined, productId: number): Promise<string | null> {
  if (imageId == null) return null;
  const img = await ProductImage.findOne({ where: { id: imageId, product_id: productId } });
  if (!img) return 'image_id does not belong to this product';
  return null;
}

// GET /products/:id/variants — list variants with attribute values
export const getProductVariants = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const variants = await ProductVariant.findAll({
      where: { product_id: productId },
      include: [
        {
          model: ProductAttributeValue,
          as: 'attributeValues',
          include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
        },
        {
          model: ProductImage,
          as: 'image',
          attributes: IMAGE_ATTRIBUTES,
          required: false,
        },
      ],
      order: [['id', 'ASC']],
    });

    res.json(variants);
  } catch (error) {
    console.error('Get product variants error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/variants — create a variant
export const createProductVariant = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const { sku, price_override, status, attribute_value_ids, image_id } = req.body;

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    if (!(product as any).has_variants) {
      return res.status(400).json({ error: 'Product does not have variants enabled' });
    }

    // Validate attribute_value_ids: must be an array, all must belong to this product's attributes
    if (!Array.isArray(attribute_value_ids) || attribute_value_ids.length === 0) {
      return res.status(400).json({ error: 'attribute_value_ids must be a non-empty array' });
    }

    // Load all provided attribute values and verify they belong to this product
    const attrValues = await ProductAttributeValue.findAll({
      where: { id: attribute_value_ids },
      include: [{ model: ProductAttribute, as: 'attribute', where: { product_id: productId }, attributes: ['id', 'name', 'product_id'] }],
    });

    if (attrValues.length !== attribute_value_ids.length) {
      return res.status(400).json({ error: 'One or more attribute values not found or do not belong to this product' });
    }

    // Ensure at most one value per attribute
    const attributeIds = attrValues.map((v: any) => v.attribute_id);
    if (new Set(attributeIds).size !== attributeIds.length) {
      return res.status(400).json({ error: 'Each attribute can only have one value per variant' });
    }

    // Validate image_id if provided
    const imageErr = await validateImageId(image_id, productId);
    if (imageErr) return res.status(400).json({ error: imageErr });

    const variant = await sequelize.transaction(async (t) => {
      const created = await ProductVariant.create({
        product_id: productId,
        sku: sku?.trim() || null,
        price_override: price_override != null ? parseFloat(price_override) : null,
        status: status || 'active',
        image_id: image_id ?? null,
      }, { transaction: t });

      if (attribute_value_ids.length > 0) {
        await ProductVariantAttribute.bulkCreate(
          attribute_value_ids.map((avId: number) => ({ variant_id: created.id, attribute_value_id: avId })),
          { transaction: t }
        );
      }

      return created;
    });

    // Push structural change (new variant) to synced channels (best-effort, non-blocking)
    pushFullProductToWooCommerce(productId);
    pushFullProductToLoyverse(productId);
    pushProductToLinkedLazadaListing(productId);

    const full = await loadVariantWithAttributes(variant.id);
    res.status(201).json(full);
  } catch (error) {
    console.error('Create product variant error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /products/:id/variants/:vid — update a variant
export const updateProductVariant = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const variantId = parseInt(req.params.vid as string, 10);
    const { sku, price_override, status, attribute_value_ids, image_id } = req.body;

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const variant = await ProductVariant.findOne({ where: { id: variantId, product_id: productId } });
    if (!variant) {
      return res.status(404).json({ error: 'Variant not found' });
    }

    // If updating attribute values, validate them
    if (attribute_value_ids !== undefined) {
      if (!Array.isArray(attribute_value_ids) || attribute_value_ids.length === 0) {
        return res.status(400).json({ error: 'attribute_value_ids must be a non-empty array' });
      }

      const attrValues = await ProductAttributeValue.findAll({
        where: { id: attribute_value_ids },
        include: [{ model: ProductAttribute, as: 'attribute', where: { product_id: productId }, attributes: ['id', 'name', 'product_id'] }],
      });

      if (attrValues.length !== attribute_value_ids.length) {
        return res.status(400).json({ error: 'One or more attribute values not found or do not belong to this product' });
      }

      const attributeIds = attrValues.map((v: any) => v.attribute_id);
      if (new Set(attributeIds).size !== attributeIds.length) {
        return res.status(400).json({ error: 'Each attribute can only have one value per variant' });
      }
    }

    // Validate image_id if provided (allow explicit null to clear)
    if (image_id !== undefined && image_id !== null) {
      const imageErr = await validateImageId(image_id, productId);
      if (imageErr) return res.status(400).json({ error: imageErr });
    }

    await sequelize.transaction(async (t) => {
      const updates: any = {};
      if (sku !== undefined) updates.sku = sku?.trim() || null;
      if (price_override !== undefined) updates.price_override = price_override != null ? parseFloat(price_override) : null;
      if (status !== undefined) updates.status = status;
      if (image_id !== undefined) updates.image_id = image_id ?? null;
      await variant.update(updates, { transaction: t });

      if (attribute_value_ids !== undefined) {
        await ProductVariantAttribute.destroy({ where: { variant_id: variantId }, transaction: t });
        await ProductVariantAttribute.bulkCreate(
          attribute_value_ids.map((avId: number) => ({ variant_id: variantId, attribute_value_id: avId })),
          { transaction: t }
        );
      }
    });

    // Push changes to synced channels (best-effort, non-blocking)
    if (attribute_value_ids !== undefined) {
      // Attribute values changed — requires full product push (structural change)
      pushFullProductToWooCommerce(productId);
      pushFullProductToLoyverse(productId);
    } else {
      // Field-only changes — push just the variant fields
      const variantChanges: Parameters<typeof pushVariantChangesToWooCommerce>[2] = {};
      if (sku !== undefined) variantChanges.sku = sku?.trim() || null;
      if (price_override !== undefined) variantChanges.price_override = price_override != null ? parseFloat(price_override) : null;
      if (status !== undefined) variantChanges.status = status;
      if (image_id !== undefined) variantChanges.image_id = image_id ?? null;
      pushVariantChangesToWooCommerce(productId, variantId, variantChanges);
      pushVariantChangesToLoyverse(productId, variantId, variantChanges);
    }
    pushProductToLinkedLazadaListing(productId);

    const full = await loadVariantWithAttributes(variantId);
    res.json(full);
  } catch (error) {
    console.error('Update product variant error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /products/:id/variants/:vid — delete a variant (blocked if it has inventory)
export const deleteProductVariant = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const variantId = parseInt(req.params.vid as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const variant = await ProductVariant.findOne({ where: { id: variantId, product_id: productId } });
    if (!variant) {
      return res.status(404).json({ error: 'Variant not found' });
    }

    // Block if the variant has any stock
    const inventoryRows = await ProductInventory.findAll({ where: { variant_id: variantId } });
    const hasStock = (inventoryRows as any[]).some((r) => r.quantity > 0);
    if (hasStock) {
      return res.status(400).json({ error: 'Cannot delete variant: it has stock. Remove all inventory first.' });
    }

    await variant.destroy();

    // Push structural change (deleted variant) to synced channels (best-effort, non-blocking)
    pushFullProductToWooCommerce(productId);
    pushFullProductToLoyverse(productId);

    res.json({ message: 'Variant deleted' });
  } catch (error) {
    console.error('Delete product variant error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
