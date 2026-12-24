# Express One test integration

The authenticated /orders/express-one page previews the active 08:00 cycle.
The preview never transmits order rows. Directory, sender and credential
verification are read-only. Excel is available with or without API access.

Only the three hard-coded fictional fixtures can reach the pilot createshipment call.
There is no pickup endpoint, production switch, or automatic customer message.
User-facing links under Na dostavi are the carrier's public tracking URL,
using parcel numbers already assigned to that order, not the internal API ID.

Keep the test key in EXPRESSONE_TEST_API_KEY or the private test.key file
in EXPRESSONE_PILOT_DIR (default: storage/expressone-pilot-v1 in the
persistent application directory). Do not place this directory under public
or log credential-bearing URLs. The service needs write permission.
Keep the directory across releases; it contains the idempotency records and
test label PDFs. Do not delete it to repeat the test.

On a crash, check the carrier by Ref1 and date before reconciling a creating
or committing record. Do not clear records or the running lock until the
remote outcome is known. A committed label is served from disk.

## Production (separate from the fixture runner)

Install the live credential once via Poveži Express One over HTTPS in the admin
panel or set EXPRESSONE_LIVE_API_KEY privately in the hosting environment.
The form writes storage/expressone-live-v1/live.key (0600) outside the release.
Never commit credentials or paste the key into an issue. For rotation change
the private server setting or replace the key file during maintenance.
The test credential and test client are rejected. A unique registered Galago
sender in BA must be returned by /senders; use EXPRESSONE_SENDER_ID to select
one when more than one matches. Verify the displayed address before use.

Only a confirmed server action creates live shipments. It re-reads the sheet
and checks the preview hash, carrier reference and export ledger. Sheet order
identity and Ref2 are reserved in SQLite before each create. A failed validation
permits retry. A timeout leaves the item locked across both API and Excel;
use Provjeri kod kurira to look up the reference, never blindly repeat a POST.
If no unique unprinted shipment is returned, reconcile directly with the carrier.
Excel downloads for the same order prevent API dispatch, even if the workbook
was not subsequently uploaded. A sheet value of Zamjena = 1 requests
ReturnDelivered without adding any courier notes. This is distinct from
ReturnDocument (signed documents). An accepted
request or printed label alone is not proof of collection.

The separate label action commits shipments; no pickup request is made.
After an uncertain commit only reprintlabels is allowed. Label PDFs are private,
available for 30 days and pruned on the next successful label write.
Run npm run test:expressone-live and npm run test:order-export-flow before rollout.
Verify the first real label, declared value, COD, DOP, parcel count and Ref2 with
Express One before relying on bulk dispatch.
