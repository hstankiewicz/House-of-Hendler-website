# House of Hendler Order Desk bridge — staging only

No production deployment, webhook registration, marketplace writes, or billing changes are made by this branch. The existing website checkout and reservation ledger are unchanged.

* Verify current stock/reconciliation watermark before activation. Set ORDERDESK_CUTOFF_UNIX to the exact approved cutover timestamp, and explicitly reconcile orders between the physical count and cutover. Earlier orders, including Sparrow, must not be deducted again.
* Set ORDERDESK_STRIPE_READ_KEY using a Stripe restricted key with checkout session and invoice read access, and ORDERDESK_STRIPE_SIGNING_SECRET using the dedicated Stripe webhook signing secret. Keep both in Vercel sensitive environment variables. Never commit or paste secrets into chat.
* Add ORDERDESK_STORE_ID (136099) and ORDERDESK_API_KEY via secure Vercel sensitive environment variables. First test a read-only Order Desk API request against the correct store. Keep ORDERDESK_LIVE_WRITE unset.
* Verify deployment in a restricted preview/sandbox; use synthetic fixture events only. Do not use a live event destination until handler behavior, signature verification, full pagination, API response and duplicate behavior have been verified. Keep the existing Make webhook unchanged. Stripe retries require a valid signature on every delivery.
* The handler accepts checkout.session.completed and checkout.session.async_payment_succeeded for paid website orders, plus invoice.paid for **explicitly tagged** new unreserved wholesale invoices. Existing or untagged invoices require human reconciliation, as payment alone does not show whether stock was previously reserved.
* Orders with unknown SKUs, unexpected amounts, or missing shipping information fail closed. They require reconciliation, not a guessed deduction.
* A stable source ID is generated per Stripe checkout session or invoice, and prior API duplicate behavior must be independently verified using a sandbox before live writes. A dry-run returns only variant codes and quantity, not customer information. The same order must not also be entered manually or by any other integration.
* Website reservation ledger currently operates separately. A safe stock availability bridge and handling of active unpaid website reservations are still required; do NOT enable broad marketplace inventory publication merely because this webhook is implemented.
* Test locally: node --test tests/orderdesk-order-map.test.js
