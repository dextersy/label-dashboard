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

export interface ProductInventoryLocation {
  location: Location;
  quantity: number;
}

export interface ProductInventorySummary {
  product_id: number;
  total_quantity: number;
  locations: ProductInventoryLocation[];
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
  created_at?: string;
}

export interface InventoryHistoryResponse {
  total: number;
  transactions: InventoryTransaction[];
}
