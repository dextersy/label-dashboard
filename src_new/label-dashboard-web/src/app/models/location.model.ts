export interface Location {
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
  created_at?: string;
  updated_at?: string;
}

export interface ProductAttribute {
  id: number;
  brand_id: number;
  name: string;
  sort_order: number;
  values?: ProductAttributeValue[];
}

export interface ProductAttributeValue {
  id: number;
  attribute_id: number;
  value: string;
  sort_order: number;
  attribute?: { id: number; name: string };
}

export interface ProductVariant {
  id: number;
  product_id: number;
  sku?: string | null;
  price_override?: number | null;
  status: 'active' | 'inactive';
  image_id?: number | null;
  image?: import('./product.model').ProductImage;
  attributeValues?: ProductAttributeValue[];
}

export interface ProductInventoryLocation {
  location: Location;
  quantity: number;
}

export interface ProductVariantInventory {
  variant: ProductVariant;
  total_quantity: number;
  locations: ProductInventoryLocation[];
}

export interface ProductInventorySummary {
  product_id: number;
  has_variants: boolean;
  total_quantity: number;
  /** Present when has_variants = false */
  locations?: ProductInventoryLocation[];
  /** Present when has_variants = true */
  variants?: ProductVariantInventory[];
}

export type InventoryTransactionType = 'adjustment' | 'transfer_out' | 'transfer_in';

export interface InventoryTransaction {
  id: number;
  product_id: number;
  location_id: number;
  related_location_id?: number | null;
  type: InventoryTransactionType;
  quantity_change: number;
  quantity_after: number;
  notes?: string | null;
  created_by_user_id?: number | null;
  location?: { id: number; name: string };
  relatedLocation?: { id: number; name: string } | null;
  createdByUser?: { id: number; username?: string | null; email_address: string } | null;
  /** Present in location-level history responses */
  product?: { id: number; name: string } | null;
  /** Present in location-level history responses */
  variant?: { id: number; sku?: string | null; attributeValues?: Array<{ value: string; attribute?: { name: string } }> } | null;
  created_at?: string;
}

export interface InventoryHistoryResponse {
  total: number;
  transactions: InventoryTransaction[];
}
