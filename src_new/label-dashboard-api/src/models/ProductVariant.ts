import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

type ProductVariantStatus = 'active' | 'inactive';

interface ProductVariantAttributes {
  id: number;
  product_id: number;
  sku?: string | null;
  price_override?: number | null;
  status: ProductVariantStatus;
  woocommerce_id?: number | null;
  loyverse_id?: string | null;
  image_id?: number | null;
  shopee_model_id?: number | null;
  created_at?: Date;
  updated_at?: Date;
}

interface ProductVariantCreationAttributes extends Optional<ProductVariantAttributes, 'id' | 'status'> {}

class ProductVariant extends Model<ProductVariantAttributes, ProductVariantCreationAttributes> implements ProductVariantAttributes {
  public id!: number;
  public product_id!: number;
  public sku?: string | null;
  public price_override?: number | null;
  public status!: ProductVariantStatus;
  public woocommerce_id?: number | null;
  public loyverse_id?: string | null;
  public image_id?: number | null;
  public shopee_model_id?: number | null;

  // Association properties
  public attributeValues?: any[];
  public image?: any;

  public readonly created_at!: Date;
  public readonly updated_at!: Date;
}

ProductVariant.init(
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
    sku: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    price_override: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const v = this.getDataValue('price_override');
        return v !== null && v !== undefined ? parseFloat(String(v)) : null;
      },
      set(v: any) {
        this.setDataValue('price_override', v !== null && v !== undefined ? parseFloat(v) : null);
      },
    },
    status: {
      type: DataTypes.ENUM('active', 'inactive'),
      allowNull: false,
      defaultValue: 'active',
    },
    woocommerce_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    loyverse_id: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    image_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    shopee_model_id: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'product_variant',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    indexes: [
      { fields: ['product_id'] },
      { fields: ['product_id', 'status'] },
    ],
  }
);

export default ProductVariant;
