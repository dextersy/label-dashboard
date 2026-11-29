import { Request, Response } from 'express';
import { Transaction } from 'sequelize';
import { sequelize, Product, Location, ProductInventory, InventoryTransaction } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

/** Ensure a ProductInventory row exists for product+location; return it. */
async function getOrCreateInventory(productId: number, locationId: number, t: Transaction): Promise<InstanceType<typeof ProductInventory>> {
  const [row] = await (ProductInventory as any).findOrCreate({
    where: { product_id: productId, location_id: locationId },
    defaults: { product_id: productId, location_id: locationId, quantity: 0 },
    transaction: t,
  });
  return row;
}

// GET /products/:id/inventory — get inventory across all locations for a product
export const getProductInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Get all locations for the brand
    const locations = await Location.findAll({
      where: { brand_id: brandId },
      order: [['is_default', 'DESC'], ['name', 'ASC']],
    });

    // Get inventory rows for this product
    const inventoryRows = await ProductInventory.findAll({
      where: { product_id: productId },
    });

    const inventoryMap = new Map(inventoryRows.map((r: any) => [r.location_id, r.quantity]));

    const result = locations.map((loc: any) => ({
      location: loc,
      quantity: inventoryMap.get(loc.id) ?? 0,
    }));

    const totalQuantity = result.reduce((sum: number, r: any) => sum + r.quantity, 0);

    res.json({ product_id: productId, total_quantity: totalQuantity, locations: result });
  } catch (error) {
    console.error('Get product inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/inventory/adjust — add or reduce stock at a location
export const adjustInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const userId = req.user.id;
    const productId = parseInt(req.params.id as string, 10);
    const { location_id, quantity_change, notes } = req.body;

    if (!location_id || quantity_change === undefined || quantity_change === null) {
      return res.status(400).json({ error: 'location_id and quantity_change are required' });
    }

    const change = parseInt(quantity_change, 10);
    if (isNaN(change) || change === 0) {
      return res.status(400).json({ error: 'quantity_change must be a non-zero integer' });
    }

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const location = await Location.findOne({ where: { id: location_id, brand_id: brandId } });
    if (!location) {
      return res.status(404).json({ error: 'Location not found' });
    }

    const result = await sequelize.transaction(async (t) => {
      const inventory = await getOrCreateInventory(productId, location_id, t);
      const newQuantity = (inventory as any).quantity + change;

      if (newQuantity < 0) {
        throw { status: 400, message: `Insufficient stock. Current quantity: ${(inventory as any).quantity}` };
      }

      (inventory as any).quantity = newQuantity;
      await (inventory as any).save({ transaction: t });

      const transaction = await InventoryTransaction.create({
        product_id: productId,
        location_id: location_id,
        type: 'adjustment',
        quantity_change: change,
        quantity_after: newQuantity,
        notes: notes?.trim() || null,
        created_by_user_id: userId,
      }, { transaction: t });

      return { inventory, transaction };
    });

    res.json({
      location_id: location_id,
      quantity: (result.inventory as any).quantity,
      transaction: result.transaction,
    });
  } catch (error: any) {
    if (error?.status === 400) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Adjust inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/inventory/transfer — transfer stock between locations
export const transferInventory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const userId = req.user.id;
    const productId = parseInt(req.params.id as string, 10);
    const { from_location_id, to_location_id, quantity, notes } = req.body;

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
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const [fromLocation, toLocation] = await Promise.all([
      Location.findOne({ where: { id: from_location_id, brand_id: brandId } }),
      Location.findOne({ where: { id: to_location_id, brand_id: brandId } }),
    ]);

    if (!fromLocation) return res.status(404).json({ error: 'Source location not found' });
    if (!toLocation) return res.status(404).json({ error: 'Destination location not found' });

    const result = await sequelize.transaction(async (t) => {
      const fromInventory = await getOrCreateInventory(productId, from_location_id, t);
      const toInventory = await getOrCreateInventory(productId, to_location_id, t);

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
          type: 'transfer_out',
          quantity_change: -qty,
          quantity_after: fromAfter,
          notes: transferNote,
          created_by_user_id: userId,
        }, { transaction: t }),
        InventoryTransaction.create({
          product_id: productId,
          location_id: to_location_id,
          related_location_id: from_location_id,
          type: 'transfer_in',
          quantity_change: qty,
          quantity_after: toAfter,
          notes: transferNote,
          created_by_user_id: userId,
        }, { transaction: t }),
      ]);

      return { fromInventory, toInventory, outTx, inTx };
    });

    res.json({
      from_location_id,
      to_location_id,
      quantity_transferred: qty,
      from_quantity_after: (result.fromInventory as any).quantity,
      to_quantity_after: (result.toInventory as any).quantity,
    });
  } catch (error: any) {
    if (error?.status === 400) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Transfer inventory error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /products/:id/inventory/history — get transaction history for a product
export const getInventoryHistory = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const locationId = req.query.location_id ? parseInt(req.query.location_id as string, 10) : undefined;
    const limit = Math.min(parseInt(req.query.limit as string || '50', 10), 200);
    const offset = parseInt(req.query.offset as string || '0', 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const where: any = { product_id: productId };
    if (locationId) where.location_id = locationId;

    const { count, rows } = await InventoryTransaction.findAndCountAll({
      where,
      include: [
        { model: Location, as: 'location', attributes: ['id', 'name'] },
        { model: Location, as: 'relatedLocation', attributes: ['id', 'name'] },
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
