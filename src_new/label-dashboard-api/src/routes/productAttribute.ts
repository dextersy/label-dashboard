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

const router = Router();

router.use(authenticateToken);

router.get('/', getProductAttributes);
router.post('/', requireAdmin, createProductAttribute);
router.put('/:id', requireAdmin, updateProductAttribute);
router.delete('/:id', requireAdmin, deleteProductAttribute);

router.post('/:id/values', requireAdmin, createAttributeValue);
router.put('/:attrId/values/:id', requireAdmin, updateAttributeValue);
router.delete('/:attrId/values/:id', requireAdmin, deleteAttributeValue);

export default router;
