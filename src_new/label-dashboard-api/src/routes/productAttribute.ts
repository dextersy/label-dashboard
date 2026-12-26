import { Router } from 'express';
import {
  getProductAttributes,
  createProductAttribute,
  updateProductAttribute,
  deleteProductAttribute,
  createAttributeValue,
  updateAttributeValue,
  deleteAttributeValue,
} from '../controllers/productAttributeController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { requireEditableAttributeProduct } from '../middleware/productLock';

const router = Router();

router.use(authenticateToken);

router.get('/', getProductAttributes);
router.post('/', requireAdmin, requireEditableAttributeProduct, createProductAttribute);
router.put('/:id', requireAdmin, requireEditableAttributeProduct, updateProductAttribute);
router.delete('/:id', requireAdmin, requireEditableAttributeProduct, deleteProductAttribute);

router.post('/:id/values', requireAdmin, requireEditableAttributeProduct, createAttributeValue);
router.put('/:attrId/values/:id', requireAdmin, requireEditableAttributeProduct, updateAttributeValue);
router.delete('/:attrId/values/:id', requireAdmin, requireEditableAttributeProduct, deleteAttributeValue);

export default router;
