# Restock notifications
Adds a separate, variant-specific signup button below Sold Out. It is hidden unless the separate notification status endpoint confirms readiness. No checkout or inventory-write behavior changed.

Activation checklist:
1. Select email-delivery provider. Uses the configured Resend sender; test delivery confirmed by the shop owner. If choosing another provider, adapt the worker.
2. Set RESEND_API_KEY, RESTOCK_FROM_EMAIL, CRON_SECRET as sensitive production variables. Do not commit credentials. Set up an authenticated scheduled GET /api/restock-notifications with Authorization: Bearer <CRON_SECRET>. Production cron checks daily at 14:00 UTC; no hosting-plan upgrade required.
3. Use synthetic staging fixtures and a controlled recipient to test signup/deduplication, delivery, timed retry, variant switching, failure, rate limits, and the scheduled trigger. Review retention and privacy copy before activation.
4. Classic Tortoise and Bamboo Chair follow the same central Order Desk stock and reservation checks as other retail products. The old fallback-mode restrictions remain in place if central mode is disabled.
5. Enable RESTOCK_NOTIFICATIONS_ENABLED=true after verifying sender, persistence, and the production readiness endpoint. A subscription is stored for up to 90 days and one email is delivered per successful signup. Review failed or uncertain attempts promptly; after 23 hours they require manual reconciliation to prevent duplicate delivery.
