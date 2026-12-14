# Express One BiH: receive-only webhook

POST /api/integrations/expressone/webhook accepts JSON objects and arrays up to 256 KiB.
This is an isolated onboarding inbox, not a customer notification or order processing job.
It does not use the courier API key, dispatch shipments, update orders, call Shopify or send mail.

Provision storage/expressone-inbox-v1 in the persistent application directory (mode 0700)
outside the web root and release. Only copy receiver.json (mode 0600) there. Its fields are
tokenSha256 (hex SHA-256 of the 43-character base64url bearer credential without the Bearer
prefix) and publicKey (RSA public SPKI PEM). The random 32-byte credential and private
PKCS#8 key stay off the server, separate from each other. Back up the private key securely;
it cannot be derived from receiver.json. Never commit any of the three files.

Run node --experimental-strip-types scripts/test-expressone-inbox.mjs before release.
Verify the public HTTPS endpoint rejects unauthenticated and wrong credentials (401), and
the authorized synthetic POST succeeds (200) without a redirect. Check the ciphertext is
durable, deduplicated on byte-identical retries and decrypts offline before inviting one
non-personal test event from the courier. Do not enable production events until reviewed.

Receipts in inbox.sqlite are compact JWE (RSA-OAEP-256 + A256GCM). Identical request bytes
share a digest, not an event identity. A later processing step must also deduplicate by
carrier event, not rely on request hashes. The database prunes receipts older than 30 days
on successful writes. Check capacity and remove expired data at pilot shutdown if idle.
Oversized or invalid requests return 413, 400, 415 or 422. Persistence failures return 503.

To pause intake, move receiver.json outside the inbox. To rotate the bearer token, replace
its digest atomically and coordinate cutover. Keep the decryption key for past receipts.
Do not replace the public route with the experimental account handler: validate the actual
carrier envelope, timestamps, order reference and multi-parcel semantics in isolation first.
