# SEC9 — Threat Model (STRIDE & Chrome Extension MV3)

## 1. Cryptographic & Protocol Threats Mitigated in v1

| Threat | Mitigation |
|---|---|
| Passive interception / Harvest Now, Decrypt Later | TLS 1.3 (WSS) + Hybrid X25519 + ML-KEM-768 (FIPS 203) handshake |
| Active MITM on out-of-band invite channel | 60-digit Safety Number (SAS) + 5×5 glyph verification over independent channel |
| Nonce/key reuse on crash or retry | Atomic IndexedDB transaction (`sessions` + `messages` + `outbox`), `pub_ack`-gated outbox deletion, per-session mutex (`withSessionLock`), single-use `(MessageKey, Nonce)`, XChaCha20-Poly1305 at-rest |
| Unknown Key Share / transcript tampering | Canonical binary transcripts signed with Ed25519 `verify_strict()` + domain-separated HKDF labels |
| Relay `ACK` spoofing / unauthorized `SUB` | Split read/write capability: `mailbox_id = SHA256(read_cap)`, `ACK` bound to `read_cap`-authenticated connection |
| Relay RAM exhaustion / slow-consumer DoS | Per-IP connection cap (5), PUB token-bucket rate limit, per-IP buffer quota (2 MiB), 64 MiB global cap, 16 KB frame limit, read/write deadlines, non-blocking send queue |
| Double Ratchet `MAX_SKIP` DoS & reflection | `MAX_SKIP = 100`, `MAX_TOTAL_SKIPPED = 500`, direction byte + `mailbox_id` in AEAD AAD |
| Message length leakage | Bucket padding (`256 / 1024 / 4096` bytes) before encryption |
| Local disk forensics | Argon2id (`64 MiB, t=3, p=1`) + XChaCha20-Poly1305 with `AAD = store:key`, `VaultKey` only in WASM memory, 15m auto-lock + `LOCK` + `BURN` |

---

## 2. Chrome Extension (Manifest V3) Security Architecture

Audited against Google Chrome Extension Security Guidelines and OWASP Browser Extension Security best practices:

| Area | Control in SEC9 | Security Property |
|---|---|---|
| **Least Privilege** | `permissions: ["sidePanel"]`, `host_permissions: []` | Zero access to browsing history, tabs, cookies, or website DOMs |
| **Anti-Fingerprinting** | No `web_accessible_resources` | Websites cannot probe `chrome-extension://<id>/...` to detect whether SEC9 is installed |
| **IPC & Origin Isolation** | No `externally_connectable`, no `content_scripts`, no `window.postMessage` / `onMessageExternal` listeners | Untrusted web pages and other extensions cannot send messages into SEC9 |
| **Minimal Service Worker** | `background.ts` (~23 LoC, 271 B bundled) only registers `sidePanel.setPanelBehavior` | Zero key material, zero WASM, zero network logic in background worker |
| **Strict MV3 CSP** | `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self' wss: ws://localhost:* ws://127.0.0.1:*; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';` | Blocks remote code, external CDNs/fonts, framing/clickjacking, and arbitrary exfiltration; `'self'` in `connect-src` allows local `fetch()` of `crypto_wasm_bg.wasm` |
| **DOM XSS Prevention** | Plain-text rendering (`{msg.text}`), no `innerHTML` / `dangerouslySetInnerHTML` / `eval` | Peer messages cannot execute JavaScript in the `chrome-extension://` origin |
| **Memory & Window Lifecycle** | `VaultKey` & private keys live strictly in WASM linear memory (never in `chrome.storage.*` or `localStorage`); wiped via `zeroize` on `LOCK`, `Cmd/Ctrl+Shift+L`, 15m idle, `pagehide`, and `beforeunload`; `navigator.locks` enforces single-writer | Prevents key persistence on disk and concurrent ratchet corruption across Chrome windows |
| **Clipboard Exposure** | `COPY INVITE` / `COPY WEB LINK` copies only public ephemeral keys + write-only `rdv_mailbox_id` (`SHA256(rdv_read_cap)`); web links place the token strictly in `#fragment` (never sent to GitHub Pages) | Clipboard snooping or browser history sync cannot read private keys or subscribe/ACK on the rendezvous mailbox; residual active race or GitHub Pages compromise is bounded by single-use 30m TTL and detected by Safety Number (SAS) |
| **Supply Chain** | Single runtime JS dependency (`preact`); crypto compiled locally from Rust to WASM; `devDependencies` (`vite`, `vitest`, `esbuild`) excluded from `dist/` | Minimal runtime dependency tree and zero external runtime assets |

---

## 3. Standalone Mobile / Web PWA (`https://chat.sec9.app`) Security Model

SEC9 also ships a hardened Standalone PWA hosted on a dedicated isolated origin (`https://chat.sec9.app`), sharing the same `@sec9/crypto` Rust/WASM core and `wss://relay.sec9.app/ws` blind relay:

- **Dedicated Origin Isolation:** `chat.sec9.app` is hosted in its own Cloudflare Pages project, strictly isolated from `sec9.app` and `*.github.io` so no unrelated repo or page shares IndexedDB or Service Worker scope.
- **Strict HTTP Headers (`apps/pwa/public/_headers`):** `Content-Security-Policy` (`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss:; frame-ancestors 'none';`), `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`, `COOP: same-origin`, `CORP: same-origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.
- **Relay Origin Enforcement:** Go relay explicitly allowlists `https://chat.sec9.app` via `ALLOWED_ORIGINS` alongside `chrome-extension://`.
- **iOS Storage Persistence:** iOS Safari evicts IndexedDB of non-installed websites after 7 days of inactivity; the PWA prompts iOS users to **Add to Home Screen** before initializing a vault and calls `navigator.storage.persist()`.
- **Trust-On-Every-Use (TOEU) Trade-Off:** Unlike the Chrome Extension (delivered as a Google-signed `.crx`), a Web PWA loads updated JS/WASM from Cloudflare Pages when the Service Worker refreshes. Compromise of the Cloudflare account, DNS, or GitHub CI could serve modified code; users requiring signed local packages should prefer the Chrome Extension.

---

## 4. Explicit Out-of-Scope / Assumptions (v1–v0.3)

1. **Compromised OS / Browser:** Does not protect against keyloggers, rootkits, malicious Chrome profiles, or attached DevTools.
2. **JS/V8 Heap Residuals:** `zeroize` clears WASM linear memory, but DOM inputs and decrypted strings in V8 heap may persist until garbage collection. Private keys never leave WASM memory.
3. **Traffic Analysis & Metadata:** The relay does not see plaintext, but observes IP addresses, packet timings, bucket sizes, and static `mailbox_id` pairs (mailbox rotation / cover traffic is out-of-scope for v1).
4. **Unauthenticated Invite Delivery / Clipboard Snooping:** Handshake binds transcripts and identities, but an active attacker who replaces an invite in transit can attempt a MITM until both peers verify the 60-digit Safety Number (SAS).
5. **Post-Quantum PCS:** ML-KEM-768 protects session establishment against future quantum decryption; post-compromise recovery during an ongoing session relies on classical X25519 Double Ratchet in v1.
6. **Stateless Relay Restart:** Offline ciphertext is buffered only in volatile RAM; a relay restart clears undelivered buffered messages (mitigated on the sender side by local `outbox` retries until `pub_ack`).
7. **Skipped Keys TTL:** Skipped message keys are bounded by `MAX_TOTAL_SKIPPED = 500` (FIFO eviction) without wall-clock TTL in v1.
8. **Distributed DDoS:** Basic IP limits protect against casual abuse, not large-scale distributed attacks without an upstream proxy/WAF.
9. **Synced Platform Passkeys (WebAuthn PRF in PWA):** Optional biometric unlock wraps the local `VaultKey` inside WASM with a KEK derived via HKDF-SHA256 from the WebAuthn PRF output (`AAD = "vault:bio_wrap:v1:" || credential_id_b64`). On iOS, macOS, and Android, platform authenticators may sync passkeys through iCloud Keychain or Google Password Manager. A synced passkey alone cannot decrypt anything without the local `wrappedVaultKey` and IndexedDB vault on the device, but users who want strict offline-only key custody should keep biometric unlock disabled and rely solely on the Argon2id master passphrase.
