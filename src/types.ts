export type UserRole = 'admin' | 'shopkeeper' | 'customer';
export type AccountStatus = 'active' | 'inactive';
export type SellingUnit = 'KG' | 'Gram' | 'Piece' | 'Bunch' | 'Packet';

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  mobile_number: string;
  role: UserRole;
  status: AccountStatus;
  created_at: string;
}

export interface CustomerRecord {
  id: string;
  profile_id: string;
  customer_id: string; // e.g., USR1001
  full_name: string;
  mobile_number: string;
  email: string;
  status: AccountStatus;
  created_at: string;
}

export interface ShopkeeperRecord {
  id: string;
  profile_id: string;
  shopkeeper_id: string; // e.g., SHP1001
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
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  product_code: string; // e.g., PRD1001
  product_name: string;
  category_id: string;
  image_url: string;
  description: string;
  price: number;
  unit: SellingUnit;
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
  // Populated by API responses from persistent product_variants records
  variants?: ProductVariant[];
  created_at: string;
  updated_at: string;
}

export type NormalOrderStatus =
  | 'Awaiting Payment'
  | 'Payment Verification Pending'
  | 'Payment Rejected'
  | 'Payment Failed'
  | 'Payment Cancelled'
  | 'Confirmed'
  | 'Preparing'
  | 'Ready for Pickup'
  | 'Completed'
  | 'Cancelled';

export type PaymentStatus =
  | 'Awaiting Payment'
  | 'Verification Pending'
  | 'Approved'
  | 'Paid'
  | 'Rejected'
  | 'Successful'
  | 'Failed'
  | 'Cancelled'
  | 'Refunded';

export type PaymentProviderMethod = 'manual_upi' | 'razorpay';

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: string;
  variant_id?: string;
  variant_code?: number; // Snapshot of permanent unique Product Variant ID (e.g., 101)
  pack_size?: string; // Snapshot of pack size (e.g., "100 g")
  product_name: string;
  unit: SellingUnit;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

export interface Order {
  id: string;
  order_id: string; // e.g., ORD1001
  customer_id: string; // e.g., USR1001
  customer_name: string;
  customer_mobile: string;
  customer_email: string;
  items: OrderItem[];
  total_amount: number;
  payment_method?: PaymentProviderMethod;
  payment_status: PaymentStatus;
  payment_verified: boolean;
  order_status: NormalOrderStatus;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  utr_number?: string;
  payment_proof_id?: string;
  payment_submitted_at?: string;
  payment_rejection_reason?: string;
  approved_by_admin_id?: string | null;
  approved_at?: string | null;
  processed_by_shopkeeper_id: string | null;
  created_at: string;
  updated_at: string;
}

export type PreOrderStatus =
  | 'Awaiting Payment'
  | 'Payment Verification Pending'
  | 'Payment Rejected'
  | 'Payment Failed'
  | 'Payment Cancelled'
  | 'Confirmed'
  | 'Preparing'
  | 'Ready for Pickup'
  | 'Completed'
  | 'Cancelled';

/**
 * STRICT BUSINESS RULE:
 * Pre-orders support 100% FULL PAYMENT ONLY during booking.
 * Do NOT add advance_amount or remaining_amount fields here.
 */
export interface PreOrder {
  id: string;
  pre_order_id: string | null; // e.g., PRE1001 — ONLY generated after backend/admin verifies 100% full payment
  request_ref?: string; // Temporary reference while awaiting manual UPI verification
  customer_id: string; // e.g., USR1001
  customer_name: string;
  customer_mobile: string;
  customer_email: string;
  product_id: string;
  variant_id?: string;
  variant_code?: number; // Snapshot of permanent unique Product Variant ID
  pack_size?: string; // Snapshot of selected pack size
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
  payment_submitted_at?: string;
  payment_rejection_reason?: string;
  approved_by_admin_id?: string | null;
  approved_at?: string | null;
  processed_by_shopkeeper_id: string | null;
  created_at: string;
  updated_at: string;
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
  order_ref: string; // e.g. ORD1001 or PRE1001 (or REQ-PRE-xxxx before approval)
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
  proof_mime_type: string;
  proof_size_bytes: number;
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
  instructions: string;
  updated_at: string;
}

export interface PaymentRecord {
  id: string;
  customer_id: string;
  customer_name: string;
  order_id: string | null;
  pre_order_id: string | null;
  payment_gateway: 'Razorpay' | 'Manual UPI';
  gateway_mode: 'live' | 'test_simulator' | 'manual_upi';
  razorpay_order_id: string;
  transaction_id: string;
  amount: number;
  payment_type: 'normal_order' | 'pre_order_full';
  payment_status: PaymentStatus;
  verified: boolean;
  created_at: string;
}

export interface InventoryLog {
  id: string;
  product_id: string;
  product_name: string;
  change_type: 'manual_add' | 'manual_deduct' | 'manual_set' | 'order_deduct' | 'order_restock' | 'initial_seed';
  quantity_changed: number;
  previous_quantity: number;
  new_quantity: number;
  reference_id: string;
  note: string;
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
  razorpay_configured: boolean;
  manual_upi_enabled?: boolean;
}

export interface AuthSessionUser {
  id: string;
  full_name: string;
  email: string;
  mobile_number: string;
  role: UserRole;
  status: AccountStatus;
  customer_id?: string;
  shopkeeper_id?: string;
}

export interface CartItem {
  product: Product;
  variant: ProductVariant;
  quantity: number;
}
