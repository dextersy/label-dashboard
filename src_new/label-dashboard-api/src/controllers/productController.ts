import { Request, Response } from 'express';
import { Op, fn, col } from 'sequelize';
import { Product, ProductImage, ProductArtist, Brand, Release, Artist, Earning, Royalty, ReleaseArtist, ArtistAccess, RecuperableExpense, ProductCategory, ProductInventory, Location, sequelize } from '../models';
import { uploadToS3, deleteFromS3 } from '../utils/s3Service';
import { pushProductChangesToWooCommerce, pushProductChangesToLoyverse, pushProductImagesToWooCommerce, pushProductImagesToLoyverse } from '../utils/inventorySync';
import { checkStorageLimitForBrand } from '../services/subscriptionService';
import { pushMissedStock } from '../utils/missedStock';
import { archiveProduct, claimProductSlot, getLockedProductIds, isProductLocked, ProductLimitReachedError } from '../utils/productUtils';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import { ArtistPermission, getAccessibleArtistIds } from '../utils/artistAccess';

interface AuthRequest extends Request {
  user?: any;
}

/**
 * Returns the set of product IDs a non-admin user may access within a brand.
 * A product is accessible if the user has an accepted ArtistAccess record for:
 *   - the product's direct artist_id, OR
 *   - the primary artist of the product's linked release, OR
 *   - any artist listed in the product's ProductArtist splits.
 */
export async function getAccessibleProductIds(user: any, brandId: number, ...permissions: ArtistPermission[]): Promise<number[]> {
  const artistIds = await getAccessibleArtistIds(user, ...permissions);

  if (artistIds.length === 0) return [];

  // Products directly linked to an accessible artist
  const direct = await Product.findAll({
    where: { brand_id: brandId, artist_id: { [Op.in]: artistIds } },
    attributes: ['id'],
    raw: true,
  });

  // Products linked via a release that has one of the accessible artists
  const releaseArtistRows = await ReleaseArtist.findAll({
    where: { artist_id: { [Op.in]: artistIds } },
    attributes: ['release_id'],
    raw: true,
  });
  const releaseIds = releaseArtistRows.map((r: any) => r.release_id);
  const viaRelease = releaseIds.length > 0
    ? await Product.findAll({
        where: { brand_id: brandId, release_id: { [Op.in]: releaseIds } },
        attributes: ['id'],
        raw: true,
      })
    : [];

  // Products where the user's artist appears in splits
  const viaSplits = await ProductArtist.findAll({
    where: { artist_id: { [Op.in]: artistIds } },
    attributes: ['product_id'],
    raw: true,
  });

  const ids = new Set<number>([
    ...direct.map((p: any) => p.id),
    ...viaRelease.map((p: any) => p.id),
    ...viaSplits.map((pa: any) => pa.product_id),
  ]);

  return [...ids];
}

/**
 * Whether the Merch workspace has anything to show this user. Deleted (archived) products don't count.
 * Always true for admins, who need the workspace to add the first product.
 */
export async function hasProductAccess(user: any, brandId: number): Promise<boolean> {
  if (user.is_admin) return true;
  const productIds = await getAccessibleProductIds(user, brandId);
  if (productIds.length === 0) return false;
  return (await Product.count({
    where: { id: { [Op.in]: productIds }, brand_id: brandId, status: { [Op.ne]: 'archived' } },
  })) > 0;
}

// Multer configuration for product image uploads
const storage = multer.memoryStorage();
const imageFilter = (req: any, file: any, cb: any) => {
  if (file.mimetype.startsWith('image/')) {
    cb(null, true);
  } else {
    cb(new Error('Only image files are allowed'), false);
  }
};

export const productImageUpload = multer({
  storage,
  fileFilter: imageFilter,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// GET /products — list for brand
export const getProducts = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const { artist_id, release_id, status, search, barcode, page = '1', limit = '25', category_id, category_ids, location_id } = req.query;

    const where: any = { brand_id: brandId };

    // Non-admins: restrict to products linked to their accessible artists
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId);
      if (accessibleIds.length === 0) return res.json({ products: [], total: 0 });
      where.id = { [Op.in]: accessibleIds };
    }

    if (artist_id) where.artist_id = parseInt(artist_id as string, 10);
    if (release_id) where.release_id = parseInt(release_id as string, 10);
    if (status) {
      where.status = status;
    } else {
      // Exclude archived products from default listing
      where.status = { [Op.ne]: 'archived' };
    }
    if (barcode) {
      // Exact match on SKU or barcode field (used by barcode scanner)
      where[Op.or] = [
        { sku: barcode },
        { barcode: barcode },
      ];
    } else if (search) {
      where[Op.or] = [
        { name: { [Op.iLike]: `%${search}%` } },
        { sku: { [Op.iLike]: `%${search}%` } },
        { barcode: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } },
      ];
    }

    const offset = (parseInt(page as string, 10) - 1) * parseInt(limit as string, 10);

    // Resolve active category IDs from either category_ids (comma-separated) or category_id (single)
    const activeCategoryIds: number[] = [];
    if (category_ids) {
      activeCategoryIds.push(
        ...(category_ids as string).split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id))
      );
    } else if (category_id) {
      activeCategoryIds.push(parseInt(category_id as string, 10));
    }

    const categoriesInclude: any = {
      model: ProductCategory,
      as: 'categories',
      attributes: ['id', 'name', 'color'],
      through: { attributes: [] },
    };
    if (activeCategoryIds.length > 0) {
      categoriesInclude.where = { id: { [Op.in]: activeCategoryIds } };
      categoriesInclude.required = true;
    }

    const includes: any[] = [
      { model: Release, as: 'release', attributes: ['id', 'title', 'catalog_no', 'cover_art'] },
      { model: Artist, as: 'artist', attributes: ['id', 'name', 'profile_photo'] },
      { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'is_primary'], order: [['is_primary', 'DESC'], ['sort_order', 'ASC']], limit: 1, separate: true },
      categoriesInclude,
    ];

    // Filter by location: only products with inventory at that location
    if (location_id) {
      includes.push({
        model: ProductInventory,
        as: 'inventory',
        attributes: [],
        where: { location_id: parseInt(location_id as string, 10) },
        required: true,
      });
    }

    const { rows, count } = await Product.findAndCountAll({
      where,
      include: includes,
      order: [['id', 'DESC']],
      limit: parseInt(limit as string, 10),
      offset,
      distinct: true,
    });

    // Attach stock_count only when filtering by location or category (modal use cases)
    let products: any[];
    if ((location_id || activeCategoryIds.length > 0) && rows.length > 0) {
      const productIds = rows.map((p: any) => p.id);
      const inventoryWhere: any = { product_id: { [Op.in]: productIds } };
      if (location_id) inventoryWhere.location_id = parseInt(location_id as string, 10);
      const inventoryRows = await ProductInventory.findAll({
        where: inventoryWhere,
        attributes: ['product_id', [fn('SUM', col('quantity')), 'total']],
        group: ['product_id'],
        raw: true,
      });
      const stockMap: Record<number, number> = {};
      for (const row of inventoryRows as any[]) {
        stockMap[(row as any).product_id] = parseInt((row as any).total, 10) || 0;
      }
      products = rows.map((p: any) => ({ ...p.toJSON(), stock_count: stockMap[p.id] ?? 0 }));
    } else {
      products = rows.map((p: any) => p.toJSON());
    }

    // Attach locked flag for admin users
    if (req.user.is_admin) {
      const lockedIds = await getLockedProductIds(brandId);
      products = products.map((p: any) => ({ ...p, locked: lockedIds.has(p.id) }));
    }

    res.json({ products, total: count });
  } catch (error) {
    console.error('Get products error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /products/:id — detail
export const getProduct = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({
      where: { id: productId, brand_id: brandId },
      include: [
        { model: Release, as: 'release', attributes: ['id', 'title', 'catalog_no', 'cover_art'] },
        { model: Artist, as: 'artist', attributes: ['id', 'name'] },
        { model: ProductImage, as: 'images', attributes: ['id', 'path', 'sort_order', 'is_primary'], separate: true, order: [['sort_order', 'ASC']] },
        {
          model: ProductArtist, as: 'productArtists',
          include: [{ model: Artist, as: 'artist', attributes: ['id', 'name'] }],
        },
        { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color'], through: { attributes: [] } },
      ],
    });

    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Non-admins: verify the product is linked to an artist they have access to
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId);
      if (!accessibleIds.includes(productId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
    }

    const locked = req.user.is_admin ? await isProductLocked(productId, brandId) : false;
    res.json({ ...product.toJSON(), locked });
  } catch (error) {
    console.error('Get product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products — create
/** Seed ProductArtist rows from a release's merch splits. Skips artists already present. */
async function seedSplitsFromRelease(productId: number, releaseId: number): Promise<void> {
  const releaseArtists = await ReleaseArtist.findAll({ where: { release_id: releaseId } });
  for (const ra of releaseArtists) {
    const exists = await ProductArtist.findOne({ where: { product_id: productId, artist_id: ra.artist_id } });
    if (!exists) {
      await ProductArtist.create({
        product_id: productId,
        artist_id: ra.artist_id,
        merch_royalty_percentage: ra.merch_royalty_percentage ?? 0.5,
        merch_royalty_type: ra.merch_royalty_type ?? 'Revenue',
      });
    }
  }
}

export const createProduct = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { name, sku, barcode, description, price, release_id, artist_id, status, weight, package_length, package_width, package_height } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Product name is required' });
    }

    const brandId = req.user.brand_id;

    // Check SKU uniqueness within brand
    if (sku) {
      const existing = await Product.findOne({ where: { brand_id: brandId, sku, status: { [Op.ne]: 'archived' } } });
      if (existing) {
        return res.status(409).json({ error: 'A product with this SKU already exists' });
      }
    }

    // Validate release belongs to brand
    if (release_id) {
      const release = await Release.findOne({ where: { id: release_id, brand_id: brandId } });
      if (!release) {
        return res.status(404).json({ error: 'Release not found' });
      }
    }

    // Validate artist belongs to brand
    if (artist_id) {
      const artist = await Artist.findOne({ where: { id: artist_id, brand_id: brandId } });
      if (!artist) {
        return res.status(404).json({ error: 'Artist not found' });
      }
    }

    const product = await sequelize.transaction(async (transaction) => {
      await claimProductSlot(brandId, transaction);
      return Product.create({
        name,
        sku: sku || null,
        barcode: barcode || null,
        description: description || null,
        price: price != null ? price : null,
        brand_id: brandId,
        release_id: release_id || null,
        artist_id: artist_id || null,
        status: status || 'active',
        weight: weight != null ? weight : null,
        package_length: package_length != null ? package_length : null,
        package_width: package_width != null ? package_width : null,
        package_height: package_height != null ? package_height : null,
      }, { transaction });
    });

    // Seed artist splits from release merch splits
    if (release_id) {
      await seedSplitsFromRelease(product.id, release_id);
    }

    res.status(201).json(product);
  } catch (error) {
    if (error instanceof ProductLimitReachedError) {
      return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'merch_products', limit: error.limit });
    }
    console.error('Create product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /products/:id — update
export const updateProduct = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const { name, sku, barcode, description, price, release_id, artist_id, status, has_variants, weight, package_length, package_width, package_height } = req.body;

    if (status === 'archived') {
      return res.status(400).json({ error: 'Products cannot be archived by editing them. Delete the product instead.' });
    }

    // Guard: cannot enable variants if product already has non-variant inventory
    if (has_variants === true && !(product as any).has_variants) {
      const existingStock = await (ProductInventory as any).findOne({
        where: { product_id: productId, variant_id: null },
      });
      if (existingStock && existingStock.quantity > 0) {
        return res.status(400).json({
          error: 'Cannot enable variants on a product that already has inventory. Remove all stock first.',
        });
      }
    }

    // Guard: cannot disable variants if product has variant inventory
    if (has_variants === false && (product as any).has_variants) {
      const variantStock = await (ProductInventory as any).findOne({
        where: { product_id: productId, variant_id: { [Op.ne]: null } },
      });
      if (variantStock && variantStock.quantity > 0) {
        return res.status(400).json({
          error: 'Cannot disable variants on a product that has variant inventory. Remove all variant stock first.',
        });
      }
    }

    // Check SKU uniqueness if changing
    if (sku && sku !== product.sku) {
      const existing = await Product.findOne({ where: { brand_id: brandId, sku, id: { [Op.ne]: productId }, status: { [Op.ne]: 'archived' } } });
      if (existing) {
        return res.status(409).json({ error: 'A product with this SKU already exists' });
      }
    }

    // Validate release belongs to brand
    if (release_id) {
      const release = await Release.findOne({ where: { id: release_id, brand_id: brandId } });
      if (!release) {
        return res.status(404).json({ error: 'Release not found' });
      }
    }

    // Validate artist belongs to brand
    if (artist_id) {
      const artist = await Artist.findOne({ where: { id: artist_id, brand_id: brandId } });
      if (!artist) {
        return res.status(404).json({ error: 'Artist not found' });
      }
    }

    const prevReleaseId = product.release_id;
    const newReleaseId = release_id !== undefined ? (release_id || null) : product.release_id;

    await product.update({
      name: name !== undefined ? name : product.name,
      sku: sku !== undefined ? (sku || null) : product.sku,
      barcode: barcode !== undefined ? (barcode || null) : (product as any).barcode,
      description: description !== undefined ? (description || null) : product.description,
      price: price !== undefined ? (price != null ? price : null) : product.price,
      release_id: newReleaseId,
      artist_id: artist_id !== undefined ? (artist_id || null) : product.artist_id,
      status: status !== undefined ? status : product.status,
      has_variants: has_variants !== undefined ? Boolean(has_variants) : (product as any).has_variants,
      weight: weight !== undefined ? (weight != null ? weight : null) : (product as any).weight,
      package_length: package_length !== undefined ? (package_length != null ? package_length : null) : (product as any).package_length,
      package_width: package_width !== undefined ? (package_width != null ? package_width : null) : (product as any).package_width,
      package_height: package_height !== undefined ? (package_height != null ? package_height : null) : (product as any).package_height,
    });

    // Push only the changed fields to WooCommerce (best-effort, non-blocking)
    const wcChanges: Parameters<typeof pushProductChangesToWooCommerce>[1] = {};
    if (name !== undefined) wcChanges.name = name;
    if (sku !== undefined) wcChanges.sku = sku || null;
    if (description !== undefined) wcChanges.description = description || null;
    if (price !== undefined) wcChanges.price = price != null ? price : null;
    if (status !== undefined) wcChanges.status = status;
    pushProductChangesToWooCommerce(productId, wcChanges);

    // Push only the changed fields to Loyverse (best-effort, non-blocking)
    const loyChanges: Parameters<typeof pushProductChangesToLoyverse>[1] = {};
    if (name !== undefined) loyChanges.name = name;
    if (sku !== undefined) loyChanges.sku = sku || null;
    if (barcode !== undefined) loyChanges.barcode = barcode || null;
    if (description !== undefined) loyChanges.description = description || null;
    if (price !== undefined) loyChanges.price = price != null ? price : null;
    pushProductChangesToLoyverse(productId, loyChanges);

    // If the release link changed, cascade release_id to all financial records for this product
    // so their recuperable pool and report queries reflect the new state.
    if (newReleaseId !== prevReleaseId) {
      await Promise.all([
        Earning.update({ release_id: newReleaseId }, { where: { product_id: productId } }),
        Royalty.update({ release_id: newReleaseId }, { where: { product_id: productId } }),
        RecuperableExpense.update({ release_id: newReleaseId }, { where: { product_id: productId } }),
      ]);
    }

    // If a release was just linked and the product has no existing splits, seed from release
    if (newReleaseId && newReleaseId !== prevReleaseId) {
      const existingSplits = await ProductArtist.count({ where: { product_id: productId } });
      if (existingSplits === 0) {
        await seedSplitsFromRelease(productId, newReleaseId);
      }
    }

    res.json(product);
  } catch (error) {
    console.error('Update product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /products/:id — archive if product has related data, hard-delete otherwise
export const deleteProduct = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Locked products cannot be hard-deleted; archive them as the escape hatch
    if (await isProductLocked(productId, brandId)) {
      await archiveProduct(product);
      pushMissedStock(brandId); // deleting a product can unlock another
      return res.json({ message: 'Product archived', archived: true });
    }

    // Check if product has any related data that must be preserved
    const [earningCount, expenseCount] = await Promise.all([
      Earning.count({ where: { product_id: productId } }),
      RecuperableExpense.count({ where: { product_id: productId } }),
    ]);

    if (earningCount > 0 || expenseCount > 0) {
      // Archive instead of delete — preserves financial history
      await archiveProduct(product);
      pushMissedStock(brandId);
      res.json({ message: 'Product archived', archived: true });
    } else {
      // Hard delete — remove images from S3 first
      const images = await ProductImage.findAll({ where: { product_id: productId } });
      for (const img of images) {
        try {
          const key = new URL(img.path).pathname.replace(/^\//, '');
          await deleteFromS3({ Bucket: process.env.S3_BUCKET!, Key: key });
        } catch (e) {
          console.warn('Could not delete product image from S3:', e);
        }
      }
      await ProductImage.destroy({ where: { product_id: productId } });
      await ProductArtist.destroy({ where: { product_id: productId } });
      await ProductInventory.destroy({ where: { product_id: productId } });
      await product.destroy();
      pushMissedStock(brandId);
      res.json({ message: 'Product deleted', archived: false });
    }
  } catch (error) {
    console.error('Delete product error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /products/:id/artists — get product artist splits
export const getProductArtists = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId);
      if (!accessibleIds.includes(productId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
    }

    const productArtists = await ProductArtist.findAll({
      where: { product_id: productId },
      include: [{ model: Artist, as: 'artist', attributes: ['id', 'name'] }],
    });

    res.json(productArtists);
  } catch (error) {
    console.error('Get product artists error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /products/:id/artists — set product artist splits (replace all)
// POST /products/:id/artists/inherit — replace splits with the linked release's merch splits
export const inheritSplitsFromRelease = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({
      where: { id: productId, brand_id: brandId },
      include: [{ model: ProductArtist, as: 'productArtists' }],
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    if (!product.release_id) return res.status(400).json({ error: 'Product is not linked to a release' });

    await ProductArtist.destroy({ where: { product_id: productId } });
    await seedSplitsFromRelease(productId, product.release_id);

    const updated = await ProductArtist.findAll({
      where: { product_id: productId },
      include: [{ model: Artist, as: 'artist', attributes: ['id', 'name'] }],
    });
    res.json(updated);
  } catch (error) {
    console.error('Inherit splits error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const setProductArtists = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const { artists } = req.body; // Array of { artist_id, merch_royalty_percentage, merch_royalty_type }

    if (!Array.isArray(artists)) {
      return res.status(400).json({ error: 'Artists array is required' });
    }

    // Validate all artists and split percentages
    for (const a of artists) {
      const pct = a.merch_royalty_percentage;
      if (pct !== undefined && pct !== null && (typeof pct !== 'number' || pct < 0 || pct > 1)) {
        return res.status(400).json({ error: `merch_royalty_percentage must be between 0 and 1` });
      }
      const artist = await Artist.findOne({ where: { id: a.artist_id, brand_id: brandId } });
      if (!artist) {
        return res.status(404).json({ error: `Artist ${a.artist_id} not found` });
      }
    }

    // Replace all splits
    await ProductArtist.destroy({ where: { product_id: productId } });

    const created = [];
    for (const a of artists) {
      const pa = await ProductArtist.create({
        product_id: productId,
        artist_id: a.artist_id,
        merch_royalty_percentage: a.merch_royalty_percentage ?? 0.500,
        merch_royalty_type: a.merch_royalty_type || 'Revenue',
      });
      created.push(pa);
    }

    // Re-fetch with artist names
    const result = await ProductArtist.findAll({
      where: { product_id: productId },
      include: [{ model: Artist, as: 'artist', attributes: ['id', 'name'] }],
    });

    res.json(result);
  } catch (error) {
    console.error('Set product artists error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /products/:id/images — upload image
export const addProductImage = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const file = (req as any).file;
    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const storageCheck = await checkStorageLimitForBrand(brandId, file.size);
    if (!storageCheck.allowed) {
      return res.status(402).json({ error: 'LIMIT_REACHED', limit_type: 'storage' });
    }

    // Get max sort_order
    const maxImg = await ProductImage.findOne({
      where: { product_id: productId },
      order: [['sort_order', 'DESC']],
      attributes: ['sort_order'],
    });
    const sortOrder = (maxImg?.sort_order ?? -1) + 1;

    const ext = path.extname(file.originalname) || '.jpg';
    const key = `products/${brandId}/${productId}/${crypto.randomUUID()}${ext}`;

    const result = await uploadToS3({
      Bucket: process.env.S3_BUCKET!,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype,
    });

    // If this is the first image, mark it as primary
    const existingCount = await ProductImage.count({ where: { product_id: productId } });
    const isPrimary = existingCount === 0;

    const image = await ProductImage.create({
      product_id: productId,
      path: result.Location,
      sort_order: sortOrder,
      is_primary: isPrimary,
    });

    // Push updated image list to WooCommerce and Loyverse (best-effort, non-blocking)
    pushProductImagesToWooCommerce(productId);
    pushProductImagesToLoyverse(productId);

    res.status(201).json(image);
  } catch (error) {
    console.error('Add product image error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /products/:id/images/:imgId — remove image
export const deleteProductImage = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const imgId = parseInt(req.params.imgId as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const image = await ProductImage.findOne({ where: { id: imgId, product_id: productId } });
    if (!image) {
      return res.status(404).json({ error: 'Image not found' });
    }

    try {
      const key = new URL(image.path).pathname.replace(/^\//, '');
      await deleteFromS3({ Bucket: process.env.S3_BUCKET!, Key: key });
    } catch (e) {
      console.warn('Could not delete product image from S3:', e);
    }

    const wasPrimary = image.is_primary;
    await image.destroy();

    // If the deleted image was primary, promote the next image (lowest sort_order) to primary
    if (wasPrimary) {
      const next = await ProductImage.findOne({
        where: { product_id: productId },
        order: [['sort_order', 'ASC']],
      });
      if (next) {
        await ProductImage.update({ is_primary: true }, { where: { id: next.id } });
      }
    }

    // Push updated image list to WooCommerce and Loyverse (best-effort, non-blocking)
    pushProductImagesToWooCommerce(productId);
    pushProductImagesToLoyverse(productId);

    res.json({ message: 'Image deleted' });
  } catch (error) {
    console.error('Delete product image error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /products/:id/images/reorder — update sort_order
export const reorderProductImages = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const { image_ids } = req.body; // Array of image IDs in desired order

    if (!Array.isArray(image_ids)) {
      return res.status(400).json({ error: 'image_ids array is required' });
    }

    for (let i = 0; i < image_ids.length; i++) {
      await ProductImage.update(
        { sort_order: i },
        { where: { id: image_ids[i], product_id: productId } }
      );
    }

    const images = await ProductImage.findAll({
      where: { product_id: productId },
      order: [['sort_order', 'ASC']],
    });

    // Push reordered image list to WooCommerce and Loyverse (best-effort, non-blocking)
    pushProductImagesToWooCommerce(productId);
    pushProductImagesToLoyverse(productId);

    res.json(images);
  } catch (error) {
    console.error('Reorder product images error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /products/:id/images/:imgId/set-primary — mark image as primary
export const setPrimaryImage = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const brandId = req.user.brand_id;
    const productId = parseInt(req.params.id as string, 10);
    const imgId = parseInt(req.params.imgId as string, 10);

    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const image = await ProductImage.findOne({ where: { id: imgId, product_id: productId } });
    if (!image) {
      return res.status(404).json({ error: 'Image not found' });
    }

    // Clear primary from all images for this product, then set the target
    await ProductImage.update({ is_primary: false }, { where: { product_id: productId } });
    await ProductImage.update({ is_primary: true }, { where: { id: imgId } });

    // Push updated primary to WooCommerce and Loyverse (best-effort, non-blocking)
    pushProductImagesToWooCommerce(productId);
    pushProductImagesToLoyverse(productId);

    const images = await ProductImage.findAll({
      where: { product_id: productId },
      order: [['sort_order', 'ASC']],
    });

    res.json(images);
  } catch (error) {
    console.error('Set primary image error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// GET /financial/earning-targets — search releases + products for autocomplete
export const searchEarningTargets = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const search = (req.query.search as string) || '';
    const artistId = req.query.artist_id ? parseInt(req.query.artist_id as string, 10) : null;
    const includeChildBrands = req.query.include_child_brands === 'true';

    const allowedBrandIds = [brandId];
    if (includeChildBrands) {
      const childBrands = await Brand.findAll({ where: { parent_brand: brandId }, attributes: ['id'], raw: true });
      allowedBrandIds.push(...childBrands.map((b: any) => b.id));
    }

    const searchWhere = search
      ? { [Op.or]: [
          { title: { [Op.iLike]: `%${search}%` } },
          { catalog_no: { [Op.iLike]: `%${search}%` } },
        ] }
      : {};

    let releaseWhere: any = { brand_id: { [Op.in]: allowedBrandIds }, ...searchWhere };
    if (artistId) {
      const artistReleaseIds = (await ReleaseArtist.findAll({
        where: { artist_id: artistId },
        attributes: ['release_id'],
        raw: true,
      })).map((ra: any) => ra.release_id);
      releaseWhere.id = { [Op.in]: artistReleaseIds.length > 0 ? artistReleaseIds : [-1] };
    }

    const releases = await Release.findAll({
      where: releaseWhere,
      attributes: ['id', 'title', 'catalog_no', 'cover_art'],
      limit: 10,
      order: [['title', 'ASC']],
    });

    const productSearchWhere = search
      ? { [Op.or]: [
          { name: { [Op.iLike]: `%${search}%` } },
          { sku: { [Op.iLike]: `%${search}%` } },
        ] }
      : {};

    let productWhere: any = { brand_id: { [Op.in]: allowedBrandIds }, status: 'active', ...productSearchWhere };
    if (artistId) {
      // Products linked via ProductArtist join table
      const paProductIds = (await ProductArtist.findAll({
        where: { artist_id: artistId },
        attributes: ['product_id'],
        raw: true,
      })).map((pa: any) => pa.product_id);

      // Products linked via the artist's releases
      const artistReleaseIds = releases.map((r: any) => r.id);
      const releaseProductIds = artistReleaseIds.length > 0
        ? (await Product.findAll({
            where: { release_id: { [Op.in]: artistReleaseIds }, brand_id: { [Op.in]: allowedBrandIds } },
            attributes: ['id'],
            raw: true,
          })).map((p: any) => p.id)
        : [];

      const allProductIds = [...new Set([...paProductIds, ...releaseProductIds])];
      productWhere.id = { [Op.in]: allProductIds.length > 0 ? allProductIds : [-1] };
    }

    const products = await Product.findAll({
      where: productWhere,
      attributes: ['id', 'name', 'sku'],
      include: [{ model: ProductImage, as: 'images', attributes: ['path'], limit: 1, separate: true, order: [['sort_order', 'ASC']] }],
      limit: 10,
      order: [['name', 'ASC']],
    });

    res.json({ releases, products });
  } catch (error) {
    console.error('Search earning targets error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const addProductExpense = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user.is_admin) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const productId = parseInt(req.params.id as string, 10);
    if (isNaN(productId)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    const { expense_description, expense_amount, date_recorded } = req.body;

    if (!expense_description || !expense_amount) {
      return res.status(400).json({ error: 'Description and amount are required' });
    }

    const product = await Product.findOne({ where: { id: productId, brand_id: req.user.brand_id } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const expense = await RecuperableExpense.create({
      product_id: productId,
      release_id: product.release_id || null,
      expense_description,
      expense_amount: parseFloat(expense_amount),
      date_recorded: date_recorded ? new Date(date_recorded) : new Date(),
      brand_id: req.user.brand_id,
    });

    res.status(201).json({ message: 'Recuperable expense added successfully', expense });
  } catch (error) {
    console.error('Add product expense error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getProductExpenses = async (req: AuthRequest, res: Response) => {
  try {
    const productId = parseInt(req.params.id as string, 10);
    if (isNaN(productId)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    const brandId = req.user.brand_id;
    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Non-admins: verify the product is linked to an artist they have access to
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId, 'can_view_royalties');
      if (!accessibleIds.includes(productId)) {
        return res.status(403).json({ error: 'You do not have permission to view this product\'s finances' });
      }
    }

    const expenses = await RecuperableExpense.findAll({
      where: { product_id: productId },
      order: [['date_recorded', 'DESC']],
    });

    const totalExpenses = expenses.reduce(
      (sum, e) => sum + parseFloat((e.expense_amount || 0).toString()),
      0
    );

    res.json({ product_id: productId, total_expenses: totalExpenses, expenses });
  } catch (error) {
    console.error('Get product expenses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getProductEarnings = async (req: AuthRequest, res: Response) => {
  try {
    const productId = parseInt(req.params.id as string, 10);
    if (isNaN(productId)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    const brandId = req.user.brand_id;
    const product = await Product.findOne({ where: { id: productId, brand_id: brandId } });
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Non-admins: verify the product is linked to an artist they have access to
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId, 'can_view_royalties');
      if (!accessibleIds.includes(productId)) {
        return res.status(403).json({ error: 'You do not have permission to view this product\'s finances' });
      }
    }

    const earnings = await Earning.findAll({
      where: { product_id: productId },
      order: [['date_recorded', 'DESC']],
    });

    const totalEarnings = earnings.reduce(
      (sum, e) => sum + parseFloat((e.amount || 0).toString()),
      0
    );

    res.json({ product_id: productId, total_earnings: totalEarnings, earnings });
  } catch (error) {
    console.error('Get product earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getMerchEarnings = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const productWhere: any = { brand_id: brandId };
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId, 'can_view_royalties');
      if (accessibleIds.length === 0) return res.json({ total_earnings: 0, earnings: [] });
      productWhere.id = { [Op.in]: accessibleIds };
    }

    const earnings = await Earning.findAll({
      where: { type: 'Merch' },
      include: [{
        model: Product, as: 'product', where: productWhere, attributes: ['id', 'name', 'sku'],
        include: [{ model: ProductImage, as: 'images', attributes: ['path'], order: [['sort_order', 'ASC']], limit: 1, separate: true } as any],
      }],
      order: [['date_recorded', 'DESC']],
    });

    const total = earnings.reduce((sum, e) => sum + parseFloat((e.amount || 0).toString()), 0);
    res.json({ total_earnings: total, earnings });
  } catch (error) {
    console.error('Get merch earnings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getMerchExpenses = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const expenseWhere: any = { brand_id: brandId, product_id: { [Op.not]: null } };
    if (!req.user.is_admin) {
      const accessibleIds = await getAccessibleProductIds(req.user, brandId, 'can_view_royalties');
      if (accessibleIds.length === 0) return res.json({ total_expenses: 0, expenses: [] });
      expenseWhere.product_id = { [Op.in]: accessibleIds };
    }

    const expenses = await RecuperableExpense.findAll({
      where: expenseWhere,
      include: [{
        model: Product, as: 'product', attributes: ['id', 'name', 'sku'],
        include: [{ model: ProductImage, as: 'images', attributes: ['path'], order: [['sort_order', 'ASC']], limit: 1, separate: true } as any],
      }],
      order: [['date_recorded', 'DESC']],
    });

    const total = expenses.reduce((sum, e) => sum + parseFloat((e.expense_amount || 0).toString()), 0);
    res.json({ total_expenses: total, expenses });
  } catch (error) {
    console.error('Get merch expenses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const getMerchDashboard = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const isAdmin = req.user.is_admin;

    // For non-admins, limit to their accessible products
    let accessibleProductIds: number[] | null = null;
    if (!isAdmin) {
      accessibleProductIds = await getAccessibleProductIds(req.user, brandId);
      if (accessibleProductIds.length === 0) {
        return res.json({
          summary: { total_products: 0, active_products: 0, total_earnings: 0, earnings_last_30_days: 0, out_of_stock_count: 0, total_inventory_units: 0 },
          recent_products: [],
          latest_sales: [],
          out_of_stock: [],
          sales_by_type: { release_linked: { count: 0, total: 0 }, artist_linked: { count: 0, total: 0 }, unlinked: { count: 0, total: 0 } },
          sales_trend: [],
          top_products: [],
        });
      }
    }

    const productWhere: any = { brand_id: brandId };
    if (accessibleProductIds) productWhere.id = { [Op.in]: accessibleProductIds };
    // Sales figures need the royalties permission; products and stock don't
    const salesWhere: any = isAdmin ? productWhere
      : { ...productWhere, id: { [Op.in]: await getAccessibleProductIds(req.user, brandId, 'can_view_royalties') } };

    // Locked (over plan limit) products are hidden from the dashboard: no lists, sales rows or counts.
    // Revenue totals and trends still use salesWhere, so past sales are never dropped from the figures.
    const lockedIds = await getLockedProductIds(brandId);
    const unlockedWhere: any = lockedIds.size > 0
      ? { ...productWhere, id: { ...(productWhere.id ?? {}), [Op.notIn]: [...lockedIds] } }
      : productWhere;
    // Deleted (archived) products keep their sales history but are not listed or counted
    const listedWhere = { ...unlockedWhere, status: { [Op.ne]: 'archived' } };

    // ── Summary counts ───────────────────────────────────────────────────────
    const totalProducts = await Product.count({ where: listedWhere });

    // Fetch active product IDs once — reused for inventory and out-of-stock detection
    // Include track_inventory so we never flag products that don't track stock
    const activeProductRows = await Product.findAll({ where: { ...unlockedWhere, status: 'active' }, attributes: ['id', 'track_inventory'], raw: true });
    const activeProducts = activeProductRows.length;
    const allActiveProductIds = (activeProductRows as any[]).map((p: any) => p.id);

    // All merch earnings — includes release_id/artist_id for sales-by-type and top-products in one query
    const allEarnings = await Earning.findAll({
      where: { type: 'Merch' },
      include: [{ model: Product, as: 'product', where: salesWhere, attributes: ['id', 'release_id', 'artist_id'] }],
      attributes: ['id', 'amount', 'date_recorded'],
      raw: true,
    });

    const totalEarnings = allEarnings.reduce((sum: number, e: any) => sum + parseFloat(e.amount || 0), 0);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const earningsLast30 = allEarnings
      .filter((e: any) => new Date(e.date_recorded) >= thirtyDaysAgo)
      .reduce((sum: number, e: any) => sum + parseFloat(e.amount || 0), 0);

    // Inventory: use the already-fetched active product IDs — no extra subquery needed
    const inventoryProductIds = allActiveProductIds.length > 0 ? allActiveProductIds
      : (await Product.findAll({ where: listedWhere, attributes: ['id'], raw: true }) as any[]).map((r: any) => r.id);

    const inventoryTotals: any[] = inventoryProductIds.length > 0
      ? await (ProductInventory as any).findAll({
          where: { product_id: { [Op.in]: inventoryProductIds } },
          attributes: ['product_id', [fn('SUM', col('quantity')), 'total']],
          group: ['product_id'],
          raw: true,
        })
      : [];

    // Build a set of products that actually track inventory
    const trackedProductIds = new Set((activeProductRows as any[]).filter((p: any) => p.track_inventory).map((p: any) => p.id));

    const outOfStockProductIds = new Set<number>();
    let totalInventoryUnits = 0;
    for (const row of inventoryTotals) {
      const qty = parseInt(row.total, 10) || 0;
      totalInventoryUnits += qty;
      if (qty <= 0 && trackedProductIds.has(row.product_id)) outOfStockProductIds.add(row.product_id);
    }

    // Active tracked products with NO inventory rows at all are also out-of-stock
    const productsWithInventory = new Set(inventoryTotals.map((r: any) => r.product_id));
    for (const p of activeProductRows as any[]) {
      if (p.track_inventory && !productsWithInventory.has(p.id)) outOfStockProductIds.add(p.id);
    }

    const outOfStockCount = outOfStockProductIds.size;

    // ── Recent products ──────────────────────────────────────────────────────
    const recentProducts = await Product.findAll({
      where: listedWhere,
      include: [
        { model: ProductImage, as: 'images', attributes: ['path', 'sort_order', 'is_primary'], separate: true, order: [['is_primary', 'DESC'], ['sort_order', 'ASC']], limit: 1 },
        { model: Release, as: 'release', attributes: ['id', 'title'] },
        { model: Artist, as: 'artist', attributes: ['id', 'name'] },
        { model: ProductCategory, as: 'categories', attributes: ['id', 'name', 'color'], through: { attributes: [] } },
      ],
      order: [['id', 'DESC']],
      limit: 10,
    });

    // ── Latest sales ────────────────────────────────────────────────────────
    const latestSales = await Earning.findAll({
      where: { type: 'Merch' },
      include: [{
        model: Product, as: 'product', where: { ...salesWhere, id: { ...(salesWhere.id ?? {}), [Op.notIn]: [...lockedIds] } }, attributes: ['id', 'name', 'sku'],
        include: [{ model: ProductImage, as: 'images', attributes: ['path'], order: [['sort_order', 'ASC']], limit: 1, separate: true } as any],
      }],
      order: [['date_recorded', 'DESC']],
      limit: 10,
    });

    // ── Out of stock products (with per-location breakdown) ──────────────────
    const outOfStockList: any[] = [];
    if (outOfStockProductIds.size > 0) {
      // Only fetch locations when we actually need them
      const brandLocations = await Location.findAll({
        where: { brand_id: brandId },
        attributes: ['id', 'name'],
        order: [['is_default', 'DESC'], ['name', 'ASC']],
      });

      const outOfStockProducts = await Product.findAll({
        where: { ...productWhere, id: { [Op.in]: [...outOfStockProductIds] }, status: 'active', track_inventory: true },
        include: [
          { model: ProductImage, as: 'images', attributes: ['path', 'sort_order', 'is_primary'], separate: true, order: [['is_primary', 'DESC'], ['sort_order', 'ASC']], limit: 1 },
        ],
        order: [['name', 'ASC']],
        limit: 10,
      });

      // Per-location inventory for these products (only needed when >1 location)
      const stockMap: Record<number, Record<number, number>> = {};
      if (brandLocations.length > 1) {
        const oosPids = outOfStockProducts.map((p: any) => p.id);
        const locationInventory: any[] = await (ProductInventory as any).findAll({
          where: { product_id: { [Op.in]: oosPids } },
          attributes: ['product_id', 'location_id', [fn('SUM', col('quantity')), 'total']],
          group: ['product_id', 'location_id'],
          raw: true,
        });
        for (const row of locationInventory) {
          if (!stockMap[row.product_id]) stockMap[row.product_id] = {};
          stockMap[row.product_id][row.location_id] = parseInt(row.total, 10) || 0;
        }
      }

      for (const p of outOfStockProducts) {
        const pJson = (p as any).toJSON();
        // Only include location breakdown when there are multiple locations to distinguish
        const locationBreakdown = brandLocations.length > 1
          ? brandLocations
              .map((loc: any) => ({
                location_id: loc.id,
                location_name: loc.name,
                quantity: stockMap[p.id]?.[loc.id] ?? 0,
              }))
              .filter((l: any) => l.quantity <= 0)
          : [];
        outOfStockList.push({ ...pJson, out_of_stock_locations: locationBreakdown });
      }
    }

    // ── Sales by type — reuses allEarnings (no extra query needed) ───────────
    const salesByType = { release_linked: { count: 0, total: 0 }, artist_linked: { count: 0, total: 0 }, unlinked: { count: 0, total: 0 } };
    for (const e of allEarnings as any[]) {
      const amount = parseFloat(e.amount || 0);
      if (e['product.release_id']) {
        salesByType.release_linked.count++;
        salesByType.release_linked.total += amount;
      } else if (e['product.artist_id']) {
        salesByType.artist_linked.count++;
        salesByType.artist_linked.total += amount;
      } else {
        salesByType.unlinked.count++;
        salesByType.unlinked.total += amount;
      }
    }

    // ── Sales trend (last 12 months) ─────────────────────────────────────────
    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 11);
    twelveMonthsAgo.setDate(1);
    twelveMonthsAgo.setHours(0, 0, 0, 0);

    const trendEarnings = await Earning.findAll({
      where: { type: 'Merch', date_recorded: { [Op.gte]: twelveMonthsAgo } },
      include: [{ model: Product, as: 'product', where: salesWhere, attributes: [] }],
      attributes: ['amount', 'date_recorded'],
      raw: true,
    });

    const trendMap: Record<string, number> = {};
    for (let i = 11; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      trendMap[key] = 0;
    }
    for (const e of trendEarnings as any[]) {
      const d = new Date(e.date_recorded);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (key in trendMap) trendMap[key] += parseFloat(e.amount || 0);
    }
    const salesTrend = Object.entries(trendMap).map(([month, total]) => ({ month, total }));

    // ── Top products ─────────────────────────────────────────────────────────
    const earningsByProduct: Record<number, number> = {};
    for (const e of allEarnings as any[]) {
      const pid = e['product.id'];
      if (pid) earningsByProduct[pid] = (earningsByProduct[pid] || 0) + parseFloat(e.amount || 0);
    }
    const topProductIds = Object.entries(earningsByProduct)
      .filter(([id]) => !lockedIds.has(parseInt(id, 10)))
      .sort(([, a], [, b]) => b - a)
      .slice(0, 10)
      .map(([id]) => parseInt(id, 10));

    const topProductDetails = topProductIds.length > 0
      ? await Product.findAll({
          where: { id: { [Op.in]: topProductIds } },
          include: [
            { model: ProductImage, as: 'images', attributes: ['path', 'sort_order', 'is_primary'], separate: true, order: [['is_primary', 'DESC'], ['sort_order', 'ASC']], limit: 1 },
            { model: Release, as: 'release', attributes: ['id', 'title'] },
            { model: Artist, as: 'artist', attributes: ['id', 'name'] },
          ],
        })
      : [];

    const topProducts = topProductIds.map(pid => ({
      product: topProductDetails.find((p: any) => p.id === pid)?.toJSON() ?? null,
      total_earnings: earningsByProduct[pid] || 0,
    })).filter(t => t.product !== null);

    res.json({
      summary: {
        total_products: totalProducts,
        active_products: activeProducts,
        total_earnings: totalEarnings,
        earnings_last_30_days: earningsLast30,
        out_of_stock_count: outOfStockCount,
        total_inventory_units: totalInventoryUnits,
      },
      recent_products: recentProducts.map((p: any) => p.toJSON()),
      latest_sales: latestSales.map((e: any) => e.toJSON()),
      out_of_stock: outOfStockList,
      sales_by_type: salesByType,
      sales_trend: salesTrend,
      top_products: topProducts,
    });
  } catch (error) {
    console.error('Get merch dashboard error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
