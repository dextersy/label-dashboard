import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

export type InventoryTransactionType = 'adjustment' | 'transfer_out' | 'transfer_in' | 'sale' | 'return';

interface InventoryTransactionAttributes {
  id: number;
  product_id: number;
  location_id: number;
  /** For transfers: the other location involved (source for transfer_in, destination for transfer_out) */
  related_location_id?: number | null;
  variant_id?: number | null;
  type: InventoryTransactionType;
  /** Positive = added, negative = removed */
  quantity_change: number;
  /** Quantity at this location after the transaction */
  quantity_after: number;
  notes?: string | null;
  created_by_user_id?: number | null;
  /** Channel that originated this transaction, e.g. 'manual' or 'woocommerce_order' */
  source?: string | null;
  /** External reference, e.g. the WooCommerce order ID, for idempotency checks */
  source_reference?: string | null;
  created_at?: Date;
  updated_at?: Date;
}

interface InventoryTransactionCreationAttributes extends Optional<InventoryTransactionAttributes, 'id'> {}

class InventoryTransaction extends Model<InventoryTransactionAttributes, InventoryTransactionCreationAttributes> implements InventoryTransactionAttributes {
  public id!: number;
  public product_id!: number;
  public location_id!: number;
  public related_location_id?: number | null;
  public variant_id?: number | null;
  public type!: InventoryTransactionType;
  public quantity_change!: number;
  public quantity_after!: number;
  public notes?: string | null;
  public created_by_user_id?: number | null;
  public source?: string | null;
  public source_reference?: string | null;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

InventoryTransaction.init(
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
    related_location_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    variant_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    type: {
      type: DataTypes.ENUM('adjustment', 'transfer_out', 'transfer_in', 'sale', 'return'),
      allowNull: false,
    },
    quantity_change: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    quantity_after: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    created_by_user_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    source: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
    source_reference: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'inventory_transaction',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['product_id'] },
      { fields: ['location_id'] },
      { fields: ['product_id', 'location_id'] },
    ],
  }
);

export default InventoryTransaction;
