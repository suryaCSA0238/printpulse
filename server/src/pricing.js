import { db, getCommissionPaisePerPage } from './db.js';

export const BASIC_PRINT_KEYS = ['bw_single', 'bw_double', 'color_single', 'color_double'];
export const SHOP_ONLY_KEYS = ['spiral_binding', 'soft_binding', 'lamination'];

export function getAllPriceLimits() {
  return db.prepare('SELECT * FROM price_limits ORDER BY category, key').all();
}

export function getPriceLimitMap() {
  const rows = getAllPriceLimits();
  return Object.fromEntries(rows.map((r) => [r.key, r]));
}

export function validateProviderPrice(role, serviceKey, pricePaise) {
  const limits = getPriceLimitMap();
  const rule = limits[serviceKey];
  if (!rule) {
    return { ok: false, error: `Unknown service key: ${serviceKey}` };
  }
  if (role === 'printer_owner' && rule.applies_to === 'print_shop') {
    return {
      ok: false,
      error: `Printer Owners are strictly print-only and cannot configure "${rule.label}".`,
    };
  }
  if (!Number.isInteger(pricePaise) || pricePaise < 0) {
    return { ok: false, error: 'Price must be a valid non-negative integer in paise.' };
  }
  if (pricePaise < rule.min_price_paise || pricePaise > rule.max_price_paise) {
    return {
      ok: false,
      error: `${rule.label} must be between ₹${(rule.min_price_paise / 100).toFixed(2)} and ₹${(rule.max_price_paise / 100).toFixed(2)}.`,
    };
  }
  return { ok: true, rule };
}

export function validateCustomServicePrice(pricePaise) {
  const limits = getPriceLimitMap();
  const rule = limits['custom_service'];
  const minP = rule ? rule.min_price_paise : 500;
  const maxP = rule ? rule.max_price_paise : 200000;
  if (!Number.isInteger(pricePaise) || pricePaise < minP || pricePaise > maxP) {
    return {
      ok: false,
      error: `Custom service price must be between ₹${(minP / 100).toFixed(2)} and ₹${(maxP / 100).toFixed(2)}.`,
    };
  }
  return { ok: true };
}

/**
 * Authoritative server-side order pricing calculation in integer paise.
 * Strictly enforces ₹0.25/page (25 paise) commission per printed page * copies.
 */
export function calculateOrderQuote({
  provider,
  pageCount,
  copies,
  printType,
  bindingType = 'none',
  lamination = false,
  customServiceIds = [],
}) {
  if (!provider) throw new Error('Provider not found');
  if (provider.is_suspended) throw new Error('Selected provider is currently suspended');
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 2000) {
    throw new Error('Invalid PDF page count');
  }
  if (!Number.isInteger(copies) || copies < 1 || copies > 200) {
    throw new Error('Copies must be between 1 and 200');
  }
  if (!BASIC_PRINT_KEYS.includes(printType)) {
    throw new Error('Invalid print type');
  }

  const priceRows = db
    .prepare('SELECT service_key, enabled, price_paise FROM provider_prices WHERE provider_id = ?')
    .all(provider.id);
  const priceMap = Object.fromEntries(priceRows.map((r) => [r.service_key, r]));

  const printCfg = priceMap[printType];
  if (!printCfg || !printCfg.enabled) {
    throw new Error(`This provider does not currently offer ${printType.replace('_', ' ')} printing.`);
  }

  const totalPages = pageCount * copies;
  // For double-sided printing, sheets = ceil(pageCount/2), rate is priced per page-equivalent/sheet clearly
  // Keep formula transparent and authoritative: per-page price * totalPages
  const printSubtotalPaise = printCfg.price_paise * totalPages;

  let servicesSubtotalPaise = 0;
  const normalizedBinding = bindingType || 'none';
  const customSnapshots = [];

  if (provider.role === 'printer_owner') {
    if (normalizedBinding !== 'none' || lamination || (customServiceIds && customServiceIds.length > 0)) {
      throw new Error('Printer Owners are strictly print-only (no binding, lamination, or custom services).');
    }
  } else {
    if (normalizedBinding === 'spiral' || normalizedBinding === 'soft') {
      const bKey = normalizedBinding === 'spiral' ? 'spiral_binding' : 'soft_binding';
      const bCfg = priceMap[bKey];
      if (!bCfg || !bCfg.enabled) {
        throw new Error(`Selected provider does not offer ${normalizedBinding} binding.`);
      }
      servicesSubtotalPaise += bCfg.price_paise * copies;
    } else if (normalizedBinding !== 'none') {
      throw new Error('Invalid binding option');
    }

    if (lamination) {
      const lCfg = priceMap['lamination'];
      if (!lCfg || !lCfg.enabled) {
        throw new Error('Selected provider does not offer lamination.');
      }
      servicesSubtotalPaise += lCfg.price_paise * copies;
    }

    if (Array.isArray(customServiceIds) && customServiceIds.length > 0) {
      for (const csId of customServiceIds) {
        const svc = db
          .prepare('SELECT * FROM custom_services WHERE id = ? AND provider_id = ?')
          .get(Number(csId), provider.id);
        if (!svc || svc.status !== 'approved' || !svc.enabled) {
          throw new Error(`Custom service #${csId} is unavailable or pending admin approval.`);
        }
        servicesSubtotalPaise += svc.price_paise * copies;
        customSnapshots.push({
          id: svc.id,
          name: svc.name,
          unit: svc.unit,
          price_paise: svc.price_paise,
        });
      }
    }
  }

  const totalAmountPaise = printSubtotalPaise + servicesSubtotalPaise;
  const commissionPerPagePaise = getCommissionPaisePerPage(); // default 25 paise = ₹0.25/page
  const commissionPaise = Math.min(totalAmountPaise, totalPages * commissionPerPagePaise);
  const providerPayoutPaise = Math.max(0, totalAmountPaise - commissionPaise);

  return {
    totalPages,
    unitPrintPricePaise: printCfg.price_paise,
    printSubtotalPaise,
    servicesSubtotalPaise,
    totalAmountPaise,
    commissionPerPagePaise,
    commissionPaise,
    providerPayoutPaise,
    customSnapshots,
    bindingType: normalizedBinding,
    lamination: Boolean(lamination),
  };
}
