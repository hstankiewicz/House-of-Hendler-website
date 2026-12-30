'use strict';
// Pure inventory planning; no network, credentials or writes. Do not use as a
// transactional stock store. Persist events and apply changes atomically in Redis.
const plateIds = ["collected-wall-green-cabbage", "collected-wall-pink-cabbage", "collected-wall-rose-medallion", "collected-wall-bok-choy", "collected-wall-oyster-plate", "collected-wall-tobacco-leaf"];
const catalog = Object.freeze({
  'collected-wall-green-cabbage': 'Green Cabbage',
  'collected-wall-pink-cabbage': 'Pink Cabbage',
  'collected-wall-rose-medallion': 'Rose Medallion Canton',
  'collected-wall-bok-choy': 'Bok Choy Butterfly',
  'collected-wall-oyster-plate': 'Oyster Plate',
  'collected-wall-tobacco-leaf': 'Tobacco Leaf',

  green: 'Palm Bunny / Palm Green',
  pink: 'Palm Bunny / Petal Pink',
  blue: 'Palm Bunny / Royal Blue',
  'parlor-pagoda-frame-green': 'Pagoda Frame / Green',
  'parlor-pagoda-frame-navy': 'Pagoda Frame / Navy',
  'parlor-pagoda-frame-pink': 'Pagoda Frame / Pink',
  'parlor-lantern-green': 'Chinoiserie Lantern / Green',
  'parlor-lantern-navy': 'Chinoiserie Lantern / Navy',
  'parlor-lantern-pink': 'Chinoiserie Lantern / Pink',
  'parlor-curio-cabinet': 'Curio Cabinet',
  'parlor-accent-lamp': 'Ginger Jar Lamp',
  'exit-zero': 'Exit Zero',
  'parlor-bamboo-chair': 'Bamboo Chair',
  'tortoise-blonde': 'Thread Organizer / Blonde',
  'tortoise-classic': 'Thread Organizer / Classic',
});
const own = (o, k) => Object.hasOwn(o, k);
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
function expand(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Missing inventory lines');
  const counts = {};
  for (const {productId, quantity} of items) {
    if (!integer(quantity) || quantity === 0) throw new Error('Invalid quantity');
    const ids = productId === 'trio' ? ['green', 'pink', 'blue'] : [productId];
    for (const id of ids) {
      if (!own(catalog, id)) throw new Error('Unknown product ID: ' + id);
      counts[id] = (counts[id] || 0) + quantity;
      if (!integer(counts[id])) throw new Error('Quantity overflow');
    }
  }
  return counts;
}
function validateStock(stock) {
  const included = plateIds.filter(id => own(stock,id));
  if (included.length && included.length !== plateIds.length) throw Error("Partial Collected Wall stock");
  const ids = Object.keys(catalog).filter(id => !plateIds.includes(id) || included.length);
  for (const id of ids) {
    if (!own(stock, id) || !integer(stock[id])) throw new Error('Missing/invalid stock for ' + id);
  }
  return Object.fromEntries(ids.map(id => [id, stock[id]]));
}
function quantities(stock, safetyBuffer = 0) {
  const snapshot = validateStock(stock);
  if (!integer(safetyBuffer)) throw new Error('Invalid safety buffer');
  const result = Object.fromEntries(Object.entries(snapshot).map(([id, count]) => [id, Math.max(0, count - safetyBuffer)]));
  result.trio = Math.min(result.green, result.pink, result.blue);
  return result;
}
// Policy: positive inventory adjustments explicitly add stock, negative adjustments
// explicitly remove it. Callers must de-duplicate event IDs at the data store level.
function applyAdjustment(stock, items, direction) {
  if (direction !== -1 && direction !== 1) throw new Error('Invalid adjustment direction');
  const result = validateStock(stock);
  const counts = expand(items);
  for (const [id, qty] of Object.entries(counts)) {
    const next = result[id] + direction * qty;
    if (!integer(next)) throw new Error('Insufficient or invalid stock for ' + id);
    result[id] = next;
  }
  return result;
}
// Mapping is explicitly confirmed, never inferred from titles or listing photos.
// Each target can identify a product variant (including a trio) and optional cap.
// This is only a proposed update list; callers must fetch current listing metadata
// and preserve price, SKU, variation and processing settings in the real API call.
function planChannel(stock, mappings, safetyBuffer = 0) {
  const available = quantities(stock, safetyBuffer);
  if (!Array.isArray(mappings)) throw new Error('Missing mapping array');
  const seen = new Set();
  return mappings.map(({productId, externalId, cap}) => {
    if (!own(available, productId)) throw new Error('Unmapped product ID');
    if (typeof externalId !== 'string' || !externalId.trim() || seen.has(externalId)) throw new Error('Invalid/duplicate external variant ID');
    seen.add(externalId);
    if (cap !== undefined && !integer(cap)) throw new Error('Invalid listing cap');
    return {productId, externalId, quantity: Math.min(available[productId], cap ?? Number.MAX_SAFE_INTEGER)};
  });
}
module.exports = {catalog, expand, validateStock, quantities, applyAdjustment, planChannel};
