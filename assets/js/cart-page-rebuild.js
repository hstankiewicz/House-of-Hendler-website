/* House of Hendler clean cart page. Inventory is read, never updated here. */
(() => {
  const CART_KEY = "hoh-cart-rebuild";
  const limits = window.HOHCartStock;
  const base = ["houseofhendler.com","www.houseofhendler.com"].includes(location.hostname)
    ? "https://house-of-hendler-website.vercel.app" : "";
  let stock = null, busy = false, notice = "", failed = false;
  let pendingAdd = new URL(location.href).searchParams.get("add");

  function loadCart() {
    try {
      const value = JSON.parse(localStorage.getItem(CART_KEY) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (_) { return {}; }
  }
  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    window.dispatchEvent(new Event("hoh:cart-updated"));
  }
  function product(id) { return window.SITE_CONFIG?.products?.find(p => p.id === id) || null; }
  function money(value) { return `$${value.toFixed(2)}`; }
  function items(cart = loadCart()) {
    return Object.entries(cart).map(([productId, quantity]) => ({productId, quantity: limits.quantity(quantity), product: product(productId)}))
      .filter(item => item.product && item.quantity > 0);
  }
  function render() {
    const list = document.getElementById("cart-items");
    const subtotalEl = document.getElementById("cart-subtotal");
    const button = document.getElementById("checkout-button");
    const error = document.getElementById("cart-error");
    const cart = loadCart(), current = items(cart);
    let subtotal = 0;
    error.textContent = failed ? "We couldn't confirm current stock. Please refresh to try again." : notice || (busy && !stock ? "Checking availability…" : "");
    error.hidden = !error.textContent;
    if (!current.length) {
      list.innerHTML = '<p>Your cart is empty. <a href="shop.html">Return to the shop</a>.</p>';
      subtotalEl.textContent = "";
      button.disabled = true;
      return;
    }
    list.innerHTML = current.map(item => {
      const unit = Number(String(item.product.price).replace(/[^0-9.]/g, ""));
      const line = unit * item.quantity;
      subtotal += line;
      const max = limits.maximum(stock, cart, item.productId);
      const capped = max !== null && item.quantity >= max;
      const disabled = busy || failed || max === null || capped;
      const label = capped ? (max === 0 ? " · Sold out" : " · Maximum available") : "";
      return `<div class="cart-row"><div><div class="cart-name">${item.product.name}</div><div class="cart-price">${item.product.price} each${label}</div><button type="button" class="cart-remove" data-action="remove" data-id="${item.productId}" aria-label="Remove ${item.product.name} from cart">Remove</button></div><div class="cart-qty"><button type="button" data-action="minus" data-id="${item.productId}" aria-label="Decrease quantity">−</button><strong>${item.quantity}</strong><button type="button" data-action="plus" data-id="${item.productId}" aria-label="Increase quantity"${disabled ? " disabled" : ""}>+</button></div><div class="cart-total">${money(line)}</div></div>`;
    }).join("");
    subtotalEl.textContent = `Subtotal ${money(subtotal)}`;
    button.disabled = busy || failed || !stock || current.some(item => {
      const max = limits.maximum(stock, cart, item.productId);
      return max === null || item.quantity > max;
    });
  }

  async function refresh(action = {}) {
    if (busy) return;
    busy = true;
    render();
    try {
      const response = await fetch(base + "/api/parlor-inventory", {cache:"no-store", signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error("Inventory unavailable");
      const data = await response.json();
      if (!data?.products || typeof data.products !== "object") throw new Error("Invalid inventory");
      const id = action.add || pendingAdd;
      const current = loadCart();
      const result = limits.reconcile(data, current, id => !!product(id));
      if (!result || (id && product(id) && limits.maximum(data, result.cart, id) === null)) throw new Error("Incomplete inventory");
      stock = data;
      failed = false;
      const cart = result.cart;
      const messages = result.changes.map(change => product(change.id).name + (change.quantity ? " adjusted to " + change.quantity + " available." : " is sold out and was removed."));
      if (id && product(id)) {
        const max = limits.maximum(data, cart, id);
        const qty = limits.quantity(cart[id]);
        if (qty < max) cart[id] = qty + 1;
        else messages.push(max === 0 ? product(id).name + " is currently unavailable." : "Your cart already contains the maximum available for " + product(id).name + ".");
      }
      if (pendingAdd !== null) {
        pendingAdd = null;
        const url = new URL(location.href);
        url.searchParams.delete("add");
        history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
      if (messages.length) notice = messages.join(" ");
      else if (action.add) notice = "";
      if (JSON.stringify(current) !== JSON.stringify(cart)) saveCart(cart);
      if (action.checkout && !messages.length && items(cart).length) {
        // Store per-tab only; no personal data goes into the URL or cart inventory.
        const welcomeCode = document.getElementById("welcome-code")?.value.trim() || "";
        const welcomeEmail = document.getElementById("welcome-email")?.value.trim() || "";
        if (welcomeCode) {
          if (!document.getElementById("welcome-email")?.checkValidity() || !welcomeEmail) {
            notice = "Enter the email address you subscribed with, or clear the welcome code.";
            return;
          }
          try { sessionStorage.setItem("hoh-welcome-checkout", JSON.stringify({welcomeCode, welcomeEmail})); }
          catch (_) { notice = "Unable to store your welcome code. Please try again."; return; }
        } else {
          try { sessionStorage.removeItem("hoh-welcome-checkout"); } catch (_) {}
        }
        location.href = "checkout-dynamic.html";
      }
    } catch (_) {
      stock = null;
      failed = true;
    } finally {
      busy = false;
      render();
    }
  }

  document.addEventListener("click", event => {
    const control = event.target.closest("button[data-action]");
    if (!control || control.disabled) return;
    const id = control.dataset.id;
    if (!product(id)) return;
    if (control.dataset.action === "plus") {
      if (!busy && !failed) refresh({add:id});
      return;
    }
    const cart = loadCart(), qty = limits.quantity(cart[id]);
    if (control.dataset.action !== "minus" && control.dataset.action !== "remove") return;
    if (control.dataset.action === "remove" || qty <= 1) delete cart[id];
    else cart[id] = qty - 1;
    saveCart(cart);
    notice = "";
    render();
  });
  document.getElementById("checkout-button")?.addEventListener("click", () => {
    if (!busy && !failed && items().length) refresh({checkout:true});
  });
  document.addEventListener("DOMContentLoaded", () => {
    if (new URL(location.href).searchParams.get("stock") === "changed") {
      notice = "Availability changed while checking out. Please review your cart.";
      const url = new URL(location.href);
      url.searchParams.delete("stock");
      history.replaceState({}, "", url.pathname + url.search + url.hash);
    }
    const codeInput = document.getElementById("welcome-code");
    const emailFields = document.getElementById("welcome-email-fields");
    function syncWelcomeFields() {
      if (emailFields) emailFields.hidden = !codeInput?.value.trim();
    }
    codeInput?.addEventListener("input", syncWelcomeFields);
    try {
      const previous = JSON.parse(sessionStorage.getItem("hoh-welcome-checkout") || "{}");
      if (previous.welcomeCode) {
        document.getElementById("welcome-code").value=previous.welcomeCode;
        document.getElementById("welcome-email").value=previous.welcomeEmail||"";
        document.getElementById("house-list-discount").open=true;
      }
    } catch (_) {}
    syncWelcomeFields();
    render();
    refresh();
    setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
    window.addEventListener("storage", event => { if (event.key === CART_KEY) { render(); refresh(); } });
  });
})();
