# Wholesale launch review — not enabled

The existing review page remains an interactive demo only. This branch adds a server-side checkout contract and isolated tests, not a live account or checkout endpoint. Do not merge, promote, or expose the flow publicly until owner approval and all release gates pass.

## Tested in isolation
- Approved, email-verified retailers only; 18-unit opening and 12-unit reorder minimum based on verified paid history.
- Server-set $14 standard / $16 plate pricing and 21 canonical catalog IDs. Bamboo Chair is website-only in the existing maps; all other catalog IDs have Etsy and Faire mappings. No changes to existing mappings.
- No client-set prices, discounts, shipping quotes, tax exemptions, or order history.
- Paid Stripe session and full line-item validation; checkout plan, customer, payment mode, currency, totals, tax, and destination are checked.
- Shared stock reservation, expiration, out-of-stock protection, one-time deduction and duplicate-event rejection; Etsy and Faire inbound commitments reduce the same ledger.
- Marketplace writer regression test preserves the policy of skipping all paused Etsy plate listings, while still projecting and writing the other mapped stock. Do not reactivate Etsy plates.
- Separate Stripe sandbox test: 18 units, $264 merchandise, $12 illustrative shipping, $0 for a verified synthetic exempt buyer; $276 simulated payment confirmed by Stripe. Verified provider data passed the local checkout contract and isolated stock ledger: each of three ordered SKUs reduced from 30 to 24, with a retry classified duplicate. No production inventory or real card used. The Stripe tax exemption is a test example, not a legal determination for a real buyer.

## Blocking launch gates
1. Real account system: secure email verification/sign-in, persistent retailer records, authenticated owner approvals, private certificate storage and records, secure sessions, rate limiting, owner/buyer emails (no actual recipients during QA). Prices returned to approved sessions only; never ship prices in public storefront page source. Verified order history sets minimum; decide how to recognize prior eligible direct wholesale orders.
2. Production checkout and receipts: create endpoint from trusted account/catalog/quote, reserve on shared ledger, persist plan, set provider idempotency keys, attach Stripe session; verified webhook must fetch authoritative session and full line items, distinguish wholesale from retail, process only confirmed payments into shared ledger and fulfill once. Handle failed/expired/async payments and refund/return policy; no stock restock just because a refund occurs. Restrict payment methods until their async lifecycle is tested. Do not trigger on a browser redirect.
3. Tax: confirm live account registrations and tax calculations; review valid certificates, destination and exemption eligibility, securely record decisions; collect applicable tax for non-exempt retailers. Ensure Stripe customer exemption is correctly synchronized and cannot be reused for a different tax treatment or destination. A sandbox tax result is not live validation.
4. Shipping: measure actual larger packed cartons and weights, obtain verified EasyPost quote for cart and address; do not use sample $12 or existing retail parcel dimensions. Enforce quote expiry and fix destination before payment (the hosted test allows address changes, so use a checkout flow that binds the quote before charging). Test remote destinations and label generation without buying a production label.
5. Three-channel inventory: existing production writer preserves Etsy plate pause and projects paid shared stock, but ignores active holds in marketplace writes. Add coordinated hold-aware availability, reconcile Etsy/Faire commitments immediately before reserve, verify provider writes, retry failures, and stop checkout when reconciliation fails. Test concurrent retail, wholesale, Etsy and Faire orders, expired holds, duplicate and out-of-order events, sold-out products, SKU variants, and rollback using isolated adapters. No cross-market atomicity promise; design fail-closed reconciliation and alert owner on conflict. Do not publish or alter live stock balances for QA. Ensure paid wholesale orders also feed the Business Tracker and shipping workflow without duplicate imports.
6. Non-production deployment: configure isolated datastore, sandbox Stripe keys and signature secret, test-only webhook and provider adapters without copying production credentials or enabling real fulfillment. Confirm release settings and production environment separately; smoke-test read-only production data, obtain owner go/no-go approval before merge/promotion. Once approved, enable only after provider configuration, security review and controlled rollback/monitoring plan.

## January 1, 2027 — isolated workflow implementation

Added a private preview-only HTTP workflow, secure one-time email tokens and opaque
role-separated session cookies, encrypted sample certificate and mail outbox,
approval and destination-specific test tax decisions, authenticated catalog,
address/cart-bound quote, server-side price/minimum checks, coordinated stock
reservation, pre-capture address/tax/stock validation, stock reconciliation,
verified provider callback handling, one-record-per-payment test tracker and
fulfillment queue, and shipment confirmation. All test records use a fictional
namespace with a 24-hour expiry, not the live shared inventory or ledger. The
review HTTP route is disabled outside the specified Vercel preview branch, even
if accidentally deployed with production code. Access requires a separate
preview-only key. The UI uses synthetic email addresses, virtual test card
outcomes, and fake parcel measurements; it does not accept real cards or send
emails. (The prior actual Stripe sandbox hosted checkout was a separate test.)

New test suite: wholesale-review-flow, wholesale-review-http,
wholesale-webhook, wholesale-sandbox-adapters. Combined with the checkout-plan
and Etsy-pause regression tests: 23 passing tests. The mock adapter exercises
shipping rate/address mismatch, tax-exempt and taxable fixtures, declined,
expired and duplicate callbacks, competing sales, stock held across active
channels, tracker record, and order/shipping notices. The actual Stripe/EasyPost
sandbox adapter has been staged and exercised with controlled HTTP responses;
it requires *separate* provider test credentials plus measured pack profiles
before it can be exercised against those external providers. It is not loaded
by the preview test UI. The original design preview is unchanged.

### Still not release-ready
- Production sign-in mail and verified owner identity, provider webhook
  binding, persistent real account store and encryption keys, and certificate
  review policy must be configured with the owner's authorization. The QA
  inbox is not the production mail service.
- Actual shipping profiles (packed dimensions/weight for opening/reorder/
  larger cartons), EasyPost test key and Stripe restricted sandbox test key
  are not available to this preview branch. Connect test credentials without
  copying a production key; test real provider quotes and manual authorization/
  capture/cancellation. Check live tax registrations in read-only mode.
- The production shared ledger and Etsy/Faire writebacks remain untouched.
  Production checkout integration must coordinate all writers, reconcile
  inbound orders, publish temporary availability reservations on active
  listings only, verify readback and fail closed on conflicts; no guarantee
  of atomic cross-platform transactions. The isolated reference workflow tests
  the policy, not the actual provider round trip. Do not change listing status.
- Connect the real existing Business Tracker and EasyPost fulfillment only
  after validating idempotent live-source mapping, verified owner approval,
  and the release/rollback checklist. Do not send real emails, buy labels,
  use real payments, or modify existing inventory during preview QA.

Deployed walkthrough: the private preview uses the existing order-confirmation route only when the explicit review query is present, avoiding a paid hosting upgrade. On review storage, one test payment ($272.95; $264 merchandise plus $8.95 fictional shipping) created one tracker and one fulfillment row. A separate declined/expired attempt released held stock without an extra sale. No live service writes.

## January 1 — follow-up staged engineering and regression tests

Owner approved release only after the complete workflow is working, with no
existing stock changes during testing. Owner does not yet know wholesale
packed carton dimensions and weights. Do not estimate or reuse a retail
weight formula as a real wholesale rate.

New staged work (not enabled and not published):
- Encrypted durable retailer account store, one-time email sign-in, owner-only
  approval/decline, CSRF/origin checks, separate secure role sessions, and
  Resend mail adapter with durable idempotent retry. A private account page and
  guarded HTTP entry point reuse the existing serverless function. Production
  is disabled. The tests inject a memory store and fake delivery; no real
  account, email or certificate was created. Live account/order/certificate
  integration still needs a review and finish; do not enable the account route
  in isolation. The one-record encrypted store has a bounded size and must be
  migrated safely before reaching its limit.
- Pure hold-aware marketplace planning and readback checks. It keeps paused
  Etsy plates out, preserves the Faire last-unit restriction, detects external
  count drift, disallows physical restock in this transition, and allows a
  verified hold release only when supported by prior and current stock
  projections. The production marketplace writer is unchanged and this helper
  cannot make a provider write. Real coordination of reserve / atomic ledger /
  provider readback / authorization / release across existing retail and
  wholesale writers remains a release gate.
- Exact-cart measured packing profile validation. Unknown or stale measurements
  stop the quote; an identical piece count with a different SKU mix is not a
  valid measurement. No EasyPost API call or label purchase.
- Read-only tracker export contract uses one Stripe payment/ SKU identity per
  sales line, distributes shipping and tax exactly once, and blocks duplicate,
  partial and test records. The real spreadsheet's Sales Log header includes
  Reconciliation Key and Duplicate Check, but the existing AB2 and AC2 show
  #REF! in the live read. Shipping Queue has a Stripe Payment ID field. No
  cells were written. Existing reconciliation automation must remain the sole
  writer; resolve formula errors and verify source identities before automatic
  import. Never use the test export against the real tracker.
- Focused regression: 36/36 wholesale and Etsy-plate-pause tests pass.
  Broader repo test run before new changes exposed five legacy suite issues
  (retired Etsy live probe, retired inventory shadow ledger, Order Desk era
  assumptions, and old storefront fixture). With full storefront JS and new
  tests, those five categories still need revision/verification. Do not treat
  the targeted test pass as a complete production regression pass.

Release still blocked:
1. Measured shipping profiles for representative carts (and a manual
   measured-quote workflow for unmatched carts), actual EasyPost TEST
   credentials and quote/sandbox tests. Do not buy a live label.
2. Real Stripe sandbox manual authorization/capture and signed callback
   connected to the new account route; live tax and webhook/checkout wiring.
3. Finish real certificate and catalog permissions, owner sign-in and Resend
   sender setup, deliverability verification and production security review.
4. Hold-aware marketplace writer integration with the live shared stock ledger;
   real read-only snapshot/reconciliation plus isolated provider write/readback
   and concurrency proof with no production stock mutation.
5. Tracker formula errors, one-writer accounting import, shipping dashboard
   identity mapping, and broad regression suite.
6. A staged production build, release smoke tests, and verified rollback plan.
   Do not merge/promote while any gate is open.

## January 1 — owner-supplied packaging measurements

Supersedes the earlier note about unknown dimensions for ordinary needle
minder wholesale orders. The private review adapter now has an explicit
owner-measured estimate mode, separate from existing fixtures and exact-cart
sealed measurements. It is not wired into the public checkout.

- All recorded product weights include backing card and plastic sleeve:
  Palm Bunny and curio 0.7 oz, lantern and pagoda frame 0.6 oz, lamp 0.8 oz,
  Exit Zero and thread organizer 1.1 oz, each Collected Wall design 1.7 oz.
  Bamboo Chair is sold out per owner; its weight is not known, and this
  change does not modify its inventory or availability.
- Small pink and small branded mailers are 7 x 5 inches (0.1 and 0.2 oz
  empty respectively), hold six; not used for normal wholesale minimums.
  Large branded mailer: 10 x 8 x 2 inches packed, 0.6 oz empty, capacity 24
  packaged needle minders. Allow 0.3 oz tissue once per large mailer, even
  when owner cuts it down; do not add this for small mailers.
- 25–42 needle minders: estimate in two mailers in a USPS medium top-loading
  flat-rate box. Owner measured the sealed 42-piece shipment at 69.3 oz,
  11.25 x 8.75 x 6.75 inches, and confirmed it closes normally. The 10 oz
  packaging allowance for this configuration is a rounded estimate based
  on that shipment (not an independently weighed empty box). Quote carrier
  package MediumFlatRateBox, not custom dimensions, and allow only USPS
  Priority. Do not use a Ground Advantage label with carrier flat-rate
  packaging. Confirm correct box, fit and sealed weight before fulfillment.
- Thread organizers only verified individually in large pink or branded
  bubble mailers. Mixed or multiple organizers, unweighed SKUs and orders
  above 42 pieces require a manual packed quote. Never silently guess.
- Estimates round weight up to whole ounces; verify actual package dimensions
  and sealed weight before purchase. Requote before charging if the actual
  package needs a different rate. No carrier quote amount is hardcoded.

Five additional tests cover measured weight mapping, tissue allowance,
capacity boundaries, organizer/manual exceptions and the mocked carrier
contract (including a rejected cheaper Ground rate for the flat-rate box).
No real carrier request, label purchase, stock or spreadsheet mutation.
Provider sandbox credentials and actual quote/capture/submission testing
are still required; production release remains blocked by the previously
listed gates.
