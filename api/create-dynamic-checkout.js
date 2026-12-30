const crypto = require("crypto");

const PRODUCTS = {
  "collected-wall-green-cabbage": { name: "Green Cabbage Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },
  "collected-wall-pink-cabbage": { name: "Pink Cabbage Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },
  "collected-wall-rose-medallion": { name: "Rose Medallion Canton Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },
  "collected-wall-bok-choy": { name: "Bok Choy Butterfly Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },
  "collected-wall-oyster-plate": { name: "Oyster Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },
  "collected-wall-tobacco-leaf": { name: "Tobacco Leaf Plate Needle Minder", unitAmount: 3200, needleMindersPerUnit: 1, limitedInventory: true },

  "exit-zero": { name: "Exit Zero Needle Minder", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-lantern-green": { name: "The Parlor — Chinoiserie Lantern — Green", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-lantern-navy": { name: "The Parlor — Chinoiserie Lantern — Navy", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-lantern-pink": { name: "The Parlor — Chinoiserie Lantern — Pink", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-pagoda-frame-green": { name: "The Parlor — Pagoda Frame — Green", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-pagoda-frame-navy": { name: "The Parlor — Pagoda Frame — Navy", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-pagoda-frame-pink": { name: "The Parlor — Pagoda Frame — Pink", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-bamboo-chair": { name: "The Parlor — Bamboo Chair", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-curio-cabinet": { name: "The Parlor — Curio Cabinet", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  "parlor-accent-lamp": { name: "The Parlor — Accent Lamp", unitAmount: 2800, needleMindersPerUnit: 1, limitedInventory: true },
  pink: { name: "Palm Bunny Pink", unitAmount: 2800, needleMindersPerUnit: 1 },
  green: { name: "Palm Bunny Green", unitAmount: 2800, needleMindersPerUnit: 1 },
  blue: { name: "Palm Bunny Blue", unitAmount: 2800, needleMindersPerUnit: 1 },
  trio: { name: "The Palm Bunny Trio", unitAmount: 8000, needleMindersPerUnit: 3 },
  "tortoise-blonde": { name: "Tortoise Scallop Thread Organizer — Blonde Tortoise", unitAmount: 2800, needleMindersPerUnit: 1 },
  "tortoise-classic": { name: "Tortoise Scallop Thread Organizer — Classic Tortoise", unitAmount: 2800, needleMindersPerUnit: 1 },
};

const ALLOWED_CORS_ORIGINS = new Set([
  "https://houseofhendler.com",
  "https://www.houseofhendler.com",
]);

function applyCors(req, res) {
  const origin = String(req.headers.origin || "");
  if (!origin) return true;
  if (!ALLOWED_CORS_ORIGINS.has(origin) && !(process.env.VERCEL_ENV === "preview" && origin === `https://${process.env.VERCEL_URL}`)) return false;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
  return true;
}

function json(res, status, body) {
  res.status(status).setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function originFromRequest(req) {
  if (process.env.VERCEL_ENV === "production") return "https://houseofhendler.com";
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() || "https";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return host ? `${proto}://${host}` : "https://houseofhendler.com";
}

function normalizeItems(rawItems) {
  const merged = new Map();
  (Array.isArray(rawItems) ? rawItems : []).forEach((item) => {
    const productId = String(item?.productId || "");
    const quantity = Number(item?.quantity);
    const product = PRODUCTS[productId];
    if (!Object.hasOwn(PRODUCTS, productId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return;
    merged.set(productId, (merged.get(productId) || 0) + quantity);
  });
  return [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity, product: PRODUCTS[productId] }));
}

function shippingWeight(items) {
  const count = items.reduce((sum, item) => sum + item.quantity * item.product.needleMindersPerUnit, 0);
  if (count === 1) return { count, weightOz: 0.8 };
  if (count === 2) return { count, weightOz: 1.6 };
  if (count === 3) return { count, weightOz: 2.2 };
  return { count, weightOz: Math.round((2.2 + (count - 3) * 0.8) * 10) / 10 };
}

function newOrderReference() {
  const time = Date.now().toString(36).slice(-5).toUpperCase();
  const random = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `HOH-${time}${random}`;
}

module.exports = async function handler(req, res) {
  const corsAllowed = applyCors(req, res);
  if (req.method === "OPTIONS") {
    if (!corsAllowed) return res.status(403).end();
    return res.status(204).end();
  }
  if (!corsAllowed) return json(res, 403, { error: "Origin not allowed" });
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  try {
    const secret = String(process.env.STRIPE_SECRET_KEY || "").trim();
    if (!secret || !secret.startsWith("sk_")) {
      console.error("Stripe secret unavailable or invalid prefix", { present: Boolean(secret), prefix: secret.slice(0, 3) });
      return json(res, 500, { error: "Stripe checkout is not configured." });
    }

    const items = normalizeItems(req.body?.items);
    if (!items.length) return json(res, 400, { error: "Your cart is empty." });
    // Optional welcome-discount branch only. Validate before reserving inventory.
    let welcome = null;
    if (req.body?.welcomeCode) {
      try {
        welcome = await require("../lib/house-list-welcome").resolveWelcome(secret, req.body.welcomeCode, req.body.welcomeEmail);
      } catch (error) {
        return json(res, error.code === "WELCOME_INVALID" ? 400 : 503, { error: error.code === "WELCOME_INVALID" ? error.message : "Welcome-code verification is temporarily unavailable. Return to your cart to try again or continue without the code." });
      }
    }
    const inventoryStore = require("../lib/parlor-inventory");
    if(inventoryStore.replacementMode && !secret.startsWith(inventoryStore.replacementMode==="test"?"sk_test_":"sk_live_"))return json(res,503,{error:"Inventory test mode is not configured."});
    // Keep Classic Tortoise closed in legacy mode; central mode reserves against Order Desk.
    if (!inventoryStore.central() && items.some(item => item.productId === "tortoise-classic")) return json(res, 409, { error: "Classic Tortoise is sold out. Please remove it from your cart." });
    const limitedItems = inventoryStore.central() ? inventoryStore.components(items) : items.filter(item => item.product.limitedInventory);
    const { count, weightOz } = shippingWeight(items);
    const orderReference = newOrderReference();
    const params = new URLSearchParams();
    params.set("mode", "payment");
    params.set("ui_mode", "elements");
    params.set("return_url", `${originFromRequest(req)}/order-confirmation.html?session_id={CHECKOUT_SESSION_ID}`);
    params.set("permissions[update_shipping_details]", "server_only");
    params.set("shipping_address_collection[allowed_countries][0]", "US");
    params.set("automatic_tax[enabled]", "true");
    if (welcome) {
      params.set("customer", welcome.customerId);
      params.set("customer_update[shipping]", "auto");
      params.set("customer_update[address]", "auto");
      params.set("discounts[0][promotion_code]", welcome.promotionId);
    } else {
      params.set("customer_creation", "always");
    }
    params.set("metadata[sales_channel]", "retail_website_rebuild");
    params.set("metadata[needle_minder_count]", String(count));
    params.set("metadata[shipping_weight_oz]", String(weightOz));
    params.set("metadata[order_reference]", orderReference);

    if (limitedItems.length) {
      params.set("expires_at", String(Math.floor(Date.now() / 1000) + 1860));
      if(!inventoryStore.central())params.set("metadata[parlor_items]", JSON.stringify(limitedItems.map(({productId, quantity}) => ({productId, quantity}))));

    }
    items.forEach((item, index) => {
      params.set(`line_items[${index}][quantity]`, String(item.quantity));
      params.set(`line_items[${index}][price_data][currency]`, "usd");
      params.set(`line_items[${index}][price_data][unit_amount]`, String(item.product.unitAmount));
      params.set(`line_items[${index}][price_data][product_data][name]`, item.product.name);
    });

    // Reserve all selected website variants atomically before contacting Stripe.

    const reservationId = limitedItems.length ? crypto.randomUUID() : null;
    if (reservationId) {
      try { if(inventoryStore.replacementMode==='live')await require('../lib/replacement-marketplaces').ingestFaire(inventoryStore.command,process.env); await inventoryStore.reconcile(secret); await inventoryStore.reserve(reservationId, limitedItems); }
      catch (error) { return json(res, error.code === "OUT_OF_STOCK" ? 409 : 503, { error: error.code === "OUT_OF_STOCK" ? "A selected item has insufficient stock. Please update your cart." : "Stock reservations are temporarily unavailable. Please try again later." }); }
      params.set("metadata[parlor_reservation_id]", reservationId);
      if(inventoryStore.replacementMode) {
        params.set("metadata[hoh_hold_version]", "replacement-v2");
        if(inventoryStore.replacementMode==="test")params.set("metadata[hoh_test_record]", "inventory-replacement");
      } else if(inventoryStore.central())params.set("metadata[hoh_hold_version]", "central-v1");
    }
    const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/x-www-form-urlencoded",
        ...(reservationId ? { "Idempotency-Key": `parlor-${reservationId}` } : {}),
      },
      body: params,
    });

    const session = await stripeResponse.json();
    if (!stripeResponse.ok || !session.client_secret || !session.id) {
      // A definitive Stripe rejection cannot be paid, so restore the reservation.
      if (reservationId && [400,401,403,404,422].includes(stripeResponse.status)) {
        await inventoryStore.release(reservationId);
      }
      console.error("Stripe dynamic checkout error", session?.error?.message || session);
      return json(res, 500, { error: session?.error?.message || "Unable to start checkout." });
    }

    if (reservationId) await inventoryStore.attach(reservationId, session.id);
    // Display-only totals from the Stripe Session; never change the charge or inventory hold.
    const welcomeSavings = welcome && session.currency === "usd" &&
      Number.isSafeInteger(session.amount_subtotal) && Number.isSafeInteger(session.total_details?.amount_discount) &&
      session.total_details.amount_discount > 0 && session.total_details.amount_discount <= session.amount_subtotal
      ? { subtotalCents: session.amount_subtotal, discountCents: session.total_details.amount_discount }
      : null;
    return json(res, 200, { clientSecret: session.client_secret, sessionId: session.id, orderReference, ...(welcomeSavings ? { welcomeSavings } : {}) });
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: "Unable to start checkout." });
  }
};
