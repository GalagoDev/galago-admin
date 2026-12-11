# Express One test integration

The authenticated /orders/express-one page previews the active 08:00 cycle.
This preview never transmits order rows. The only carrier directory request
downloads the entire list; place and ZIP comparisons happen locally.
Excel remains the live dispatch method.

Only the three hard-coded fictional fixtures can reach createshipment.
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

Before enabling live dispatch, obtain the production key, sender and pickup
details and confirm service mappings, credentials separation, reconciliation
and duplicate prevention with the carrier. Never switch this fixture runner
to a production credential.
