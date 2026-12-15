# Express One BiH: authenticated tracking inbox

POST /api/integrations/expressone/webhook accepts JSON objects and arrays up to 256 KiB.
Receipt storage and the normalized delivery_scans index commit together. The receiver
does not use the courier API key, dispatch shipments or change the financial ledger.
The protected /dostave dashboard separates shipment outcomes from the historic order ledger.
Rate = returned / (delivered + returned); a mixed or incomplete shipment is not a full return.
Ref br. 2 is column K in the courier workbook. Map it explicitly during Express One import.
It is an opaque delivery_exports lookup key, not a name, phone or unscoped Shopify ID.
Never use Ref1 (product) to match customers.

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
The index keeps carrier numbers and local scan timestamps, without payload text, independently
of the 30-day raw inbox. Run node --experimental-strip-types scripts/test-delivery-events.mjs
and npm run test:order-export-flow when changing the mapping. Never ship offline.private.pem.
