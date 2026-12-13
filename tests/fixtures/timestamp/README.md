# Timestamp fixtures

- `probe.tsq` and `digicert-probe.tsr`: copied unchanged from Loumeister/index-or-better (`tests/fixtures/timestamp/`, PR #38). `probe.tsq` is `openssl ts -query -sha256 -cert -no_nonce` for the SHA-256 of the bytes `index-or-better tsa probe` (`c10fbd77…0aeb`); `digicert-probe.tsr` is DigiCert's response to it, captured on 2026-12-11 from `http://timestamp.digicert.com`. `openssl ts -verify` accepts it against the DigiCert Trusted Root G4.
- `other.tsq`: `openssl ts -query -sha256 -cert -no_nonce -digest 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff -out other.tsq`.
- `certum-probe.tsr`: Certum's response to `probe.tsq`, captured on 2026-12-13 with `curl -sS -H 'Content-Type: application/timestamp-query' --data-binary @probe.tsq http://time.certum.pl -o certum-probe.tsr`. `openssl ts -reply -text` shows status Granted and the probe's hash.
