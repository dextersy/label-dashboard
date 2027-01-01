import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface ProductImageAttributes {
  id: number;
  product_id: number;
  path: string;
  sort_order: number;
  woocommerce_image_id: number | null;
  is_primary: boolean;
  file_size?: number | null;
}

interface ProductImageCreationAttributes extends Optional<ProductImageAttributes, 'id' | 'sort_order' | 'woocommerce_image_id' | 'is_primary' | 'file_size'> {}

class ProductImage extends Model<ProductImageAttributes, ProductImageCreationAttributes> implements ProductImageAttributes {
  public id!: number;
  public product_id!: number;
  public path!: string;
  public sort_order!: number;
  public woocommerce_image_id!: number | null;
  public is_primary!: boolean;
  /** Bytes in our S3 bucket. Null when `path` is an image hosted by the WooCommerce store. */
  public file_size?: number | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

ProductImage.init(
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
    path: {
      type: DataTypes.STRING(500),
      allowNull: false,
    },
    sort_order: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    woocommerce_image_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    is_primary: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    file_size: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'product_image',
    timestamps: false,
    indexes: [
      { fields: ['product_id'] },
      {
        unique: true,
        fields: ['product_id'],
        where: { is_primary: true },
        name: 'product_image_one_primary_per_product',
      },
    ],
  }
);

export default ProductImage;
