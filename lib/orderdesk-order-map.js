'use strict';

// Exact catalog aliases: never guess a SKU from a partial match.
const aliases = new Map();
function catalog(sku, ...names) {
  for (const name of names) aliases.set(normalize(name), [sku]);
}
function normalize(name) {
  return String(name || '').normalize('NFKC').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
}
catalog('HOH-CW-GRN', 'Green Cabbage Plate Needle Minder', 'Green Cabbage Needle Minder');
catalog('HOH-CW-PNK', 'Pink Cabbage Plate Needle Minder', 'Pink Cabbage Needle Minder');
catalog('HOH-CW-ROSE', 'Rose Medallion Canton Plate Needle Minder', 'Rose Medallion Canton Needle Minder');
catalog('HOH-CW-BOK', 'Bok Choy Butterfly Plate Needle Minder', 'Bok Choy Butterfly Needle Minder');
catalog('HOH-CW-OYSTER', 'Oyster Plate Needle Minder', 'Oyster Plate Needle Minder');
catalog('HOH-CW-TOBACCO', 'Tobacco Leaf Plate Needle Minder', 'Tobacco Leaf Needle Minder');
catalog('HOH-EXIT-ZERO', 'Exit Zero Needle Minder', 'Meet Me at Exit Zero Needle Minder');
catalog('HOH-LAMP', 'The Parlor — Accent Lamp', 'Ginger Jar Lamp Needle Minder', 'Blue & White Lamp Needle Minder');
catalog('HOH-CAB', 'The Parlor — Curio Cabinet', 'Curio Cabinet Needle Minder');
catalog('HOH-CHAIR', 'The Parlor — Bamboo Chair', 'Bamboo Chair Needle Minder');
for (const [color, suffix] of [['Green','GRN'],['Navy','BLU'],['Pink','PNK']]) {
  catalog('HOH-LAN-' + suffix, 'The Parlor — Chinoiserie Lantern — ' + color, 'Chinoiserie Lantern — ' + color + ' Needle Minder');
  catalog('HOH-PAG-' + suffix, 'The Parlor — Pagoda Frame — ' + color, 'Pagoda Frame — ' + color + ' Needle Minder');
}
catalog('HOH-BUN-GRN-01', 'Palm Bunny Green', 'Palm Green Palm Bunny Needle Minder — Wholesale', 'Bunny Needle Minder — Green');
catalog('HOH-BUN-BLU', 'Palm Bunny Blue', 'Royal Blue Palm Bunny Needle Minder — Wholesale', 'Bunny Needle Minder — Blue');
catalog('HOH-BUN-PNK', 'Palm Bunny Pink', 'Petal Pink Palm Bunny Needle Minder — Wholesale', 'Bunny Needle Minder — Pink');
catalog('HH-TO-BT', 'Tortoise Scallop Thread Organizer — Blonde Tortoise');
catalog('HH-TO-CT', 'Tortoise Scallop Thread Organizer — Classic Tortoise');
aliases.set(normalize('The Palm Bunny Trio'), ['HOH-BUN-GRN-01','HOH-BUN-BLU','HOH-BUN-PNK']);
const nonInventory = new Set([
  'Insured USPS Ground Advantage shipping','Insured Shipping (USPS Ground Advantage)',
  'USPS Priority Mail — Medium Flat Rate Box','Insured shipping','Shipping and Insurance'
].map(normalize));

function mapLines(lines, mode) {
  if (!Array.isArray(lines) || !lines.length) throw new Error('Missing line items');
  const items = [];
  let shippingCents = 0;
  for (const line of lines) {
    const name = String(line.description || '');
    const key = normalize(name);
    const quantity = line.quantity;
    const cents = mode === 'invoice' ? line.amount : line.amount_subtotal;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(cents) || cents < 0) throw new Error('Unusable quantity or amount');
    if (mode === 'invoice' && nonInventory.has(key)) { shippingCents += cents; continue; }
    const skus = aliases.get(key);
    if (!skus) throw new Error('Unmapped product; manual review required');
    // For the trio, distribute the actual cents by SKU (one of each per trio).
    // Require exact unit cents to avoid silently altering order value.
    if (cents % quantity !== 0) throw new Error('Nonintegral unit cents; manual review required');
    const perBundle = cents / quantity;
    const base = Math.floor(perBundle / skus.length);
    skus.forEach((code, i) => items.push({
      code, name: skus.length === 1 ? name : 'Palm Bunny Trio component — ' + code,
      quantity, price: (base + (i < perBundle % skus.length ? 1 : 0)) / 100
    }));
  }
  if (!items.length) throw new Error('No stock items');
  return { items, shippingCents };
}
function sourceId(type, id) {
  if (!['checkout','invoice'].includes(type) || typeof id !== 'string' || !id.startsWith(type === 'checkout' ? 'cs_' : 'in_')) throw new Error('Invalid source id');
  return 'HOH-' + type + '-' + require('node:crypto').createHash('sha256').update(id).digest('hex').slice(0,32);
}
function eligibility(type, obj, cutoff) {
  if (!Number.isSafeInteger(cutoff) || cutoff <= 0) throw new Error('Cutoff must be configured');
  if (obj.livemode !== true) return 'not_live';
  // Creation cutoff excludes all pre-count reservations, including Sparrow.
  // Open carts created before cutoff and paid later need manual reconciliation.
  if (!Number.isInteger(obj.created) || obj.created < cutoff) return 'pre_cutoff_review';
  if (type === 'checkout') {
    if (obj.metadata?.sales_channel !== 'retail_website_rebuild') return 'other_sales_channel_review';
    if (obj.status !== 'complete' || obj.payment_status !== 'paid') return 'not_paid';
    return 'eligible';
  }
  if (type === 'invoice') {
    if (obj.status !== 'paid') return 'not_paid';
    // Direct wholesale can be reserved earlier, paid in installments or prepaid.
    // Only explicitly approved stock invoices should be automatically imported.
    if (obj.metadata?.hoh_orderdesk_stock !== 'new_unreserved') return 'invoice_manual_review';
    if (obj.metadata?.test_record || obj.metadata?.approval_required_before_send) return 'test_record_review';
    return 'eligible';
  }
  throw new Error('Unknown type');
}
module.exports = { mapLines, sourceId, eligibility };
