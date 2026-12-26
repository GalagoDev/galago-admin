# Galago Dostava: authenticated read-only view

This route does not create fulfillments, change tracking data or send messages.
The customer sees the normal Shopify order summary even when the carrier is unavailable.

1. Use only the Galago Dostava app on wktcnu-i5.myshopify.com. Scopes: read_orders and
   write_app_proxy. Do not install the old version that requests fulfillment writes.
   Set the Shopify app proxy /apps/galago-dostava to:
   https://magenta-tarsier-949777.hostingersite.com/api/integrations/galago-dostava
2. In the hosting environment set GALAGO_DELIVERY_CLIENT_ID and
   GALAGO_DELIVERY_CLIENT_SECRET for this app. No shared Ananas credentials. Do not
   place secrets in Liquid, Git, screenshots, tickets or console output.
3. Run node --experimental-strip-types scripts/test-galago-shipment-status.mjs.
   Deploy the reviewed route. Customer requests use POST /apps/galago-dostava/status
   and must not be cached. The proxy root alone results in a trailing-slash redirect.
   Unconfigured: 503. Invalid or signed-out request through proxy: 401. Only
   a valid signed-out proxy request includes signedOut: true.
   On the admin host, authenticated GET /api/integrations/galago-dostava/status
   checks the filter, up to 100 recent exports and up to two distinct owners.
   It returns counters only. Do not treat zero matches as live verification.
4. With a signed-in shop test account confirm a recent uniquely matched Ref2 order.
   Check the exact customer_id search field reported by Shopify. If it cannot be
   verified, no statuses will be returned. Missing, repeated and conflicting
   matches are deliberately skipped. The display uses carrier-local times.
5. Enable use_carrier only after verification in templates/page.posiljke.json
   (theme editor: Moje pošiljke, Galago pošiljke). Check login and a known
   order, then verify another account cannot see the first account's data.
   Rollback: disable the setting, leaving Shopify information visible.

Only the normal read_orders window and the latest 100 orders in that window are
checked. No backfill or assumption about delivery is made for older orders.
