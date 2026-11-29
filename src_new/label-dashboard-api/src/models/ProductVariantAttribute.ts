import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database';

interface ProductVariantAttributeAttributes {
  variant_id: number;
  attribute_value_id: number;
}

class ProductVariantAttribute extends Model<ProductVariantAttributeAttributes> implements ProductVariantAttributeAttributes {
  public variant_id!: number;
  public attribute_value_id!: number;
}

ProductVariantAttribute.init(
  {
    variant_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
    attribute_value_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
  },
  {
    sequelize,
    tableName: 'product_variant_attribute',
    timestamps: false,
    indexes: [
      { fields: ['variant_id'] },
      { fields: ['attribute_value_id'] },
    ],
  }
);

export default ProductVariantAttribute;
