import { DataTypes, Model, Optional, Op } from 'sequelize';
import { sequelize } from '../config/database';

type ProductStatus = 'active' | 'inactive' | 'archived';

interface ProductAttributes {
  id: number;
  name: string;
  sku?: string | null;
  description?: string | null;
  price?: number | null;
  brand_id: number;
  release_id?: number | null;
  artist_id?: number | null;
  status: ProductStatus;
  has_variants: boolean;
  woocommerce_id?: number | null;
  sync_to_woocommerce?: boolean;
  woocommerce_inventory_location_id?: number | null;
  track_inventory?: boolean;
  stock_push_pending?: boolean;
  loyverse_id?: string | null;
  sync_to_loyverse?: boolean;
  loyverse_inventory_location_id?: number | null;
  barcode?: string | null;
  ignore_woocommerce_sync?: boolean;
  ignore_loyverse_sync?: boolean;
  woocommerce_shipping_class?: string | null;
  woocommerce_tags?: string | null;
  woocommerce_original_price?: number | null;
  weight?: number | null;
  package_length?: number | null;
  package_width?: number | null;
  package_height?: number | null;
  lazada_id?: string | null;
  lazada_sku_id?: string | null;
  lazada_category_id?: string | null;
  sync_to_lazada?: boolean;
  lazada_inventory_location_id?: number | null;
  lazada_is_preorder?: boolean;
  lazada_days_to_ship?: number | null;
}

interface ProductCreationAttributes extends Optional<ProductAttributes, 'id' | 'status' | 'has_variants'> {}

class Product extends Model<ProductAttributes, ProductCreationAttributes> implements ProductAttributes {
  public id!: number;
  public name!: string;
  public sku?: string | null;
  public description?: string | null;
  public price?: number | null;
  public brand_id!: number;
  public release_id?: number | null;
  public artist_id?: number | null;
  public status!: ProductStatus;
  public has_variants!: boolean;
  public woocommerce_id?: number | null;
  public sync_to_woocommerce?: boolean;
  public woocommerce_inventory_location_id?: number | null;
  public track_inventory?: boolean;
  public stock_push_pending?: boolean;
  public loyverse_id?: string | null;
  public sync_to_loyverse?: boolean;
  public loyverse_inventory_location_id?: number | null;
  public barcode?: string | null;
  public ignore_woocommerce_sync?: boolean;
  public ignore_loyverse_sync?: boolean;
  public woocommerce_shipping_class?: string | null;
  public woocommerce_tags?: string | null;
  public woocommerce_original_price?: number | null;
  public weight?: number | null;
  public package_length?: number | null;
  public package_width?: number | null;
  public package_height?: number | null;
  public lazada_id?: string | null;
  public lazada_sku_id?: string | null;
  public lazada_category_id?: string | null;
  public sync_to_lazada?: boolean;
  public lazada_inventory_location_id?: number | null;
  public lazada_is_preorder?: boolean;
  public lazada_days_to_ship?: number | null;

  // Association properties
  public brand?: any;
  public release?: any;
  public artist?: any;
  public images?: any[];
  public productArtists?: any[];
  public earnings?: any[];

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

Product.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    sku: {
      type: DataTypes.STRING(50),
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('price');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('price', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    brand_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    release_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    artist_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive', 'archived'),
      allowNull: false,
      defaultValue: 'active',
    },
    has_variants: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    woocommerce_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    sync_to_woocommerce: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    woocommerce_inventory_location_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    track_inventory: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // Stock changed while the product was locked; see utils/missedStock.ts
    stock_push_pending: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    loyverse_id: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    sync_to_loyverse: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    loyverse_inventory_location_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    barcode: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    ignore_woocommerce_sync: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    ignore_loyverse_sync: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    woocommerce_shipping_class: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    woocommerce_tags: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    woocommerce_original_price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('woocommerce_original_price');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('woocommerce_original_price', value !== null && value !== undefined ? parseFloat(value) : null);
      },
    },
    weight: {
      type: DataTypes.DECIMAL(8, 3),
      allowNull: true,
    },
    package_length: {
      type: DataTypes.DECIMAL(8, 2),
      allowNull: true,
    },
    package_width: {
      type: DataTypes.DECIMAL(8, 2),
      allowNull: true,
    },
    package_height: {
      type: DataTypes.DECIMAL(8, 2),
      allowNull: true,
    },
    lazada_id: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    lazada_sku_id: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    lazada_category_id: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    sync_to_lazada: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    lazada_inventory_location_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    lazada_is_preorder: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    lazada_days_to_ship: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'product',
    timestamps: false,
    indexes: [
      { fields: ['brand_id'] },
      { fields: ['brand_id', 'status'] },
      { fields: ['release_id'] },
      { fields: ['artist_id'] },
      {
        unique: true,
        fields: ['brand_id', 'sku'],
        where: { sku: { [Op.ne]: null }, status: { [Op.ne]: 'archived' } },
        name: 'product_brand_sku_unique',
      },
    ],
  }
);

export default Product;
