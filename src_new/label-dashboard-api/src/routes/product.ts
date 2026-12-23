import { Router } from 'express';
import {
  getProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  getProductArtists,
  setProductArtists,
  inheritSplitsFromRelease,
  addProductImage,
  deleteProductImage,
  reorderProductImages,
  setPrimaryImage,
  productImageUpload,
  addProductExpense,
  getProductExpenses,
  getProductEarnings,
  getMerchEarnings,
  getMerchExpenses,
  getMerchDashboard,
} from '../controllers/productController';
import { getProductCategories, setProductCategories } from '../controllers/productCategoryController';
import { getProductInventory, adjustInventory, transferInventory, getInventoryHistory } from '../controllers/inventoryController';
import { getProductVariants, createProductVariant, updateProductVariant, deleteProductVariant } from '../controllers/productVariantController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireEditableProduct } from '../middleware/productLock';

const router = Router();

// All routes require authentication
router.use(authenticateToken);

// Brand-wide merch sales (must be before /:id routes)
router.get('/sales/earnings', getMerchEarnings);
router.get('/sales/expenses', getMerchExpenses);
router.get('/dashboard', getMerchDashboard);

// Writes to locked (over plan limit) or deleted products are blocked by requireEditableProduct.
// Exceptions: DELETE frees up a slot, and expenses are financial records.

// Product CRUD
router.get('/', getProducts);
router.get('/:id', getProduct);
router.post('/', requireAdmin, createProduct);
router.put('/:id', requireAdmin, requireEditableProduct, updateProduct);
router.delete('/:id', requireAdmin, deleteProduct);

// Product artist splits
router.get('/:id/artists', getProductArtists);
router.put('/:id/artists', requireAdmin, requireEditableProduct, setProductArtists);
router.post('/:id/artists/inherit', requireAdmin, requireEditableProduct, inheritSplitsFromRelease);

// Product earnings & expenses
router.get('/:id/earnings', getProductEarnings);
router.get('/:id/expenses', getProductExpenses);
router.post('/:id/expenses', requireAdmin, addProductExpense);

// Product categories
router.get('/:id/categories', getProductCategories);
router.put('/:id/categories', requireAdmin, requireEditableProduct, setProductCategories);

// Product variants
router.get('/:id/variants', getProductVariants);
router.post('/:id/variants', requireAdmin, requireEditableProduct, createProductVariant);
router.put('/:id/variants/:vid', requireAdmin, requireEditableProduct, updateProductVariant);
router.delete('/:id/variants/:vid', requireAdmin, requireEditableProduct, deleteProductVariant);

// Product inventory
router.get('/:id/inventory', getProductInventory);
router.post('/:id/inventory/adjust', requireAdmin, requireEditableProduct, adjustInventory);
router.post('/:id/inventory/transfer', requireAdmin, requireEditableProduct, transferInventory);
router.get('/:id/inventory/history', getInventoryHistory);

// Product images
router.post('/:id/images', requireAdmin, requireEditableProduct, productImageUpload.single('image'), addProductImage);
router.delete('/:id/images/:imgId', requireAdmin, requireEditableProduct, deleteProductImage);
router.put('/:id/images/reorder', requireAdmin, requireEditableProduct, reorderProductImages);
router.put('/:id/images/:imgId/set-primary', requireAdmin, requireEditableProduct, setPrimaryImage);

export default router;
