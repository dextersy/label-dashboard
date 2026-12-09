import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

type SyncIntegration = 'woocommerce' | 'loyverse';
type SyncItemType = 'product' | 'category';

interface SyncIgnoreExternalAttributes {
  id: number;
  brand_id: number;
  integration: SyncIntegration;
  item_type: SyncItemType;
  external_id: string;
  created_at?: Date;
  updated_at?: Date;
}

interface SyncIgnoreExternalCreationAttributes extends Optional<SyncIgnoreExternalAttributes, 'id'> {}

class SyncIgnoreExternal extends Model<SyncIgnoreExternalAttributes, SyncIgnoreExternalCreationAttributes> implements SyncIgnoreExternalAttributes {
  public id!: number;
  public brand_id!: number;
  public integration!: SyncIntegration;
  public item_type!: SyncItemType;
  public external_id!: string;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

SyncIgnoreExternal.init(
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
    integration: {
      type: DataTypes.ENUM('woocommerce', 'loyverse'),
      allowNull: false,
    },
    item_type: {
      type: DataTypes.ENUM('product', 'category'),
      allowNull: false,
    },
    external_id: {
      type: DataTypes.STRING(128),
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'sync_ignore_external',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['brand_id', 'integration', 'item_type', 'external_id'], unique: true, name: 'sync_ignore_external_unique' },
    ],
  }
);

export default SyncIgnoreExternal;
