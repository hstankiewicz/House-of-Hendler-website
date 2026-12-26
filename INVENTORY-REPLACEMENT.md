# Inventory replacement — staged, not enabled

House of Hendler will retain Etsy native shipping labels and EasyPost for website/Stripe and Faire orders. Order Desk remains the live source of website inventory until a controlled cutover. No label purchase, wallet funding or subscription is part of this work.

## Phase 1: shadow ledger

`lib/inventory-shadow-ledger.js` supports an isolated baseline, canonical paid-order identity, shared bundle components, duplicate and conflict detection, cancellation review and snapshot comparison. The Redis adapter uses only `hoh:inventory:shadow:v1:<runId>` and commits a new ledger revision atomically. It has no public endpoint, importer, cron or automatic writes. Unit tests exercise a mocked compare-and-set store; the real Redis transport has not been tested. The current single-value approach is a bounded pilot, not the long-term data model; compact/archive processed orders with durable idempotency keys before larger-scale use.

## Required before switching live inventory

1. Establish an exact physical-stock baseline including reservations, wholesale orders, preorder commitments and all transactions already applied. Confirm every product/variant mapping across website, Etsy and Faire. Separately account for preorder pools not in the existing catalog.
2. Complete and verify the Etsy Seller App authorization. Use permitted read/write inventory access only; do not rely on Etsy shipping addresses or tracking-write permissions. Etsy labels and buyer notifications remain in Etsy.
3. Obtain and verify Faire direct API access; confirm product/variant mappings and paid/accepted/canceled order semantics. Verify all relevant orders and imports with canonical IDs, including separate Stripe invoices and checkout transactions; do not use Gmail message IDs as order identity. Prevent multiple Stripe objects representing the same purchase from being counted independently.
4. Run shadow imports without touching channel quantities; compare against Order Desk daily and resolve any unknown SKU, oversell, mismatched payment, duplicate, reservation or shipment status. Verify delayed events and baseline boundary cases. Explicitly reconcile cancellations, returns, refunds and physical restocks.
5. Integrate website stock reads, atomic checkout reservations and payment transitions with the new ledger in preview. Verify all storefront stock limits, bundles, cancellation behavior, checkout session expiration and retry handling.
6. Use native order events where authorized (with verified signatures and replay protection); otherwise use narrow incremental queries plus twice-daily reconciliation. Test failure/retry behavior without frequent AI-driven account checks. Ensure updates are serialized, read back and do not overwrite Etsy/Faire listing prices or settings.
7. Test EasyPost rate quotes and tracking with correct parcel dimensions/weights; verify the existing website actual-postage checkout and Faire addresses. Preserve actual charges, branded customer emails, tracking and postage reconciliation. Never buy a label in a test. Import historical Pirate Ship and Etsy shipment evidence and flag already-labeled orders before allowing a shipment action.
8. After a verified reconciliation, perform a controlled cutover with a single inventory writer, test real orders with owner approval and a rollback plan. Only cancel Order Desk after verifying the replacement actually works. Never enable two competing inventory writers.
