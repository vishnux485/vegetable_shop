export type UserRole = 'admin' | 'shopkeeper' | 'customer';
export type AccountStatus = 'active' | 'inactive';
export type SellingUnit = 'KG' | 'Gram' | 'Piece' | 'Bunch' | 'Packet';
export type SellingUnitMeasurement = 'gram' | 'kg' | 'bunch' | 'packet';

export interface Profile {
  id: string;
  username?: string;
  full_name: string;
  email: string;
  mobile_number: string;
  address?: string;
  role: UserRole;
  status: AccountStatus;
  created_at: string;
}

export interface CustomerRecord {
  id: string;
  profile_id: string;
  customer_id: string; // e.g., USR1001
  username?: string;
  full_name: string;
  mobile_number: string;
  email: string;
  address?: string;
  status: AccountStatus;
  created_at: string;
}

export interface ShopkeeperRecord {
  id: string;
  profile_id: string;
  shopkeeper_id: string; // e.g., SHP1001
  username?: string;
  full_name: string;
  email: string;
  mobile_number: string;
  status: AccountStatus;
  orders_processed: number;
  created_at: string;
}

export interface Category {
  id: string;
  category_name: string;
  description: string;
  status: 'active' | 'inactive';
  created_at: string;
}

export interface ProductVariant {
  id: string; // Permanent internal ID (e.g. "var-101")
  variant_code: number; // Globally unique sequential integer ID (101, 102, 103...)
  product_id: string; // Foreign key to Product.id
  pack_size: string; // e.g. "100 g", "250 g", "500 g", "1 kg"
  unit: SellingUnit;
  price: number;
  pre_order_price?: number;
  stock_quantity: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
  image_url?: string;
  image_public_id?: string;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  product_code: string; // e.g., PRD1001
  product_name: string;
  category_id: string;
  image_url: string;
  image_public_id?: string;
  description: string;
  price: number;
  purchase_cost?: number; // Stored ONLY in admin-only /productCosts/{productId}, never exposed to customers or shopkeepers
  unit: SellingUnit;
  selling_unit_qty?: number; // Numeric packet weight/quantity (e.g. 250, 500, 1, 2, 5)
  selling_unit_measurement?: SellingUnitMeasurement; // 'gram' | 'kg' | 'bunch' | 'packet'
  stock_quantity: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
  featured: boolean;
  seasonal: boolean;
  offer_label: string;
  // Pre-order configuration (independent from normal stock)
  pre_order_enabled: boolean;
  pre_order_price: number;
  pre_order_expected_date: string;
  pre_order_min_qty: number;
  pre_order_max_qty: number;
  pre_order_window_start: string;
  pre_order_window_end: string;
  pre_order_booked_qty: number;
  // Populated from persistent productVariants records
  variants?: ProductVariant[];
  created_at: string;
  updated_at: string;
}

/**
 * STRICTLY PRICE-FREE shopkeeper-facing product projection.
 * Backed by the separate Firestore collection /shopkeeperProducts.
 * Must NEVER contain price, purchase_cost, margin, offer, or financial fields.
 */
export interface ShopkeeperProduct {
  id: string;
  product_code: string;
  product_name: string;
  category_id: string;
  description: string;
  image_url: string;
  unit: SellingUnit;
  selling_unit_qty?: number;
  selling_unit_measurement?: SellingUnitMeasurement;
  stock_quantity: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
  updated_at: string;
  variants?: ShopkeeperVariant[];
}

export interface ShopkeeperVariant {
  id: string;
  variant_code: number;
  product_id: string;
  pack_size: string;
  unit: SellingUnit;
  stock_quantity: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
  image_url?: string;
  updated_at: string;
}

export type ActiveOrderStatus = 'Confirmed' | 'Delivered';

export type NormalOrderStatus =
  | 'Pending'
  | 'Awaiting Payment'
  | 'Payment Verification Pending'
  | 'Payment Rejected'
  | 'Payment Failed'
  | 'Payment Cancelled'
  | 'Confirmed'
  | 'Processing'
  | 'Preparing'
  | 'Ready for Delivery'
  | 'Ready for Pickup'
  | 'Out for Delivery'
  | 'Delivered'
  | 'Completed'
  | 'Cancelled';

export type PaymentStatus =
  | 'Pending'
  | 'Awaiting Payment'
  | 'Processing'
  | 'Verification Pending'
  | 'UTR Submitted / Unverified'
  | 'Approved'
  | 'Paid'
  | 'Collected'
  | 'Rejected'
  | 'Successful'
  | 'Failed'
  | 'Cancelled'
  | 'Refunded';

export type PaymentProviderMethod = 'manual_upi' | 'manual_upi_qr' | 'cod' | 'razorpay';
export type PaymentProofStatus = 'submitted' | 'approved' | 'rejected';

export const isManualUpiMethod = (method?: string | null): boolean =>
  method === 'manual_upi' || method === 'manual_upi_qr';

// New orders are strictly 'pickup'; 'delivery' is retained read-only for historical Firestore records.
export type FulfillmentType = 'pickup' | 'delivery';

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: string;
  product_code?: string;
  variant_id?: string;
  variant_code?: number;
  pack_size?: string;
  product_name: string;
  unit: SellingUnit;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

/**
 * STRICTLY PRICE-FREE item snapshot for Shopkeeper fulfillment.
 */
export interface ShopkeeperOrderItem {
  variant_code?: number;
  product_id: string;
  product_code?: string;
  product_name: string;
  pack_size?: string;
  unit: SellingUnit;
  quantity: number;
}

export interface Order {
  id: string;
  order_id: string; // e.g., ORD1001
  customer_uid?: string;
  customer_id: string; // e.g., USR1001
  customer_name: string;
  customer_mobile: string;
  customer_email: string;
  fulfillment_type?: FulfillmentType;
  delivery_address?: string;
  delivery_instructions?: string;
  items: OrderItem[];
  subtotal?: number;
  delivery_charge?: number;
  discount?: number;
  total_amount: number;
  payment_method?: PaymentProviderMethod;
  payment_status: PaymentStatus;
  payment_verified: boolean;
  order_status: NormalOrderStatus;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  utr_number?: string;
  payment_proof_id?: string;
  payment_proof_public_id?: string;
  payment_proof_resource_type?: 'image';
  payment_proof_uploaded_at?: string;
  payment_proof_status?: PaymentProofStatus;
  payment_submitted_at?: string;
  payment_rejection_reason?: string;
  approved_by_admin_id?: string | null;
  approved_at?: string | null;
  processed_by_shopkeeper_id: string | null;
  stock_deducted?: boolean;
  stock_restored?: boolean;
  collected_at?: string | null;
  delivered_at?: string | null;
  status_updated_at?: string;
  status_updated_by_uid?: string;
  status_updated_by_role?: UserRole;
  status_updated_by_name?: string;
  created_at: string;
  updated_at: string;
}

/**
 * STRICTLY PRICE-FREE order mirror stored in /shopkeeperOrders.
 * Contains zero prices, subtotals, totals, discounts, delivery charges, payment methods, UTRs, or proofs.
 */
export interface ShopkeeperOrder {
  id: string;
  order_id: string; // e.g., ORD1001
  customer_id: string; // e.g., USR1001
  customer_name: string;
  customer_mobile: string;
  fulfillment_type?: FulfillmentType;
  delivery_address?: string;
  delivery_instructions?: string;
  items: ShopkeeperOrderItem[];
  order_status: NormalOrderStatus;
  processed_by_shopkeeper_id: string | null;
  delivered_at?: string | null;
  status_updated_at?: string;
  status_updated_by_uid?: string;
  status_updated_by_role?: UserRole;
  status_updated_by_name?: string;
  created_at: string;
  updated_at: string;
}

export type PreOrderStatus =
  | 'Pending'
  | 'Awaiting Payment'
  | 'Payment Verification Pending'
  | 'Payment Rejected'
  | 'Payment Failed'
  | 'Payment Cancelled'
  | 'Confirmed'
  | 'Processing'
  | 'Preparing'
  | 'Ready for Delivery'
  | 'Ready for Pickup'
  | 'Out for Delivery'
  | 'Delivered'
  | 'Completed'
  | 'Cancelled';

export interface PreOrder {
  id: string;
  pre_order_id: string | null; // e.g., PRE1001 — ONLY generated after admin verifies 100% full payment
  request_ref?: string;
  customer_uid?: string;
  customer_id: string;
  customer_name: string;
  customer_mobile: string;
  customer_email: string;
  delivery_address?: string;
  product_id: string;
  variant_id?: string;
  variant_code?: number;
  pack_size?: string;
  product_name: string;
  product_image: string;
  unit: SellingUnit;
  quantity: number;
  unit_price: number;
  total_amount: number;
  payment_method?: PaymentProviderMethod;
  payment_status: PaymentStatus;
  payment_verified: boolean;
  pre_order_status: PreOrderStatus;
  expected_collection_date: string;
  notes: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  utr_number?: string;
  payment_proof_id?: string;
  payment_proof_public_id?: string;
  payment_proof_resource_type?: 'image';
  payment_proof_uploaded_at?: string;
  payment_proof_status?: PaymentProofStatus;
  payment_submitted_at?: string;
  payment_rejection_reason?: string;
  approved_by_admin_id?: string | null;
  approved_at?: string | null;
  processed_by_shopkeeper_id: string | null;
  status_updated_at?: string;
  status_updated_by_uid?: string;
  status_updated_by_role?: UserRole;
  status_updated_by_name?: string;
  created_at: string;
  updated_at: string;
}

/**
 * STRICTLY PRICE-FREE pre-order mirror stored in /shopkeeperPreOrders.
 * Contains zero prices, totals, or payment amounts.
 */
export interface ShopkeeperPreOrder {
  id: string;
  pre_order_id: string;
  customer_id: string;
  customer_name: string;
  customer_mobile: string;
  variant_code?: number;
  product_name: string;
  pack_size?: string;
  unit: SellingUnit;
  quantity: number;
  product_image: string;
  expected_collection_date: string;
  notes: string;
  pre_order_status: PreOrderStatus;
  processed_by_shopkeeper_id: string | null;
  status_updated_at?: string;
  status_updated_by_uid?: string;
  status_updated_by_role?: UserRole;
  status_updated_by_name?: string;
  created_at: string;
  updated_at: string;
}

export interface OrderStatusHistoryEntry {
  id: string;
  order_internal_id: string;
  order_ref: string;
  order_kind: 'normal' | 'preorder';
  previous_status: string;
  new_status: string;
  updated_by_uid: string;
  updated_by_role: UserRole;
  updated_by_name: string;
  timestamp: string;
}

export interface PaymentVerificationHistoryEntry {
  action: 'submitted' | 'resubmitted' | 'approved' | 'rejected';
  actor_id: string;
  actor_role: UserRole;
  actor_name: string;
  note: string;
  timestamp: string;
}

export interface PaymentVerificationSubmission {
  id: string;
  order_type: 'normal_order' | 'pre_order_full';
  order_internal_id: string;
  order_ref: string;
  customer_profile_id: string;
  customer_id: string;
  customer_name: string;
  customer_mobile: string;
  items_summary: string;
  items_detail?: {
    variant_code?: number;
    product_name: string;
    pack_size?: string;
    quantity: number;
    unit: string;
    unit_price: number;
    subtotal: number;
  }[];
  expected_collection_date?: string;
  amount: number;
  utr_number: string;
  proof_file_name: string;
  proof_storage_key: string;
  proof_download_url?: string;
  proof_mime_type: string;
  proof_size_bytes: number;
  payment_method?: PaymentProviderMethod;
  payment_proof_public_id?: string;
  payment_proof_resource_type?: 'image';
  payment_proof_format?: string;
  payment_proof_uploaded_at?: string;
  payment_proof_status?: PaymentProofStatus;
  status: 'Verification Pending' | 'Approved' | 'Rejected';
  rejection_reason: string;
  submitted_at: string;
  reviewed_by_admin_id: string | null;
  reviewed_by_admin_name: string | null;
  reviewed_at: string | null;
  history: PaymentVerificationHistoryEntry[];
}

export interface ManualUpiSettings {
  enabled: boolean;
  upi_id: string;
  display_name: string;
  qr_image_url: string;
  qr_public_id?: string;
  instructions: string;
  updated_at: string;
}

export interface PaymentRecord {
  id: string;
  customer_uid?: string;
  customer_id: string;
  customer_name: string;
  order_id: string | null;
  pre_order_id: string | null;
  payment_gateway: 'Razorpay' | 'Manual UPI' | 'Cash on Delivery';
  gateway_mode: 'live' | 'test_simulator' | 'manual_upi' | 'cod';
  razorpay_order_id: string;
  transaction_id: string;
  amount: number;
  currency?: string;
  payment_type: 'normal_order' | 'pre_order_full';
  payment_status: PaymentStatus;
  verified: boolean;
  created_at: string;
  updated_at?: string;
}

export interface PaymentTransactionRecord {
  id: string;
  payment_id: string;
  order_id: string;
  event_type: string;
  previous_status: string;
  new_status: string;
  gateway_event_id: string;
  actor_uid: string;
  actor_role: UserRole;
  note: string;
  timestamp: string;
}

export interface InventoryLog {
  id: string;
  product_id: string;
  product_code?: string;
  product_name: string;
  change_type:
    | 'manual_add'
    | 'manual_deduct'
    | 'manual_set'
    | 'order_deduct'
    | 'order_restock'
    | 'initial_seed'
    | 'shopkeeper_adjust';
  quantity_changed: number;
  previous_quantity: number;
  new_quantity: number;
  reference_id: string;
  reason?: string;
  note: string;
  actor_uid?: string;
  actor_role?: UserRole;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  recipient_role: UserRole;
  recipient_profile_id: string | null;
  title: string;
  message: string;
  type: 'order' | 'preorder' | 'payment' | 'stock' | 'system';
  reference_id: string;
  read: boolean;
  created_at: string;
}

export interface StoreSettings {
  store_name: string;
  contact_phone: string;
  contact_email: string;
  store_address: string;
  pickup_hours: string;
  low_stock_threshold: number;
  delivery_charge?: number;
  free_delivery_threshold?: number;
  cod_enabled?: boolean;
  razorpay_configured: boolean;
  manual_upi_enabled?: boolean;
}

export interface AuthSessionUser {
  id: string;
  username?: string;
  full_name: string;
  email: string;
  mobile_number: string;
  address?: string;
  role: UserRole;
  status: AccountStatus;
  customer_id?: string;
  shopkeeper_id?: string;
}

export interface StockReservationInfo {
  reservationId: string;
  expiresAt: string;
  ttlMs: number;
}

export interface PersistedCartItem {
  product_id: string;
  product_code: string;
  product_name: string;
  variant_id: string;
  variant_code: number;
  pack_size: string;
  unit: SellingUnit;
  selling_unit_qty?: number;
  selling_unit_measurement?: SellingUnitMeasurement;
  price: number;
  image_url: string;
  quantity: number;
}

export interface CartItem {
  product: Product;
  variant: ProductVariant;
  quantity: number;
  unavailableReason?: string;
}
