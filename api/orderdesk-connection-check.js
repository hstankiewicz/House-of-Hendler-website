'use strict';
// Read-only connectivity probe, enabled on this single preview branch.
// Never return credentials, customer information, or raw provider responses.
module.exports = async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'GET' || process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== 'orderdesk-stripe-staging-20261218')
    return res.status(404).json({ok:false});
  if (!process.env.ORDERDESK_API_KEY || !process.env.ORDERDESK_STORE_ID)
    return res.status(503).json({ok:false, reason:'credentials_unavailable'});
  try {
    const r = await fetch('https://app.orderdesk.me/api/v2/inventory-items', {
      method:'GET',
      headers:{'ORDERDESK-STORE-ID':process.env.ORDERDESK_STORE_ID,'ORDERDESK-API-KEY':process.env.ORDERDESK_API_KEY},
      signal:AbortSignal.timeout(10000)
    });
    if (!r.ok) return res.status(502).json({ok:false,providerStatus:r.status});
    const data = await r.json();
    const items = Array.isArray(data?.inventory_items) ? data.inventory_items : null;
    return res.status(200).json({ok:true,readOnly:true,itemsReturned:items?.length ?? null,inventoryListRecognized:!!items,liveWritesEnabled:process.env.ORDERDESK_LIVE_WRITE==='true'});
  } catch { return res.status(502).json({ok:false,reason:'provider_unavailable'}); }
};
