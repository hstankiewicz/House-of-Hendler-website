/* Isolated House List promotion logic. No inventory, order, shipping, or balance writes. */
const crypto = require("crypto");
const GROUP = "196410869247116743";
const READY_GROUP = "207526904392058585";
const FIELD = "house_list_welcome_code";
const normalize = email => String(email || "").trim().toLowerCase();
const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const idOf = value => typeof value === "string" ? value : value?.id;
const generic = () => Object.assign(new Error("This welcome code is not available for this email. Check the code or continue without it."), { code: "WELCOME_INVALID" });
function enabled(env = process.env) {
  return env.HOUSE_LIST_WELCOME_ENABLED === "true" && Boolean(env.HOUSE_LIST_COUPON_ID);
}
async function request(origin, path, key, options = {}) {
  const res = await fetch(origin + path, { ...options, headers: { Authorization: "Bearer " + key, ...options.headers }, signal: AbortSignal.timeout(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error("Welcome integration request failed"), { status: res.status });
  return data;
}
const stripeApi = (secret, path, options) => request("https://api.stripe.com/v1", path, secret, options);
const mlApi = (secret, path, options) => request("https://connect.mailerlite.com/api", path, secret, { ...options, headers: { Accept:"application/json", "Content-Type":"application/json", ...options?.headers } });
const query = (path, params) => path + "?" + new URLSearchParams(params);
function post(params, key) {
  return { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded", ...(key ? {"Idempotency-Key":key} : {})}, body:new URLSearchParams(params) };
}
async function listAll(api, secret, path, params = {}) {
  const result = [];
  let cursor;
  for (let page=0; page<50; page++) {
    const data = await api(secret, query(path,{...params,limit:"100",...(cursor?{starting_after:cursor}:{})}));
    if (!Array.isArray(data.data)) throw new Error("Invalid Stripe list");
    result.push(...data.data);
    if (!data.has_more) return result;
    cursor = data.data.at(-1)?.id;
    if (!cursor) throw new Error("Invalid Stripe cursor");
  }
  throw new Error("Welcome eligibility check could not finish");
}
function eligiblePromotion(p, couponId) {
  return p && p.active === true && p.max_redemptions === 1 && p.times_redeemed === 0 &&
    p.restrictions?.first_time_transaction === true && idOf(p.promotion?.coupon || p.coupon) === couponId &&
    /^cus_/.test(idOf(p.customer) || "") && (!p.expires_at || p.expires_at > Date.now()/1000);
}
async function customersForEmail(secret, email, api = stripeApi) {
  // Direct list is strongly consistent. Also search exact (case-insensitive Stripe search) to catch case variants.
  const unique = new Map();
  for (const customer of await listAll(api, secret, "/customers", {email})) unique.set(customer.id, customer);
  let page;
  for (let count=0; count<50; count++) {
    const escaped = email.replace(/\\/g,"\\\\").replace(/'/g,"\\'");
    const r = await api(secret,query("/customers/search",{query:"email:'"+escaped+"'",limit:"100",...(page?{page}:{})}));
    if (!Array.isArray(r.data)) throw new Error("Invalid Stripe search");
    for (const customer of r.data) if (normalize(customer.email) === email) unique.set(customer.id,customer);
    if (!r.has_more) return [...unique.values()].filter(c=>!c.deleted && normalize(c.email)===email);
    page=r.next_page;
    if(!page) throw new Error("Invalid Stripe search cursor");
  }
  throw new Error("Welcome eligibility check could not finish");
}
async function hasPriorPurchase(secret, customers, api = stripeApi) {
  for (const customer of customers) {
    const [charges,invoices] = await Promise.all([
      listAll(api,secret,"/charges",{customer:customer.id}),
      listAll(api,secret,"/invoices",{customer:customer.id,status:"paid"})
    ]);
    // Even a refunded prior purchase counts as a previous transaction.
    if(charges.some(c=>c.paid && c.status==="succeeded") || invoices.some(i=>Number(i.amount_paid)>0)) return true;
  }
  return false;
}
async function resolveWelcome(secret, rawCode, rawEmail, env=process.env, api=stripeApi) {
  const code=String(rawCode||"").trim().toUpperCase(), email=normalize(rawEmail);
  if (!enabled(env) || !/^HOH-[A-F0-9]{24}$/.test(code) || !validEmail(email)) throw generic();
  const promos=await listAll(api,secret,"/promotion_codes",{code});
  const eligible=promos.filter(p=>eligiblePromotion(p,env.HOUSE_LIST_COUPON_ID)&&p.metadata?.house_list==="v1");
  if(eligible.length!==1) throw generic();
  const promo=eligible[0], customer=await api(secret,"/customers/"+encodeURIComponent(idOf(promo.customer)));
  if(customer.deleted || normalize(customer.email)!==email || customer.metadata?.house_list!=="v1") throw generic();
  const customers=await customersForEmail(secret,email,api);
  if(!customers.some(c=>c.id===customer.id)) customers.push(customer);
  if(await hasPriorPurchase(secret,customers,api)) throw generic();
  return {promotionId:promo.id,customerId:customer.id};
}
function signatureValid(raw, provided, secret) {
  if(!secret || typeof provided !== "string" || !/^[0-9a-f]{64}$/i.test(provided)) return false;
  const expected=crypto.createHmac("sha256",secret).update(raw).digest();
  return crypto.timingSafeEqual(expected,Buffer.from(provided,"hex"));
}
function codeFor(email, secret) {
  return "HOH-"+crypto.createHmac("sha256",secret).update("house-list-v1:"+email).digest("hex").slice(0,24).toUpperCase();
}
async function assignWelcome(subscriberId, env=process.env, stripe=stripeApi, mailer=mlApi) {
  const start=Date.parse(env.HOUSE_LIST_START_AT||"");
  if (!enabled(env) || !env.MAILERLITE_API_KEY || !env.HOUSE_LIST_CODE_SECRET || !env.STRIPE_SECRET_KEY || !Number.isFinite(start)) throw new Error("Welcome integration disabled or not configured");
  if(!/^\d+$/.test(String(subscriberId))) return "ignored";
  const ml=env.MAILERLITE_API_KEY, secret=env.STRIPE_SECRET_KEY;
  const path="/subscribers/"+encodeURIComponent(subscriberId);
  const subscriber=(await mailer(ml,path)).data;
  if(!subscriber || String(subscriber.id)!==String(subscriberId) || subscriber.status!=="active") return "ignored";
  if(!Number.isFinite(Date.parse(subscriber.created_at)) || Date.parse(subscriber.created_at)<start) return "ignored";
  const groups=Array.isArray(subscriber.groups)?subscriber.groups.map(g=>String(g.id)):[];
  if(!groups.includes(GROUP) || groups.includes(READY_GROUP)) return "ignored";
  const email=normalize(subscriber.email);
  if(!validEmail(email)) return "ignored";
  const code=codeFor(email,env.HOUSE_LIST_CODE_SECRET), digest=code.slice(4);
  // Existing customer and promo records are immutable dedupe evidence, even across webhook retries.
  const customers=await customersForEmail(secret,email,stripe);
  if(await hasPriorPurchase(secret,customers,stripe)) return "previous-customer";
  const codes=await listAll(stripe,secret,"/promotion_codes",{code});
  if(codes.length>1) throw new Error("Welcome code collision");
  let promo=codes[0];
  if(promo && (!eligiblePromotion(promo,env.HOUSE_LIST_COUPON_ID) || promo.metadata?.house_list!=="v1")) return "previous-code";
  if(!promo) {
    let customer=customers.find(c=>c.metadata?.house_list==="v1"&&c.metadata?.house_list_code_ref===digest);
    if(!customer) customer=await stripe(secret,"/customers",post({email,"metadata[house_list]":"v1","metadata[house_list_code_ref]":digest},"house-list-customer-"+digest));
    promo=await stripe(secret,"/promotion_codes",post({
      code,customer:customer.id,"promotion[type]":"coupon","promotion[coupon]":env.HOUSE_LIST_COUPON_ID,
      max_redemptions:"1","restrictions[first_time_transaction]":"true","metadata[house_list]":"v1"
    },"house-list-promotion-"+digest));
  }
  if(!eligiblePromotion(promo,env.HOUSE_LIST_COUPON_ID)||promo.metadata?.house_list!=="v1") throw new Error("Promotion verification failed");
  const bound=await stripe(secret,"/customers/"+encodeURIComponent(idOf(promo.customer)));
  if(normalize(bound.email)!==email||bound.metadata?.house_list!=="v1") throw new Error("Promotion customer mismatch");
  // Re-check confirmation and membership immediately before writing; never reactivate or replace groups.
  const latest=(await mailer(ml,path)).data;
  if(latest?.status!=="active"||normalize(latest.email)!==email||!latest.groups?.some(g=>String(g.id)===GROUP)) return "ignored";
  if(latest.groups.some(g=>String(g.id)===READY_GROUP)) return "already-assigned";
  if(latest.fields?.[FIELD] && latest.fields[FIELD]!==code) throw new Error("Existing welcome code differs");
  if(latest.fields?.[FIELD]!==code) {
    const updated=(await mailer(ml,path,{method:"PUT",body:JSON.stringify({fields:{[FIELD]:code}})})).data;
    if(updated?.status!=="active"||updated?.fields?.[FIELD]!==code) throw new Error("Welcome field not verified");
  }
  await mailer(ml,path+"/groups/"+READY_GROUP,{method:"POST"});
  return "assigned";
}
module.exports={resolveWelcome,assignWelcome,signatureValid,enabled,codeFor};
