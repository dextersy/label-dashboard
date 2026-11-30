import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface ProductAttributeAttributes {
  id: number;
  brand_id: number;
  product_id?: number | null;
  name: string;
  sort_order: number;
  created_at?: Date;
  updated_at?: Date;
}

interface ProductAttributeCreationAttributes extends Optional<ProductAttributeAttributes, 'id' | 'sort_order'> {}

class ProductAttribute extends Model<ProductAttributeAttributes, ProductAttributeCreationAttributes> implements ProductAttributeAttributes {
  public id!: number;
  public brand_id!: number;
  public product_id?: number | null;
  public name!: string;
  public sort_order!: number;

  public values?: any[];

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

ProductAttribute.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    brand_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    product_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    sort_order: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    sequelize,
    tableName: 'product_attribute',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['brand_id'] },
      {
        unique: true,
        fields: ['product_id', 'name'],
        name: 'product_attribute_product_name_unique',
      },
    ],
  }
);

export default ProductAttribute;
