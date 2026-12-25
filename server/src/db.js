import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, '..', 'data');
export const DB_PATH = path.join(DATA_DIR, 'printpulse.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL CHECK(role IN ('customer', 'print_shop', 'printer_owner', 'admin')),
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      address TEXT DEFAULT '',
      college_name TEXT DEFAULT '',
      lat REAL,
      lng REAL,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      suspension_reason TEXT DEFAULT '',
      is_online INTEGER NOT NULL DEFAULT 1,
      rating REAL NOT NULL DEFAULT 4.8,
      completed_orders INTEGER NOT NULL DEFAULT 0,
      upi_id TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS price_limits (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('print', 'basic_service', 'custom_service')),
      unit TEXT NOT NULL,
      min_price_paise INTEGER NOT NULL,
      max_price_paise INTEGER NOT NULL,
      applies_to TEXT NOT NULL CHECK(applies_to IN ('all', 'print_shop')),
      description TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS provider_prices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      service_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      price_paise INTEGER NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(provider_id, service_key),
      FOREIGN KEY(provider_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS custom_services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'per job',
      price_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      admin_note TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(provider_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ad_banners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      cta_label TEXT NOT NULL DEFAULT 'Explore',
      badge_text TEXT DEFAULT '',
      theme TEXT NOT NULL DEFAULT 'indigo',
      target_url TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      impressions INTEGER NOT NULL DEFAULT 0,
      clicks INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      owner_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('pdf', 'voice')),
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      page_count INTEGER,
      duration_sec REAL,
      storage_provider TEXT NOT NULL DEFAULT 'local_cloud_adapter',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      provider_id INTEGER NOT NULL,
      pdf_file_id TEXT NOT NULL,
      pdf_name TEXT NOT NULL,
      page_count INTEGER NOT NULL,
      copies INTEGER NOT NULL DEFAULT 1,
      total_pages INTEGER NOT NULL,
      print_type TEXT NOT NULL CHECK(print_type IN ('bw_single', 'bw_double', 'color_single', 'color_double')),
      paper_size TEXT NOT NULL DEFAULT 'A4',
      orientation TEXT NOT NULL DEFAULT 'portrait',
      page_range TEXT NOT NULL DEFAULT 'All',
      binding_type TEXT DEFAULT 'none',
      lamination INTEGER NOT NULL DEFAULT 0,
      custom_service_ids_json TEXT NOT NULL DEFAULT '[]',
      custom_services_snapshot_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT DEFAULT '',
      voice_file_id TEXT,
      voice_duration_sec REAL,
      print_subtotal_paise INTEGER NOT NULL,
      services_subtotal_paise INTEGER NOT NULL DEFAULT 0,
      total_amount_paise INTEGER NOT NULL,
      commission_per_page_paise INTEGER NOT NULL DEFAULT 25,
      commission_paise INTEGER NOT NULL,
      provider_payout_paise INTEGER NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending', 'paid', 'failed', 'refunded')),
      status TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT' CHECK(status IN ('AWAITING_PAYMENT', 'SENT', 'ON_PROCESS', 'READY', 'PICKED_UP', 'CANCELLED')),
      alarm_acknowledged INTEGER NOT NULL DEFAULT 0,
      pickup_otp TEXT,
      otp_generated_at TEXT,
      otp_verified_at TEXT,
      otp_failed_attempts INTEGER NOT NULL DEFAULT 0,
      distance_km REAL,
      estimated_minutes INTEGER NOT NULL DEFAULT 15,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(customer_id) REFERENCES users(id),
      FOREIGN KEY(provider_id) REFERENCES users(id),
      FOREIGN KEY(pdf_file_id) REFERENCES files(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      provider_id INTEGER NOT NULL,
      gateway TEXT NOT NULL DEFAULT 'razorpay_upi_sandbox',
      razorpay_order_id TEXT NOT NULL,
      razorpay_payment_id TEXT,
      razorpay_signature TEXT,
      upi_vpa TEXT DEFAULT '',
      amount_paise INTEGER NOT NULL,
      commission_paise INTEGER NOT NULL,
      net_provider_paise INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL CHECK(status IN ('created', 'captured', 'failed', 'refunded')),
      failure_reason TEXT DEFAULT '',
      refund_id TEXT,
      refunded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id INTEGER NOT NULL,
      period_label TEXT NOT NULL,
      orders_count INTEGER NOT NULL,
      total_pages INTEGER NOT NULL,
      gross_amount_paise INTEGER NOT NULL,
      commission_deducted_paise INTEGER NOT NULL,
      net_payout_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'settled')),
      utr_reference TEXT DEFAULT '',
      settled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(provider_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS otp_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      order_code TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('GENERATED', 'VERIFIED', 'FAILED_ATTEMPT', 'LOCKED')),
      actor_id INTEGER NOT NULL,
      actor_role TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      entered_otp TEXT DEFAULT '',
      otp_masked TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL DEFAULT 'system',
      severity TEXT NOT NULL DEFAULT 'info',
      title TEXT NOT NULL,
      detail TEXT DEFAULT '',
      actor_role TEXT DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
    CREATE INDEX IF NOT EXISTS idx_orders_provider ON orders(provider_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
    CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
    CREATE INDEX IF NOT EXISTS idx_otp_logs_order ON otp_logs(order_id);
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(id DESC);
  `);
}

export function insertActivity({ category = 'system', severity = 'info', title, detail = '', actor_role = 'system' }) {
  const info = db.prepare(`
    INSERT INTO activity_logs (category, severity, title, detail, actor_role)
    VALUES (?, ?, ?, ?, ?)
  `).run(category, severity, title, detail, actor_role);
  return db.prepare('SELECT * FROM activity_logs WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(`
    INSERT INTO platform_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(key, String(value));
}

export function getCommissionPaisePerPage() {
  const val = Number(getSetting('commission_per_page_paise', '25'));
  return Number.isFinite(val) && val >= 0 ? Math.round(val) : 25;
}
