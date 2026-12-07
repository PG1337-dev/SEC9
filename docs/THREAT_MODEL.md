# SEC9 — Threat Model (STRIDE)

## 1. Mitigated Threats in v1

| Threat | Mitigation |
|---|---|
| Passive interception / Harvest Now, Decrypt Later | TLS 1.3 (WSS) + Hybrid X25519 + ML-KEM-768 (FIPS 203) handshake |
| Active MITM on out-of-band invite channel | 60-digit Safety Number (SAS) + 5×5 glyph verification over independent channel |
| Nonce/key reuse on crash or retry | Atomic IndexedDB transaction (`sessions` + `messages` + `outbox`) + single-use `(MessageKey, Nonce)` + XChaCha20-Poly1305 at-rest |
| Extension XSS leaking keys | Plain-text only rendering (`textContent`), strict MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'none';`), zero `host_permissions` |
| Unknown Key Share / transcript tampering | Canonical binary transcripts signed with Ed25519 `verify_strict()` + domain-separated HKDF labels |
| Relay `ACK` spoofing / unauthorized `SUB` | Split read/write capability: `mailbox_id = SHA256(read_cap)`, `ACK` bound to `read_cap`-authenticated connection |
| Relay RAM exhaustion / slow-consumer DoS | Per-IP connection cap (5), PUB token-bucket rate limit, per-IP buffer quota, 16 KB frame limit, read/write deadlines, non-blocking send queue |
| Double Ratchet `MAX_SKIP` DoS & reflection | `MAX_SKIP = 100`, `MAX_TOTAL_SKIPPED = 500`, direction byte + `mailbox_id` in AEAD AAD |
| Message length leakage | Bucket padding (`256 / 1024 / 4096` bytes) before encryption |
| Local disk forensics | Argon2id (`64 MiB, t=3, p=1`) + XChaCha20-Poly1305 with `AAD = store || key`, `VaultKey` only in WASM memory, 15m auto-lock + `LOCK` + `BURN` |

## 2. Explicit Out-of-Scope / Assumptions (v1)

1. **Compromised OS / Browser:** Does not protect against keyloggers, rootkits, malicious Chrome profiles, or attached DevTools.
2. **JS/V8 Heap Residuals:** `zeroize` clears WASM linear memory, but DOM inputs and decrypted strings in V8 heap may persist until garbage collection. Private keys never leave WASM memory.
3. **Traffic Analysis & Metadata:** The relay does not see plaintext, but observes IP addresses, packet timings, bucket sizes, and static `mailbox_id` pairs (mailbox rotation / cover traffic is out-of-scope for v1).
4. **Post-Quantum PCS:** ML-KEM-768 protects session establishment against future quantum decryption; post-compromise recovery during an ongoing session relies on classical X25519 Double Ratchet in v1.
5. **Distributed DDoS:** Basic IP limits protect against casual abuse, not large-scale distributed attacks without an upstream proxy/WAF.
