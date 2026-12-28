export interface ProductCategory {
  id: number;
  brand_id?: number;
  name: string;
  slug?: string | null;
  description?: string | null;
  color?: string | null;
  sort_order?: number;
  is_visible?: boolean;
  woocommerce_id?: number | null;
  shopify_id?: string | null;
  loyverse_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface Product {
  id: number;
  name: string;
  sku?: string | null;
  description?: string | null;
  price?: number | null;
  brand_id: number;
  release_id?: number | null;
  artist_id?: number | null;
  status: 'active' | 'inactive' | 'archived';
  has_variants?: boolean;
  woocommerce_id?: number | null;
  sync_to_woocommerce?: boolean;
  track_inventory?: boolean;
  woocommerce_inventory_location_id?: number | null;
  woocommerce_shipping_class?: string | null;
  woocommerce_tags?: string[] | null;
  woocommerce_original_price?: number | null;
  loyverse_id?: string | null;
  sync_to_loyverse?: boolean;
  barcode?: string | null;
  weight?: number | null;
  package_length?: number | null;
  package_width?: number | null;
  package_height?: number | null;
  lazada_id?: string | null;
  lazada_category_id?: string | null;
  lazada_inventory_location_id?: number | null;
  sync_to_lazada?: boolean;
  lazada_is_preorder?: boolean;
  lazada_days_to_ship?: number | null;
  release?: {
    id: number;
    title: string;
    catalog_no?: string;
    cover_art?: string;
  };
  artist?: {
    id: number;
    name: string;
    profile_photo?: string | null;
  };
  images?: ProductImage[];
  productArtists?: ProductArtistSplit[];
  categories?: ProductCategory[];
  stock_count?: number;
  locked?: boolean;
}

export interface ProductImage {
  id: number;
  product_id: number;
  path: string;
  sort_order: number;
  is_primary: boolean;
  woocommerce_image_id?: number | null;
}

export interface ProductArtistSplit {
  artist_id: number;
  product_id: number;
  merch_royalty_percentage: number;
  merch_royalty_type: 'Revenue' | 'Profit';
  artist?: {
    id: number;
    name: string;
  };
}

export interface EarningTarget {
  releases: Array<{
    id: number;
    title: string;
    catalog_no?: string;
    cover_art?: string;
    brand?: { brand_name: string };
  }>;
  products: Array<{
    id: number;
    name: string;
    sku?: string;
    images?: Array<{ path: string }>;
  }>;
}
