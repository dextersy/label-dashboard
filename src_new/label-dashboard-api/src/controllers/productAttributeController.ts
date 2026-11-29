import { Request, Response } from 'express';
import { ProductAttribute, ProductAttributeValue, ProductVariantAttribute } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

// GET /product-attributes — list all attributes for the brand (with values)
export const getProductAttributes = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const attributes = await ProductAttribute.findAll({
      where: { brand_id: brandId },
      include: [{ model: ProductAttributeValue, as: 'values', order: [['sort_order', 'ASC'], ['value', 'ASC']] }],
      order: [['sort_order', 'ASC'], ['name', 'ASC']],
    });

    res.json(attributes);
  } catch (error) {
    console.error('Get product attributes error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /product-attributes — create an attribute
export const createProductAttribute = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const { name, sort_order } = req.body;

    if (!name?.trim()) {
      return res.status(400).json({ error: 'Attribute name is required' });
    }

    const attribute = await ProductAttribute.create({
      brand_id: brandId,
      name: name.trim(),
      sort_order: sort_order ?? 0,
    });

    res.status(201).json({ ...attribute.toJSON(), values: [] });
  } catch (error: any) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'An attribute with this name already exists' });
    }
    console.error('Create product attribute error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /product-attributes/:id — update an attribute
export const updateProductAttribute = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const attributeId = parseInt(req.params.id as string, 10);
    const { name, sort_order } = req.body;

    const attribute = await ProductAttribute.findOne({ where: { id: attributeId, brand_id: brandId } });
    if (!attribute) {
      return res.status(404).json({ error: 'Attribute not found' });
    }

    if (name !== undefined) (attribute as any).name = name.trim();
    if (sort_order !== undefined) (attribute as any).sort_order = sort_order;
    await attribute.save();

    res.json(attribute);
  } catch (error: any) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'An attribute with this name already exists' });
    }
    console.error('Update product attribute error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /product-attributes/:id — delete an attribute (blocked if any variants use it)
export const deleteProductAttribute = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const attributeId = parseInt(req.params.id as string, 10);

    const attribute = await ProductAttribute.findOne({
      where: { id: attributeId, brand_id: brandId },
      include: [{ model: ProductAttributeValue, as: 'values' }],
    });
    if (!attribute) {
      return res.status(404).json({ error: 'Attribute not found' });
    }

    // Block if any variants reference values from this attribute
    const valueIds = ((attribute as any).values || []).map((v: any) => v.id);
    if (valueIds.length > 0) {
      const usageCount = await ProductVariantAttribute.count({ where: { attribute_value_id: valueIds } });
      if (usageCount > 0) {
        return res.status(400).json({ error: 'Cannot delete attribute: it is used by one or more product variants' });
      }
    }

    await attribute.destroy();
    res.json({ message: 'Attribute deleted' });
  } catch (error) {
    console.error('Delete product attribute error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /product-attributes/:id/values — add a value to an attribute
export const createAttributeValue = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const attributeId = parseInt(req.params.id as string, 10);
    const { value, sort_order } = req.body;

    if (!value?.trim()) {
      return res.status(400).json({ error: 'Value is required' });
    }

    // Verify attribute belongs to brand
    const attribute = await ProductAttribute.findOne({ where: { id: attributeId, brand_id: brandId } });
    if (!attribute) {
      return res.status(404).json({ error: 'Attribute not found' });
    }

    const attrValue = await ProductAttributeValue.create({
      attribute_id: attributeId,
      value: value.trim(),
      sort_order: sort_order ?? 0,
    });

    res.status(201).json(attrValue);
  } catch (error: any) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'This value already exists for the attribute' });
    }
    console.error('Create attribute value error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /product-attributes/:attrId/values/:id — update a value
export const updateAttributeValue = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const attributeId = parseInt(req.params.attrId as string, 10);
    const valueId = parseInt(req.params.id as string, 10);
    const { value, sort_order } = req.body;

    // Verify attribute belongs to brand
    const attribute = await ProductAttribute.findOne({ where: { id: attributeId, brand_id: brandId } });
    if (!attribute) {
      return res.status(404).json({ error: 'Attribute not found' });
    }

    const attrValue = await ProductAttributeValue.findOne({ where: { id: valueId, attribute_id: attributeId } });
    if (!attrValue) {
      return res.status(404).json({ error: 'Value not found' });
    }

    if (value !== undefined) (attrValue as any).value = value.trim();
    if (sort_order !== undefined) (attrValue as any).sort_order = sort_order;
    await attrValue.save();

    res.json(attrValue);
  } catch (error: any) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'This value already exists for the attribute' });
    }
    console.error('Update attribute value error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /product-attributes/:attrId/values/:id — delete a value (blocked if used by variants)
export const deleteAttributeValue = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const attributeId = parseInt(req.params.attrId as string, 10);
    const valueId = parseInt(req.params.id as string, 10);

    // Verify attribute belongs to brand
    const attribute = await ProductAttribute.findOne({ where: { id: attributeId, brand_id: brandId } });
    if (!attribute) {
      return res.status(404).json({ error: 'Attribute not found' });
    }

    const attrValue = await ProductAttributeValue.findOne({ where: { id: valueId, attribute_id: attributeId } });
    if (!attrValue) {
      return res.status(404).json({ error: 'Value not found' });
    }

    const usageCount = await ProductVariantAttribute.count({ where: { attribute_value_id: valueId } });
    if (usageCount > 0) {
      return res.status(400).json({ error: 'Cannot delete value: it is used by one or more product variants' });
    }

    await attrValue.destroy();
    res.json({ message: 'Value deleted' });
  } catch (error) {
    console.error('Delete attribute value error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
