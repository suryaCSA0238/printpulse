-- PrintPulse Postgres Schema for Supabase (ap-south-1 Mumbai)
-- Strict RLS enabled on all public tables (backend accesses via server-side credentials)

CREATE TABLE IF NOT EXISTS public.users (
  id BIGSERIAL PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('customer', 'print_shop', 'printer_owner', 'admin')),
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  college_name TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  suspension_reason TEXT NOT NULL DEFAULT '',
  is_online BOOLEAN NOT NULL DEFAULT TRUE,
  rating DOUBLE PRECISION NOT NULL DEFAULT 4.8,
  completed_orders INTEGER NOT NULL DEFAULT 0,
  upi_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.price_limits (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('print', 'basic_service', 'custom_service')),
  unit TEXT NOT NULL,
  min_price_paise INTEGER NOT NULL,
  max_price_paise INTEGER NOT NULL,
  applies_to TEXT NOT NULL CHECK (applies_to IN ('all', 'print_shop')),
  description TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.provider_prices (
  id BIGSERIAL PRIMARY KEY,
  provider_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  service_key TEXT NOT NULL REFERENCES public.price_limits(key) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  price_paise INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id, service_key)
);

CREATE TABLE IF NOT EXISTS public.custom_services (
  id BIGSERIAL PRIMARY KEY,
  provider_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'per job',
  price_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ad_banners (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT 'Explore',
  badge_text TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'indigo',
  target_url TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.files (
  id TEXT PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('pdf', 'voice')),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  page_count INTEGER,
  duration_sec DOUBLE PRECISION,
  storage_provider TEXT NOT NULL DEFAULT 'supabase_storage',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id BIGSERIAL PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  customer_id BIGINT NOT NULL REFERENCES public.users(id),
  provider_id BIGINT NOT NULL REFERENCES public.users(id),
  pdf_file_id TEXT NOT NULL REFERENCES public.files(id),
  pdf_name TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  copies INTEGER NOT NULL DEFAULT 1,
  total_pages INTEGER NOT NULL,
  print_type TEXT NOT NULL CHECK (print_type IN ('bw_single', 'bw_double', 'color_single', 'color_double')),
  paper_size TEXT NOT NULL DEFAULT 'A4',
  orientation TEXT NOT NULL DEFAULT 'portrait',
  page_range TEXT NOT NULL DEFAULT 'All',
  binding_type TEXT NOT NULL DEFAULT 'none',
  lamination BOOLEAN NOT NULL DEFAULT FALSE,
  custom_service_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  custom_services_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  voice_file_id TEXT REFERENCES public.files(id),
  voice_duration_sec DOUBLE PRECISION,
  print_subtotal_paise INTEGER NOT NULL,
  services_subtotal_paise INTEGER NOT NULL DEFAULT 0,
  total_amount_paise INTEGER NOT NULL,
  commission_per_page_paise INTEGER NOT NULL DEFAULT 25,
  commission_paise INTEGER NOT NULL,
  provider_payout_paise INTEGER NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded')),
  status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT' CHECK (status IN ('AWAITING_PAYMENT', 'SENT', 'ON_PROCESS', 'READY', 'PICKED_UP', 'CANCELLED')),
  alarm_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  pickup_otp TEXT,
  otp_generated_at TIMESTAMPTZ,
  otp_verified_at TIMESTAMPTZ,
  otp_failed_attempts INTEGER NOT NULL DEFAULT 0,
  distance_km DOUBLE PRECISION,
  estimated_minutes INTEGER NOT NULL DEFAULT 15,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payments (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES public.orders(id),
  customer_id BIGINT NOT NULL REFERENCES public.users(id),
  provider_id BIGINT NOT NULL REFERENCES public.users(id),
  gateway TEXT NOT NULL DEFAULT 'razorpay_upi_sandbox',
  razorpay_order_id TEXT NOT NULL,
  razorpay_payment_id TEXT,
  razorpay_signature TEXT,
  upi_vpa TEXT NOT NULL DEFAULT '',
  amount_paise INTEGER NOT NULL,
  commission_paise INTEGER NOT NULL,
  net_provider_paise INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL CHECK (status IN ('created', 'captured', 'failed', 'refunded')),
  failure_reason TEXT NOT NULL DEFAULT '',
  refund_id TEXT,
  refunded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payouts (
  id BIGSERIAL PRIMARY KEY,
  provider_id BIGINT NOT NULL REFERENCES public.users(id),
  period_label TEXT NOT NULL,
  orders_count INTEGER NOT NULL,
  total_pages INTEGER NOT NULL,
  gross_amount_paise INTEGER NOT NULL,
  commission_deducted_paise INTEGER NOT NULL,
  net_payout_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'settled')),
  utr_reference TEXT NOT NULL DEFAULT '',
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.otp_logs (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES public.orders(id),
  order_code TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('GENERATED', 'VERIFIED', 'FAILED_ATTEMPT', 'LOCKED')),
  actor_id BIGINT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  entered_otp TEXT NOT NULL DEFAULT '',
  otp_masked TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES public.orders(id),
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.activity_logs (
  id BIGSERIAL PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'system',
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_banners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;

INSERT INTO public.platform_settings (key, value) VALUES
  ('commission_per_page_paise', '25'),
  ('platform_name', 'PrintPulse')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.price_limits (key, label, category, unit, min_price_paise, max_price_paise, applies_to, description) VALUES
  ('bw_single', 'B&W Single-Side', 'print', 'per page', 100, 500, 'all', 'Standard black & white single-sided print'),
  ('bw_double', 'B&W Double-Side', 'print', 'per page', 150, 700, 'all', 'Standard black & white duplex print'),
  ('color_single', 'Color Single-Side', 'print', 'per page', 400, 2000, 'all', 'Full-color inkjet or laser single-sided print'),
  ('color_double', 'Color Double-Side', 'print', 'per page', 600, 3000, 'all', 'Full-color duplex print'),
  ('spiral_binding', 'Spiral Binding', 'basic_service', 'per copy', 2000, 12000, 'print_shop', 'Coil spiral binding with clear front & back sheet'),
  ('soft_binding', 'Soft Binding', 'basic_service', 'per copy', 4000, 20000, 'print_shop', 'Perfect glued soft cover binding'),
  ('lamination', 'Lamination', 'basic_service', 'per copy', 1500, 8000, 'print_shop', 'Gloss or matte thermal pouch lamination'),
  ('custom_service', 'Custom Services Cap', 'custom_service', 'per job', 500, 250000, 'print_shop', 'Global min/max cap for admin-approved custom shop services')
ON CONFLICT (key) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('printpulse-pdfs', 'printpulse-pdfs', false, 31457280, ARRAY['application/pdf']),
  ('printpulse-voice', 'printpulse-voice', false, 15728640, ARRAY['audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'video/webm'])
ON CONFLICT (id) DO NOTHING;
