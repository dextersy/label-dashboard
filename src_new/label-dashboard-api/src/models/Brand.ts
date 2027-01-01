import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

interface BrandAttributes {
  id: number;
  brand_name: string;
  logo_url?: string;
  brand_color: string;
  brand_website?: string;
  favicon_url?: string;
  paymongo_wallet_id?: string;
  payment_processing_fee_for_payouts?: number;
  release_submission_url?: string;
  catalog_prefix?: string;
  parent_brand?: number;
  music_transaction_fixed_fee?: number | null;
  music_revenue_percentage_fee?: number | null;
  music_fee_revenue_type?: 'net' | 'gross' | null;
  event_transaction_fixed_fee?: number | null;
  event_revenue_percentage_fee?: number | null;
  event_fee_revenue_type?: 'net' | 'gross' | null;
  fundraiser_transaction_fixed_fee?: number | null;
  fundraiser_revenue_percentage_fee?: number | null;
  fundraiser_fee_revenue_type?: 'net' | 'gross' | null;
  merch_transaction_fixed_fee?: number | null;
  merch_revenue_percentage_fee?: number | null;
  merch_fee_revenue_type?: 'net' | 'gross' | null;
  feature_music_workspace?: boolean;
  feature_merch_workspace?: boolean;
  feature_campaigns_workspace?: boolean;
  feature_sublabels?: boolean;
  feature_artist_profiles?: boolean;
  feature_music_releases?: boolean;
  artist_custom_fields?: object;
  about_us?: string;
  send_artist_balance_reminders?: boolean;
  is_active?: boolean;
  loyverse_enabled?: boolean;
  loyverse_api_key?: string;
  loyverse_webhook_secret?: string | null;
  loyverse_webhook_id?: string | null;
  loyverse_store_id?: string | null;
  woocommerce_enabled?: boolean;
  woocommerce_url?: string;
  woocommerce_consumer_key?: string;
  woocommerce_consumer_secret?: string;
  woocommerce_webhook_secret?: string | null;
  woocommerce_webhook_id?: number | null;
  payout_schedule?: '1st_and_16th' | '1st_of_month' | 'every_friday' | null;
  payout_on_event_close?: boolean;
  payout_threshold?: number | null;
  billing_company_name?: string | null;
  billing_address?: string | null;
  billing_tin?: string | null;
  wordpress_enabled?: boolean;
  wordpress_url?: string;
  wordpress_username?: string;
  wordpress_app_password?: string;
  lazada_enabled?: boolean;
  lazada_app_key?: string | null;
  lazada_app_secret?: string | null;
  lazada_seller_id?: string | null;
  lazada_country?: string | null;
  lazada_access_token?: string | null;
  lazada_refresh_token?: string | null;
  lazada_access_token_expires_at?: Date | null;
  lazada_refresh_token_expires_at?: Date | null;
  lazada_webhook_last_received_at?: Date | null;
}

interface BrandCreationAttributes extends Optional<BrandAttributes, 'id' | 'brand_color'> {}

// The only columns sent when a brand is turned into JSON, which mostly happens when it is included in an
// artist, release or event. Everything else (credentials, fees, wallet, billing details) stays on the
// server, and new columns are left out by default. Code can still read them (brand.woocommerce_url).
// If one endpoint needs more, name the fields in its response (see getBrandSettings), not here.
const JSON_FIELDS = ['id', 'brand_name', 'logo_url', 'brand_color'];

class Brand extends Model<BrandAttributes, BrandCreationAttributes> implements BrandAttributes {
  public id!: number;
  public brand_name!: string;
  public logo_url?: string;
  public brand_color!: string;
  public brand_website?: string;
  public favicon_url?: string;
  public paymongo_wallet_id?: string;
  public payment_processing_fee_for_payouts?: number;
  public release_submission_url?: string;
  public catalog_prefix?: string;
  public parent_brand?: number;
  public music_transaction_fixed_fee?: number | null;
  public music_revenue_percentage_fee?: number | null;
  public music_fee_revenue_type?: 'net' | 'gross' | null;
  public event_transaction_fixed_fee?: number | null;
  public event_revenue_percentage_fee?: number | null;
  public event_fee_revenue_type?: 'net' | 'gross' | null;
  public fundraiser_transaction_fixed_fee?: number | null;
  public fundraiser_revenue_percentage_fee?: number | null;
  public fundraiser_fee_revenue_type?: 'net' | 'gross' | null;
  public merch_transaction_fixed_fee?: number | null;
  public merch_revenue_percentage_fee?: number | null;
  public merch_fee_revenue_type?: 'net' | 'gross' | null;
  public feature_music_workspace?: boolean;
  public feature_merch_workspace?: boolean;
  public feature_campaigns_workspace?: boolean;
  public feature_sublabels?: boolean;
  public feature_artist_profiles?: boolean;
  public feature_music_releases?: boolean;
  public artist_custom_fields?: object;
  public about_us?: string;
  public send_artist_balance_reminders?: boolean;
  public is_active?: boolean;
  public loyverse_enabled?: boolean;
  public loyverse_api_key?: string;
  public loyverse_webhook_secret?: string | null;
  public loyverse_webhook_id?: string | null;
  public loyverse_store_id?: string | null;
  public woocommerce_enabled?: boolean;
  public woocommerce_url?: string;
  public woocommerce_consumer_key?: string;
  public woocommerce_consumer_secret?: string;
  public woocommerce_webhook_secret?: string | null;
  public woocommerce_webhook_id?: number | null;
  public payout_schedule?: '1st_and_16th' | '1st_of_month' | 'every_friday' | null;
  public payout_on_event_close?: boolean;
  public payout_threshold?: number | null;
  public billing_company_name?: string | null;
  public billing_address?: string | null;
  public billing_tin?: string | null;
  public wordpress_enabled?: boolean;
  public wordpress_url?: string;
  public wordpress_username?: string;
  public wordpress_app_password?: string;
  public lazada_enabled?: boolean;
  public lazada_app_key?: string | null;
  public lazada_app_secret?: string | null;
  public lazada_seller_id?: string | null;
  public lazada_country?: string | null;
  public lazada_access_token?: string | null;
  public lazada_refresh_token?: string | null;
  public lazada_access_token_expires_at?: Date | null;
  public lazada_refresh_token_expires_at?: Date | null;
  public lazada_webhook_last_received_at?: Date | null;

  // Association properties
  public parentBrand?: Brand;
  public childBrands?: Brand[];
  public domains?: any[];

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  // Overrides get() and not toJSON(), because Sequelize calls get({ plain: true }) on nested records:
  // a brand inside an artist or release never goes through its own toJSON().
  public get(key?: any, options?: any): any {
    const value = super.get(key, options);
    const isPlainCopy = typeof key === 'object' ? key?.plain : key === undefined && options?.plain;
    if (!isPlainCopy) return value;
    // Keys that aren't columns are nested records, which apply their own rules
    return Object.fromEntries(
      Object.entries(value).filter(([field]) => JSON_FIELDS.includes(field) || !(field in Brand.rawAttributes))
    );
  }
}

Brand.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    brand_name: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    logo_url: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    brand_color: {
      type: DataTypes.STRING(45),
      allowNull: false,
      defaultValue: '#ffffff',
    },
    brand_website: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    favicon_url: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    paymongo_wallet_id: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    payment_processing_fee_for_payouts: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      defaultValue: 0,
      get() {
        // Force conversion to number when reading from database
        const value = this.getDataValue('payment_processing_fee_for_payouts');
        return value !== null && value !== undefined ? parseFloat(String(value)) : value;
      },
      set(value: any) {
        // Force conversion to number when writing to database
        this.setDataValue('payment_processing_fee_for_payouts', value !== null && value !== undefined ? parseFloat(value) : value);
      }
    },
    release_submission_url: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    catalog_prefix: {
      type: DataTypes.STRING(10),
      allowNull: true,
      defaultValue: 'REL',
    },
    parent_brand: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'brand',
        key: 'id'
      }
    },
    // NULL means "follow the subscribed plan's default music fee"
    music_transaction_fixed_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('music_transaction_fixed_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('music_transaction_fixed_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    music_revenue_percentage_fee: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('music_revenue_percentage_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('music_revenue_percentage_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    music_fee_revenue_type: {
      type: DataTypes.ENUM('net', 'gross'),
      allowNull: true,
    },
    // NULL means "follow the subscribed plan's default fee"
    event_transaction_fixed_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('event_transaction_fixed_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('event_transaction_fixed_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    event_revenue_percentage_fee: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('event_revenue_percentage_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('event_revenue_percentage_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    event_fee_revenue_type: {
      type: DataTypes.ENUM('net', 'gross'),
      allowNull: true,
    },
    fundraiser_transaction_fixed_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('fundraiser_transaction_fixed_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('fundraiser_transaction_fixed_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    fundraiser_revenue_percentage_fee: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('fundraiser_revenue_percentage_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('fundraiser_revenue_percentage_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    fundraiser_fee_revenue_type: {
      type: DataTypes.ENUM('net', 'gross'),
      allowNull: true,
    },
    merch_transaction_fixed_fee: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('merch_transaction_fixed_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('merch_transaction_fixed_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    merch_revenue_percentage_fee: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('merch_revenue_percentage_fee');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('merch_revenue_percentage_fee', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    merch_fee_revenue_type: {
      type: DataTypes.ENUM('net', 'gross'),
      allowNull: true,
    },
    feature_music_workspace: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    feature_merch_workspace: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    feature_campaigns_workspace: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    feature_sublabels: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    feature_artist_profiles: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    feature_music_releases: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    artist_custom_fields: {
      type: DataTypes.JSON,
      allowNull: true,
    },
    about_us: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    send_artist_balance_reminders: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    is_active: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    loyverse_enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    loyverse_api_key: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    loyverse_webhook_secret: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    loyverse_webhook_id: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    loyverse_store_id: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    woocommerce_enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    woocommerce_url: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    woocommerce_consumer_key: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    woocommerce_consumer_secret: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    woocommerce_webhook_secret: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    woocommerce_webhook_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    payout_schedule: {
      type: DataTypes.ENUM('1st_and_16th', '1st_of_month', 'every_friday'),
      allowNull: true,
      defaultValue: null,
    },
    payout_on_event_close: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    payout_threshold: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      defaultValue: 1000,
      get() {
        const value = this.getDataValue('payout_threshold');
        return value !== null && value !== undefined ? parseFloat(String(value)) : null;
      },
      set(value: any) {
        this.setDataValue('payout_threshold', value !== null && value !== undefined ? parseFloat(value) : null);
      }
    },
    billing_company_name: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    billing_address: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    billing_tin: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    wordpress_enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    wordpress_url: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    wordpress_username: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    wordpress_app_password: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    lazada_enabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    lazada_app_key: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    lazada_app_secret: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    lazada_seller_id: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    lazada_country: {
      type: DataTypes.STRING(8),
      allowNull: true,
    },
    lazada_access_token: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lazada_refresh_token: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    lazada_access_token_expires_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lazada_refresh_token_expires_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    lazada_webhook_last_received_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'brand',
    timestamps: false,
  }
);

export default Brand;