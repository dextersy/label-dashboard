import { Request, Response } from 'express';
import { Op, Transaction } from 'sequelize';
import { pushInventoryToChannels } from '../utils/inventorySync';
import { sendOutOfStockNotification } from '../utils/emailService';
import {
  sequelize,
  Product,
  Location,
  ProductInventory,
  InventoryTransaction,
  ProductVariant,
  ProductAttributeValue,
  ProductAttribute,
  User,
} from '../models';

interface AuthRequest extends Request {
  user?: any;
}

/** Ensure a ProductInventory row exists for the given product+location+(variant); return it. */
async function getOrCreateInventory(
  productId: number,
  locationId: number,
  variantId: number | null,
  t: Transaction
): Promise<InstanceType<typeof ProductInventory>> {
  // Use findOne + create pattern to work correctly with partial unique indexes
  let row = await (ProductInventory as any).findOne({
    where: { product_id: productId, location_id: locationId, variant_id: variantId ?? null },
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!row) {
    row = await (ProductInventory as any).create(
      { product_id: productId, location_id: locationId, variant_id: variantId ?? null, quantity: 0 },
      { transaction: t }
    );
  }
  return row;
}

/** Validate a variant_id against a product, returning the variant or throwing a {status,message} error. */
async function resolveVariant(productId: number, variantId: number): Promise<any> {
  const variant = await ProductVariant.findOne({ where: { id: variantId, product_id: productId } });
  if (!variant) throw { status: 404, message: 'Variant not found' };
  return variant;
}

// GET /products/:id/inventory
export const getProductInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const locations = await Location.findAll({
      where: { brand_id: brandId },
      order: [['is_default', 'DESC'], ['name', 'ASC']],
    });

    if (!(product as any).has_variants) {
      // Non-variant product: return flat location list (variant_id IS NULL rows only)
      const inventoryRows = await ProductInventory.findAll({
        where: { product_id: productId, variant_id: null },
      });
      const inventoryMap = new Map((inventoryRows as any[]).map((r) => [r.location_id, r.quantity]));
      const locationData = locations.map((loc: any) => ({
        location: loc,
        quantity: inventoryMap.get(loc.id) ?? 0,
      }));
      const totalQuantity = locationData.reduce((sum, r) => sum + r.quantity, 0);
      return res.json({ product_id: productId, has_variants: false, total_quantity: totalQuantity, locations: locationData });
    }

    // Variant product: return per-variant data
    const variants = await ProductVariant.findAll({
      where: { product_id: productId },
      include: [
        {
          model: ProductAttributeValue,
          as: 'attributeValues',
          include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
        },
      ],
      order: [['id', 'ASC']],
    });

    const inventoryRows = await ProductInventory.findAll({
      where: { product_id: productId, variant_id: { [Op.ne]: null } },
    });

    // Build a map: variant_id -> location_id -> quantity
    const variantLocationMap = new Map<number, Map<number, number>>();
    for (const row of inventoryRows as any[]) {
      if (!variantLocationMap.has(row.variant_id)) {
        variantLocationMap.set(row.variant_id, new Map());
      }
      variantLocationMap.get(row.variant_id)!.set(row.location_id, row.quantity);
    }

    let totalQuantity = 0;
    const variantData = variants.map((variant: any) => {
      const locMap = variantLocationMap.get(variant.id) ?? new Map();
      const locationData = locations.map((loc: any) => ({
        location: loc,
        quantity: locMap.get(loc.id) ?? 0,
      }));
      const variantTotal = locationData.reduce((sum, r) => sum + r.quantity, 0);
      totalQuantity += variantTotal;
      return { variant, total_quantity: variantTotal, locations: locationData };
    });

    res.json({ product_id: productId, has_variants: true, total_quantity: totalQuantity, variants: variantData });
  } catch (error) {
    console.error('Get product inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/inventory/adjust
export const adjustInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const userId = req.user.id;
    const productId = parseInt(req.params.id as string, 10);
    const { location_id, quantity_change, notes, variant_id } = req.body;

    if (!location_id || quantity_change === undefined || quantity_change === null) {
      return res.status(400).json({ error: 'location_id and quantity_change are required' });
    }

    const change = parseInt(quantity_change, 10);
    if (isNaN(change) || change === 0) {
      return res.status(400).json({ error: 'quantity_change must be a non-zero integer' });
    }

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const location = await Location.findOne({ where: { id: location_id, brand_id: brandId } });
    if (!location) return res.status(404).json({ error: 'Location not found' });

    // Variant validation
    const hasVariants = (product as any).has_variants;
    let resolvedVariantId: number | null = null;

    if (hasVariants) {
      if (!variant_id) return res.status(400).json({ error: 'variant_id is required for products with variants' });
      await resolveVariant(productId, parseInt(variant_id, 10));
      resolvedVariantId = parseInt(variant_id, 10);
    } else if (variant_id) {
      return res.status(400).json({ error: 'variant_id cannot be used on products without variants' });
    }

    const result = await sequelize.transaction(async (t) => {
      const inventory = await getOrCreateInventory(productId, location_id, resolvedVariantId, t);
      const newQuantity = (inventory as any).quantity + change;

      if (newQuantity < 0) {
        throw { status: 400, message: `Insufficient stock. Current quantity: ${(inventory as any).quantity}` };
      }

      (inventory as any).quantity = newQuantity;
      await (inventory as any).save({ transaction: t });

      const transaction = await InventoryTransaction.create({
        product_id: productId,
        location_id: location_id,
        variant_id: resolvedVariantId,
        type: 'adjustment',
        quantity_change: change,
        quantity_after: newQuantity,
        notes: notes?.trim() || null,
        created_by_user_id: userId,
      } as any, { transaction: t });

      return { inventory, transaction };
    });

    // Push to external channels after the DB transaction commits (best-effort, non-blocking)
    pushInventoryToChannels(productId, parseInt(location_id, 10), resolvedVariantId, (result.inventory as any).quantity);

    // Notify brand admins if stock just reached zero
    if ((result.inventory as any).quantity === 0) {
      let variantLabel: string | undefined;
      if (resolvedVariantId) {
        const variant = await ProductVariant.findByPk(resolvedVariantId, {
          include: [{
            model: ProductAttributeValue,
            as: 'attributeValues',
            include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
          }],
        });
        if (variant) {
          const avs = (variant as any).attributeValues;
          variantLabel = avs?.length
            ? avs.slice().sort((a: any, b: any) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? '')).map((av: any) => av.value).join(' / ')
            : `Variant #${resolvedVariantId}`;
        }
      }
      sendOutOfStockNotification({
        brandId: (product as any).brand_id,
        productId,
        productName: (product as any).name,
        locationName: (location as any).name,
        variantLabel,
      });
    }

    res.json({
      location_id,
      variant_id: resolvedVariantId,
      quantity: (result.inventory as any).quantity,
      transaction: result.transaction,
    });
  } catch (error: any) {
    if (error?.status === 400 || error?.status === 404) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Adjust inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/inventory/transfer
export const transferInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const userId = req.user.id;
    const productId = parseInt(req.params.id as string, 10);
    const { from_location_id, to_location_id, quantity, notes, variant_id } = req.body;

    if (!from_location_id || !to_location_id || !quantity) {
      return res.status(400).json({ error: 'from_location_id, to_location_id, and quantity are required' });
    }

    if (from_location_id === to_location_id) {
      return res.status(400).json({ error: 'Source and destination locations must be different' });
    }

    const qty = parseInt(quantity, 10);
    if (isNaN(qty) || qty <= 0) {
      return res.status(400).json({ error: 'quantity must be a positive integer' });
    }

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const [fromLocation, toLocation] = await Promise.all([
      Location.findOne({ where: { id: from_location_id, brand_id: brandId } }),
      Location.findOne({ where: { id: to_location_id, brand_id: brandId } }),
    ]);

    if (!fromLocation) return res.status(404).json({ error: 'Source location not found' });
    if (!toLocation) return res.status(404).json({ error: 'Destination location not found' });

    // Variant validation
    const hasVariants = (product as any).has_variants;
    let resolvedVariantId: number | null = null;

    if (hasVariants) {
      if (!variant_id) return res.status(400).json({ error: 'variant_id is required for products with variants' });
      await resolveVariant(productId, parseInt(variant_id, 10));
      resolvedVariantId = parseInt(variant_id, 10);
    } else if (variant_id) {
      return res.status(400).json({ error: 'variant_id cannot be used on products without variants' });
    }

    const result = await sequelize.transaction(async (t) => {
      const fromInventory = await getOrCreateInventory(productId, from_location_id, resolvedVariantId, t);
      const toInventory = await getOrCreateInventory(productId, to_location_id, resolvedVariantId, t);

      const fromQty = (fromInventory as any).quantity;
      if (fromQty < qty) {
        throw { status: 400, message: `Insufficient stock at source location. Available: ${fromQty}` };
      }

      const fromAfter = fromQty - qty;
      const toAfter = (toInventory as any).quantity + qty;

      (fromInventory as any).quantity = fromAfter;
      (toInventory as any).quantity = toAfter;

      await (fromInventory as any).save({ transaction: t });
      await (toInventory as any).save({ transaction: t });

      const transferNote = notes?.trim() || null;

      const [outTx, inTx] = await Promise.all([
        InventoryTransaction.create({
          product_id: productId,
          location_id: from_location_id,
          related_location_id: to_location_id,
          variant_id: resolvedVariantId,
          type: 'transfer_out',
          quantity_change: -qty,
          quantity_after: fromAfter,
          notes: transferNote,
          created_by_user_id: userId,
        } as any, { transaction: t }),
        InventoryTransaction.create({
          product_id: productId,
          location_id: to_location_id,
          related_location_id: from_location_id,
          variant_id: resolvedVariantId,
          type: 'transfer_in',
          quantity_change: qty,
          quantity_after: toAfter,
          notes: transferNote,
          created_by_user_id: userId,
        } as any, { transaction: t }),
      ]);

      return { fromInventory, toInventory, outTx, inTx };
    });

    // Push updated quantities to external channels for both affected locations
    pushInventoryToChannels(productId, parseInt(from_location_id, 10), resolvedVariantId, (result.fromInventory as any).quantity);
    pushInventoryToChannels(productId, parseInt(to_location_id, 10), resolvedVariantId, (result.toInventory as any).quantity);

    // Notify brand admins if the source location just reached zero
    if ((result.fromInventory as any).quantity === 0) {
      let variantLabel: string | undefined;
      if (resolvedVariantId) {
        const variant = await ProductVariant.findByPk(resolvedVariantId, {
          include: [{ model: ProductAttribute, as: 'attributeValues', through: { attributes: [] } }],
        });
        if (variant) {
          const avs = (variant as any).attributeValues;
          variantLabel = avs?.length
            ? avs.slice().sort((a: any, b: any) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? '')).map((av: any) => av.value).join(' / ')
            : `Variant #${resolvedVariantId}`;
        }
      }
      sendOutOfStockNotification({
        brandId: (product as any).brand_id,
        productId,
        productName: (product as any).name,
        locationName: (fromLocation as any).name,
        variantLabel,
      });
    }

    res.json({
      from_location_id,
      to_location_id,
      variant_id: resolvedVariantId,
      quantity_transferred: qty,
      from_quantity_after: (result.fromInventory as any).quantity,
      to_quantity_after: (result.toInventory as any).quantity,
    });
  } catch (error: any) {
    if (error?.status === 400 || error?.status === 404) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Transfer inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /products/:id/inventory/history
export const getInventoryHistory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const locationId = req.query.location_id ? parseInt(req.query.location_id as string, 10) : undefined;
    const variantId = req.query.variant_id ? parseInt(req.query.variant_id as string, 10) : undefined;
    const limit = Math.min(parseInt(req.query.limit as string || '50', 10), 200);
    const offset = parseInt(req.query.offset as string || '0', 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    if (locationId) {
      const location = await Location.findOne({ where: { id: locationId, brand_id: brandId } });
      if (!location) return res.status(404).json({ error: 'Location not found' });
    }

    const where: any = { product_id: productId };
    if (locationId) where.location_id = locationId;
    if (variantId !== undefined) where.variant_id = variantId;

    const { count, rows } = await InventoryTransaction.findAndCountAll({
      where,
      include: [
        { model: Location, as: 'location', attributes: ['id', 'name'] },
        { model: Location, as: 'relatedLocation', attributes: ['id', 'name'] },
        { model: User, as: 'createdByUser', attributes: ['id', 'username', 'email_address'], required: false },
      ],
      order: [['created_at', 'DESC']],
      limit,
      offset,
    });

    res.json({ total: count, transactions: rows });
  } catch (error) {
    console.error('Get inventory history error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /locations/:id/inventory/history
export const getLocationInventoryHistory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const locationId = parseInt(req.params.id as string, 10);
    const productId = req.query.product_id ? parseInt(req.query.product_id as string, 10) : undefined;
    const limit = Math.min(parseInt(req.query.limit as string || '50', 10), 200);
    const offset = parseInt(req.query.offset as string || '0', 10);

    const location = await Location.findOne({ where: { id: locationId, brand_id: brandId } });
    if (!location) return res.status(404).json({ error: 'Location not found' });

    const where: any = { location_id: locationId };
    if (productId !== undefined) where.product_id = productId;

    const { count, rows } = await InventoryTransaction.findAndCountAll({
      where,
      include: [
        { model: Location, as: 'location', attributes: ['id', 'name'] },
        { model: Location, as: 'relatedLocation', attributes: ['id', 'name'] },
        { model: User, as: 'createdByUser', attributes: ['id', 'username', 'email_address'], required: false },
        {
          model: Product,
          as: 'product',
          attributes: ['id', 'name'],
          where: { brand_id: brandId },
        },
        {
          model: ProductVariant,
          as: 'variant',
          attributes: ['id', 'sku'],
          required: false,
          include: [
            {
              model: ProductAttributeValue,
              as: 'attributeValues',
              attributes: ['id', 'value'],
              through: { attributes: [] },
              include: [{ model: ProductAttribute, as: 'attribute', attributes: ['id', 'name'] }],
            },
          ],
        },
      ],
      order: [['created_at', 'DESC']],
      limit,
      offset,
    });

    res.json({ total: count, transactions: rows });
  } catch (error) {
    console.error('Get location inventory history error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
