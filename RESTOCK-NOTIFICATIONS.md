# Restock notifications — draft, not enabled
Adds a separate, variant-specific signup button below Sold Out. It is hidden unless the production inventory API explicitly reports restockReady. No checkout or inventory-write behavior changed.

Activation checklist:
1. Select email-delivery provider. This draft uses Resend with a verified sender domain; no account or payment created. If choosing another provider, adapt the worker.
2. Set RESEND_API_KEY, RESTOCK_FROM_EMAIL, RESTOCK_JOB_SECRET as sensitive production variables. Do not commit credentials. Setup an authenticated scheduled GET /api/restock-notifications with Authorization: Bearer <RESTOCK_JOB_SECRET>. Confirm schedule and hosting plan limits before adding a cron configuration.
3. Use synthetic staging fixtures and a controlled recipient to test signup/deduplication, delivery, timed retry, variant switching, failure, rate limits, and the scheduled trigger. Review retention and privacy copy before activation.
4. The classic tortoise and bamboo chair currently have static storefront/cart/checkout or allocation restrictions. Reconcile stock and lift these restrictions in a separate verified change when stock physically arrives; update purchasable() at the same time. Do not send restock emails for these products until checkout is available.
5. Enable RESTOCK_NOTIFICATIONS_ENABLED=true only after end-to-end verification. A subscription is stored for up to 90 days and one email is delivered per successful signup. Review failed or uncertain attempts promptly; after 23 hours they require manual reconciliation to prevent duplicate delivery.
