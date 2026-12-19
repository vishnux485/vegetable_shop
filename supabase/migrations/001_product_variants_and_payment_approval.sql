-- =============================================================================
-- FreshCart — Reference Supabase/PostgreSQL Migration
-- 001_product_variants_and_payment_approval.sql
--
-- IMPORTANT NOTE:
-- This file is a safe, non-destructive REFERENCE migration for future Supabase
-- adoption. No Supabase project is attached in the current runtime environment;
-- the live app runs on Express + atomic JSON persistence (data/store.json)
-- with an equivalent auto-migration in server/store.ts.
-- =============================================================================

BEGIN;

-- 1. Sequence for globally unique, permanent Product Variant IDs (101, 102, ...)
CREATE SEQUENCE IF NOT EXISTS public.product_variant_code_seq
  AS integer
  START WITH 101
  INCREMENT BY 1
  NO CYCLE;

-- 2. Product Variants Table
CREATE TABLE IF NOT EXISTS public.product_variants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_code      integer NOT NULL UNIQUE DEFAULT nextval('public.product_variant_code_seq'),
  product_id        uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  pack_size         text NOT NULL,
  unit              text NOT NULL DEFAULT 'pack',
  price             numeric(10, 2) NOT NULL CHECK (price >= 0),
  pre_order_price   numeric(10, 2) NOT NULL CHECK (pre_order_price >= 0),
  stock_quantity    integer NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  is_available      boolean NOT NULL DEFAULT true,
  is_disabled       boolean NOT NULL DEFAULT false,
  image_url         text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_variants_unique_pack_per_product UNIQUE (product_id, pack_size)
);

-- Keep sequence ownership aligned and prevent duplicates
ALTER SEQUENCE public.product_variant_code_seq
  OWNED BY public.product_variants.variant_code;

CREATE INDEX IF NOT EXISTS idx_product_variants_product_id
  ON public.product_variants (product_id);

CREATE INDEX IF NOT EXISTS idx_product_variants_available
  ON public.product_variants (product_id, is_available, is_disabled);

-- Ensure existing rows do not collide with future generated variant_codes
SELECT setval(
  'public.product_variant_code_seq',
  GREATEST(COALESCE((SELECT MAX(variant_code) FROM public.product_variants), 100), 100),
  true
);

-- 3. Snapshot variant details on Order Items (preserves history even if variants change)
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_code integer,
  ADD COLUMN IF NOT EXISTS pack_size text;

CREATE INDEX IF NOT EXISTS idx_order_items_variant_id
  ON public.order_items (variant_id);

-- 4. Snapshot variant details & approval audit metadata on Pre-Orders
ALTER TABLE public.pre_orders
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_code integer,
  ADD COLUMN IF NOT EXISTS pack_size text,
  ADD COLUMN IF NOT EXISTS approved_by_admin_id uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_pre_orders_variant_id
  ON public.pre_orders (variant_id);

-- 5. Approval audit metadata on Orders (if missing)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS approved_by_admin_id uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

-- 6. Prevent clients from tampering with immutable variant_code or product_id
CREATE OR REPLACE FUNCTION public.protect_variant_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.variant_code IS DISTINCT FROM OLD.variant_code THEN
    RAISE EXCEPTION 'variant_code is permanent and cannot be modified';
  END IF;
  IF NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    RAISE EXCEPTION 'product_id on a variant cannot be modified';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_variant_identity ON public.product_variants;
CREATE TRIGGER trg_protect_variant_identity
  BEFORE UPDATE ON public.product_variants
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_variant_identity();

-- 7. Row Level Security (RLS)
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

-- Public & authenticated customers can read active, non-disabled variants
DROP POLICY IF EXISTS "variants_public_read" ON public.product_variants;
CREATE POLICY "variants_public_read"
  ON public.product_variants
  FOR SELECT
  USING (is_disabled = false AND is_available = true);

-- Only admins can manage variants (read disabled, insert, update, delete)
DROP POLICY IF EXISTS "variants_admin_all" ON public.product_variants;
CREATE POLICY "variants_admin_all"
  ON public.product_variants
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role = 'admin'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role = 'admin'
    )
  );

-- Shopkeepers may only view orders whose payment is verified & approved/paid
DROP POLICY IF EXISTS "orders_shopkeeper_read_verified_only" ON public.orders;
CREATE POLICY "orders_shopkeeper_read_verified_only"
  ON public.orders
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role = 'shopkeeper'
    )
    AND payment_verified = true
    AND payment_status IN ('Paid', 'Approved', 'Successful')
  );

DROP POLICY IF EXISTS "pre_orders_shopkeeper_read_verified_only" ON public.pre_orders;
CREATE POLICY "pre_orders_shopkeeper_read_verified_only"
  ON public.pre_orders
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid() AND u.role = 'shopkeeper'
    )
    AND payment_verified = true
    AND payment_status IN ('Paid', 'Approved', 'Successful')
  );

-- 8. Transactional Admin Manual UPI Payment Approval Function
-- Run strictly via service-role / admin-verified RPC to guarantee atomic
-- verification, duplicate prevention, variant stock deduction, and status transition.
CREATE OR REPLACE FUNCTION public.approve_manual_upi_payment(
  p_submission_id uuid,
  p_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.payment_verifications%ROWTYPE;
  v_item RECORD;
  v_variant public.product_variants%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  -- Lock submission row to prevent double approval races
  SELECT * INTO v_sub
  FROM public.payment_verifications
  WHERE id = p_submission_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment verification submission not found';
  END IF;

  IF v_sub.verification_status <> 'Pending' THEN
    RAISE EXCEPTION 'Payment submission has already been processed (status: %)', v_sub.verification_status;
  END IF;

  IF v_sub.order_type = 'normal' THEN
    -- Validate and deduct variant stock atomically
    FOR v_item IN
      SELECT * FROM public.order_items
      WHERE order_id = v_sub.order_id
    LOOP
      IF v_item.variant_id IS NOT NULL THEN
        SELECT * INTO v_variant
        FROM public.product_variants
        WHERE id = v_item.variant_id
        FOR UPDATE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Variant % not found for order item %', v_item.variant_code, v_item.product_name;
        END IF;

        IF v_variant.stock_quantity < v_item.quantity THEN
          RAISE EXCEPTION 'Insufficient stock for % (% #%). Available: %, Requested: %',
            v_item.product_name, v_item.pack_size, v_item.variant_code, v_variant.stock_quantity, v_item.quantity;
        END IF;

        UPDATE public.product_variants
        SET stock_quantity = stock_quantity - v_item.quantity,
            updated_at = v_now
        WHERE id = v_variant.id;
      END IF;
    END LOOP;

    UPDATE public.orders
    SET payment_status = 'Paid',
        payment_verified = true,
        order_status = 'Confirmed',
        approved_by_admin_id = p_admin_id,
        approved_at = v_now
    WHERE id = v_sub.order_id;

  ELSIF v_sub.order_type = 'pre_order' THEN
    UPDATE public.pre_orders
    SET payment_status = 'Paid',
        payment_verified = true,
        pre_order_status = 'Confirmed',
        approved_by_admin_id = p_admin_id,
        approved_at = v_now
    WHERE id = v_sub.order_id;
  ELSE
    RAISE EXCEPTION 'Unknown order_type: %', v_sub.order_type;
  END IF;

  UPDATE public.payment_verifications
  SET verification_status = 'Approved',
      reviewed_by_admin_id = p_admin_id,
      reviewed_at = v_now
  WHERE id = p_submission_id;

  RETURN jsonb_build_object(
    'ok', true,
    'submission_id', p_submission_id,
    'order_id', v_sub.order_id,
    'order_type', v_sub.order_type,
    'approved_at', v_now
  );
END;
$$;

COMMIT;
