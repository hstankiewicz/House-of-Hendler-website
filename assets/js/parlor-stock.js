/* Keep every retail purchase button in sync with the existing inventory API. */
document.addEventListener('DOMContentLoaded', () => {
  const products = window.SITE_CONFIG?.products || [];
  const cards = [...document.querySelectorAll('[data-parlor-card]')];
  const fixed = [...document.querySelectorAll('.product-card a.btn[href^="cart.html?add="], [data-exit-zero-buy], [data-live-stock-id]')]
    .filter(button => !button.closest('[data-parlor-card]'))
    .map(button => ({
      button,
      id: button.hasAttribute('data-exit-zero-buy') ? 'exit-zero' :
        button.dataset.liveStockId || new URL(button.getAttribute('href'), location.href).searchParams.get('add')
    }))
    .filter(({id}) => id === 'exit-zero' || products.some(product => product.id === id));
  if (!cards.length && !fixed.length) return;

  let stock = null;
  let failed = false;
  let inFlight = false;
  function count(id) {
    const value = stock?.products?.[id]?.available;
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  function availability(id) {
    // Honor the existing explicitly disabled products and checkout restrictions.
    if (products.find(product => product.id === id)?.availability === 'sold_out') return false;
    if (id === 'exit-zero') return typeof stock?.exitZeroAvailable === 'boolean' ? stock.exitZeroAvailable : null;
    const counts = (id === 'trio' ? ['green', 'pink', 'blue'] : [id]).map(count);
    if (counts.includes(0)) return false;
    return counts.every(value => value !== null) ? true : null;
  }
  function updateButton(button, id) {
    const available = availability(id);
    button.textContent = available === false ? 'Sold Out' :
      available === true ? 'Add to Cart' : failed ? 'Temporarily Unavailable' : 'Checking Availability…';
    if (available === true) {
      button.href = 'cart.html?add=' + encodeURIComponent(id);
      button.removeAttribute('aria-disabled');
      button.removeAttribute('target');
    } else {
      button.removeAttribute('href');
      button.setAttribute('aria-disabled', 'true');
    }
    window.HOHRestock?.update(button,id,available===false,products.find(product => product.id===id)?.name || 'Exit Zero Needle Minder');
    return available;
  }
  function updateCard(card) {
    const selector = card.querySelector('[data-parlor-color]');
    const id = selector ? selector.value : card.dataset.productId;
    card.dataset.productId = id;
    const product = products.find(product => product.id === id);
    if (!product) return;
    const image = card.querySelector('img');
    if (image.getAttribute('src') !== product.image) {
      image.src = product.image;
      image.alt = product.name;
    }
    const available = updateButton(card.querySelector('[data-parlor-buy]'), id);
    card.querySelector('[data-parlor-availability]').textContent = available === false ? 'Sold out.' : '';
  }
  function render() {
    cards.forEach(updateCard);
    fixed.forEach(({button, id}) => updateButton(button, id));
  }
  cards.forEach(card => card.querySelector('select')?.addEventListener('change', () => updateCard(card)));
  render();
  const base = ['houseofhendler.com','www.houseofhendler.com'].includes(location.hostname)
    ? 'https://house-of-hendler-website.vercel.app' : '';
  async function refresh() {
    if (inFlight || document.hidden) return;
    inFlight = true;
    try {
      const response = await fetch(base + '/api/parlor-inventory', {cache:'no-store', signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error('Inventory unavailable');
      const data = await response.json();
      if (!data || typeof data.products !== 'object' || !data.products) throw new Error('Invalid inventory response');
      stock = data;
      failed = false;
    } catch (_) {
      // Never mistake a failed request for a confirmed sellout.
      stock = null;
      failed = true;
    } finally {
      inFlight = false;
      render();
    }
  }
  refresh();
  setInterval(refresh, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
});
