import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

type EarningType = 'Sync' | 'Streaming' | 'Downloads' | 'Physical' | 'Merch';

interface ReleaseAssociation {
  id: number;
  title: string;
  brand_id?: number;
}

interface SongAssociation {
  id: number;
  title: string;
}

interface EarningAttributes {
  id: number;
  release_id?: number | null;
  product_id?: number | null;
  song_id?: number | null;
  type: EarningType;
  amount?: number;
  description?: string;
  date_recorded: Date;
  platform_fee?: number;
  recorded_by_brand_id?: number | null;
}

interface EarningCreationAttributes extends Optional<EarningAttributes, 'id' | 'type' | 'song_id'> {}

class Earning extends Model<EarningAttributes, EarningCreationAttributes> implements EarningAttributes {
  public id!: number;
  public release_id?: number | null;
  public product_id?: number | null;
  public song_id?: number | null;
  public type!: EarningType;
  public amount?: number;
  public description?: string;
  public date_recorded!: Date;
  public platform_fee?: number;
  public recorded_by_brand_id?: number | null;

  // Associations
  public release?: ReleaseAssociation;
  public product?: any;
  public song?: SongAssociation;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

Earning.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    release_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    product_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    song_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    type: {
      type: DataTypes.ENUM('Sync', 'Streaming', 'Downloads', 'Physical', 'Merch'),
      allowNull: false,
      defaultValue: 'Streaming',
    },
    amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
    },
    description: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    date_recorded: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    platform_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      defaultValue: 0,
      get() {
        const value = this.getDataValue('platform_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : value;
      },
      set(value: any) {
        this.setDataValue('platform_fee', value !== null && value !== undefined ? parseFloat(value) : value);
      }
    },
    recorded_by_brand_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    sequelize,
    tableName: 'earning',
    timestamps: false,
    indexes: [
      { fields: ['release_id'] },
      { fields: ['product_id'] },
      { fields: ['recorded_by_brand_id'] },
      { fields: ['date_recorded'] },
    ],
  }
);

export default Earning;