import { db, initSchema, getSetting, setSetting } from './db.js';

/**
 * Clean production bootstrap.
 * Ensures schema, default commission rate, and global price limit rules exist
 * without inserting any demo users, shops, orders, banners, or sample files.
 */
export function ensureProductionDefaults() {
  initSchema();

  if (getSetting('commission_per_page_paise') === null) {
    setSetting('commission_per_page_paise', '25');
  }
  if (getSetting('platform_name') === null) {
    setSetting('platform_name', 'PrintPulse');
  }

  const limitCount = db.prepare('SELECT COUNT(*) AS cnt FROM price_limits').get().cnt;
  if (limitCount === 0) {
    const limits = [
      ['bw_single', 'B&W Single-Side', 'print', 'per page', 100, 500, 'all', 'Standard black & white single-sided print'],
      ['bw_double', 'B&W Double-Side', 'print', 'per page', 150, 700, 'all', 'Standard black & white duplex print'],
      ['color_single', 'Color Single-Side', 'print', 'per page', 400, 2000, 'all', 'Full-color inkjet or laser single-sided print'],
      ['color_double', 'Color Double-Side', 'print', 'per page', 600, 3000, 'all', 'Full-color duplex print'],
      ['spiral_binding', 'Spiral Binding', 'basic_service', 'per copy', 2000, 12000, 'print_shop', 'Coil spiral binding with clear front & back sheet'],
      ['soft_binding', 'Soft Binding', 'basic_service', 'per copy', 4000, 20000, 'print_shop', 'Perfect glued soft cover binding'],
      ['lamination', 'Lamination', 'basic_service', 'per copy', 1500, 8000, 'print_shop', 'Gloss or matte thermal pouch lamination'],
      ['custom_service', 'Custom Services Cap', 'custom_service', 'per job', 500, 250000, 'print_shop', 'Global min/max cap for admin-approved custom shop services'],
    ];
    const insertLimit = db.prepare(`
      INSERT INTO price_limits (key, label, category, unit, min_price_paise, max_price_paise, applies_to, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of limits) insertLimit.run(...row);
  }
}
