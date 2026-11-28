import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface LocationAttributes {
  id: number;
  brand_id: number;
  name: string;
  description?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
  contact_person?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  is_default: boolean;
  created_at?: Date;
  updated_at?: Date;
}

interface LocationCreationAttributes extends Optional<LocationAttributes, 'id' | 'is_default'> {}

class Location extends Model<LocationAttributes, LocationCreationAttributes> implements LocationAttributes {
  public id!: number;
  public brand_id!: number;
  public name!: string;
  public description?: string | null;
  public address?: string | null;
  public city?: string | null;
  public country?: string | null;
  public contact_person?: string | null;
  public contact_phone?: string | null;
  public contact_email?: string | null;
  public is_default!: boolean;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

Location.init(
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
    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    address: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    city: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    country: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    contact_person: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    contact_phone: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
    contact_email: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    is_default: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    sequelize,
    tableName: 'location',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['brand_id'] },
      { unique: true, fields: ['brand_id'], where: { is_default: true }, name: 'location_brand_default_unique' },
    ],
  }
);

export default Location;
