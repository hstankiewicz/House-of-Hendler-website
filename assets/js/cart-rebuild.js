/* House of Hendler clean cart rebuild. No shipping logic here. */
(() => {
  const CART_KEY = "hoh-cart-rebuild";

  function productIdForButton(button) {
    const card = button.closest(".product-card");
    const grid = card && card.closest("[data-product-grid]");
    if (!card || !grid || !window.SITE_CONFIG?.products) return null;
    const cards = [...grid.querySelectorAll(".product-card")];
    const product = SITE_CONFIG.products[cards.indexOf(card)];
    return product?.id || null;
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-product-grid] .product-card a.btn");
    if (!button) return;
    if (button.getAttribute("aria-disabled") === "true" || !button.hasAttribute("href")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const href = new URL(button.getAttribute("href"), location.href);
    const productId = href.searchParams.get("add") || productIdForButton(button);
    if (!productId) return;

    event.preventDefault();
    event.stopPropagation();

    window.location.href = "cart.html?add=" + encodeURIComponent(productId);
  }, true);

  document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("order") !== "success") return;

    localStorage.removeItem(CART_KEY);
    const sessionId = params.get("session_id");
    if (sessionId) {
      window.location.replace(`order-confirmation.html?session_id=${encodeURIComponent(sessionId)}`);
    }
  });
})();
