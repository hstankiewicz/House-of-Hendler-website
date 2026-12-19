/* Read-only cart limits based on the existing available inventory response. */
(function (root) {
  const parts = id => id === "trio" ? ["pink", "green", "blue"] : [id];
  function count(stock, id) {
    const v = id === "exit-zero" ? stock?.exitZeroQuantity : stock?.products?.[id]?.available;
    return Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  const quantity = value => Math.min(99, Math.max(0, Math.floor(Number(value) || 0)));
  function maximum(stock, cart, id) {
    const counts = parts(id).map(part => {
      const available = count(stock, part);
      if (available === null) return null;
      const other = Object.entries(cart).reduce((sum, [key, qty]) =>
        key !== id && parts(key).includes(part) ? sum + quantity(qty) : sum, 0);
      return Math.max(0, available - other);
    });
    return counts.includes(null) ? null : Math.min(99, ...counts);
  }
  function reconcile(stock, cart, known) {
    const entries = Object.entries(cart).filter(([id, qty]) => known(id) && quantity(qty) > 0);
    if (entries.some(([id]) => maximum(stock, {}, id) === null)) return null;
    const next = {}, changes = [];
    for (const [id, raw] of entries) {
      const qty = quantity(raw);
      const allowed = Math.min(qty, maximum(stock, next, id));
      if (allowed) next[id] = allowed;
      if (allowed !== Number(raw)) changes.push({id, quantity: allowed});
    }
    return {cart: next, changes};
  }
  const api = { maximum, reconcile, quantity };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HOHCartStock = api;
})(typeof window === "undefined" ? globalThis : window);
