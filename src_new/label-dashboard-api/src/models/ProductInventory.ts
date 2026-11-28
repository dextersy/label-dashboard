import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface ProductInventoryAttributes {
  id: number;
  product_id: number;
  location_id: number;
  quantity: number;
  created_at?: Date;
  updated_at?: Date;
}

interface ProductInventoryCreationAttributes extends Optional<ProductInventoryAttributes, 'id' | 'quantity'> {}

class ProductInventory extends Model<ProductInventoryAttributes, ProductInventoryCreationAttributes> implements ProductInventoryAttributes {
  public id!: number;
  public product_id!: number;
  public location_id!: number;
  public quantity!: number;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

ProductInventory.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    product_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    location_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    quantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    sequelize,
    tableName: 'product_inventory',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { unique: true, fields: ['product_id', 'location_id'], name: 'product_inventory_product_location_unique' },
      { fields: ['location_id'] },
    ],
  }
);

export default ProductInventory;
