import { Router } from 'express';
import {
  getProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  archiveProduct,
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

const router = Router();

// All routes require authentication
router.use(authenticateToken);

// Brand-wide merch sales (must be before /:id routes)
router.get('/sales/earnings', getMerchEarnings);
router.get('/sales/expenses', getMerchExpenses);
router.get('/dashboard', getMerchDashboard);

// Product CRUD
router.get('/', getProducts);
router.get('/:id', getProduct);
router.post('/', requireAdmin, createProduct);
router.put('/:id', requireAdmin, updateProduct);
router.patch('/:id/archive', requireAdmin, archiveProduct);
router.delete('/:id', requireAdmin, deleteProduct);

// Product artist splits
router.get('/:id/artists', getProductArtists);
router.put('/:id/artists', requireAdmin, setProductArtists);
router.post('/:id/artists/inherit', requireAdmin, inheritSplitsFromRelease);

// Product earnings & expenses
router.get('/:id/earnings', getProductEarnings);
router.get('/:id/expenses', getProductExpenses);
router.post('/:id/expenses', requireAdmin, addProductExpense);

// Product categories
router.get('/:id/categories', getProductCategories);
router.put('/:id/categories', requireAdmin, setProductCategories);

// Product variants
router.get('/:id/variants', getProductVariants);
router.post('/:id/variants', requireAdmin, createProductVariant);
router.put('/:id/variants/:vid', requireAdmin, updateProductVariant);
router.delete('/:id/variants/:vid', requireAdmin, deleteProductVariant);

// Product inventory
router.get('/:id/inventory', getProductInventory);
router.post('/:id/inventory/adjust', requireAdmin, adjustInventory);
router.post('/:id/inventory/transfer', requireAdmin, transferInventory);
router.get('/:id/inventory/history', getInventoryHistory);

// Product images
router.post('/:id/images', requireAdmin, productImageUpload.single('image'), addProductImage);
router.delete('/:id/images/:imgId', requireAdmin, deleteProductImage);
router.put('/:id/images/reorder', requireAdmin, reorderProductImages);
router.put('/:id/images/:imgId/set-primary', requireAdmin, setPrimaryImage);

export default router;
