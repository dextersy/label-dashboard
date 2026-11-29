import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface ProductAttributeValueAttributes {
  id: number;
  attribute_id: number;
  value: string;
  sort_order: number;
  created_at?: Date;
  updated_at?: Date;
}

interface ProductAttributeValueCreationAttributes extends Optional<ProductAttributeValueAttributes, 'id' | 'sort_order'> {}

class ProductAttributeValue extends Model<ProductAttributeValueAttributes, ProductAttributeValueCreationAttributes> implements ProductAttributeValueAttributes {
  public id!: number;
  public attribute_id!: number;
  public value!: string;
  public sort_order!: number;

  public attribute?: any;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

ProductAttributeValue.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    attribute_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    value: {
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
    tableName: 'product_attribute_value',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['attribute_id'] },
      {
        unique: true,
        fields: ['attribute_id', 'value'],
        name: 'product_attribute_value_attr_value_unique',
      },
    ],
  }
);

export default ProductAttributeValue;
