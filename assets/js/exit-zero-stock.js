(async () => {
  const button = document.querySelector('[data-exit-zero-buy]');
  const base = ['houseofhendler.com', 'www.houseofhendler.com'].includes(location.hostname)
    ? 'https://house-of-hendler-website.vercel.app'
    : '';
  try {
    const response = await fetch(`${base}/api/parlor-inventory`);
    if (response.ok && (await response.json()).exitZeroAvailable === false) {
      button.removeAttribute('href');
      button.setAttribute('aria-disabled', 'true');
      button.textContent = 'Sold Out';
    }
  } catch (_) {
    // Checkout enforces availability when the inventory endpoint is unreachable.
  }
})();
