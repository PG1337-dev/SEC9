# SEC9 — Architecture

## 1. High-Level Overview

SEC9 shares one Rust/WASM crypto core (`crates/crypto-core`, `crates/crypto-wasm`) and one Preact UI package (`packages/app`) across two client shells and one stateless relay:

1. **Client Shells (`apps/extension` & `apps/pwa`):**
   - **Chrome Extension (MV3 Side Panel):** `background.ts` (~25 LoC) only calls `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`. Zero `host_permissions`, no Content Scripts.
   - **Standalone Mobile/Web PWA (`https://chat.sec9.app`):** Same UI and WASM core hosted on a dedicated Cloudflare Pages origin with strict CSP/HSTS headers, static-only Service Worker (`sw.js`), and optional WebAuthn PRF biometric unlock.
   - **Shared Runtime (`packages/app`):** Owns the WASM instance, IndexedDB storage, WebSocket client, and plain-text UI. Acquires `navigator.locks.request('s9-vault', { ifAvailable: true })` on startup so two windows cannot corrupt ratchet state at the same time.
2. **Rust → WASM Crypto Core (`crates/crypto-core`, `crates/crypto-wasm`):**
   - `VaultKey` and all identity/ratchet private keys stay strictly inside WASM linear memory and are cleared with `zeroize` on `lock_vault`, 15-minute idle auto-lock, or tab/panel close.
   - TypeScript only ever sees encrypted IndexedDB blobs, opaque wire ciphertexts, and decrypted plain text for rendering.
3. **Go Blind Relay (`relay/`):**
   - Stateless WebSocket router with no database.
   - Routes opaque frames by `mailbox_id = SHA256(read_cap)`.
   - Bounded in-memory ring buffer (50 messages per mailbox, 24h TTL, 64 MB global limit, per-IP quota) holds ciphertext while a peer is offline.

## 2. Atomic Outbox & Restart Resilience

- **Atomic Outbox:** `encrypt_message` advances the Double Ratchet in WASM and returns `{ sessionBlob, messageRecord, wireCiphertext, msgId }`. A single `readwrite` IndexedDB transaction writes `sessions`, `messages`, and `outbox` together. The client sends `PUB` only after `tx.oncomplete` and deletes the outbox entry only after receiving `pub_ack`. Retries always resend the stored `wireCiphertext` without re-encrypting.
- **Relay Restarts:** All cryptographic state and `read_cap` credentials live on clients. When the Go relay restarts, clients reconnect with exponential backoff + jitter and re-issue `SUB` with their existing `read_cap` values; the Double Ratchet session picks up where it left off.

## 3. Zero-Telemetry Error Handling & Verification

- **No Sentry or External Telemetry (Intentional Trade-Off):** SEC9 does not embed Sentry, analytics, or crash-reporting SDKs. Any third-party HTTPS beacon would require relaxing `connect-src` in the CSP, violate the zero-telemetry privacy guarantee, and risk leaking UI metadata.
- **Fail-Closed Local Recovery:** The root `ErrorBoundary` catches unexpected Preact render faults, immediately invokes `lockVault()` to zeroize `VaultKey` and identity keys inside WASM linear memory, and presents a local `RELOAD SEC9` screen without making any network calls.
- **Cross-Stack Verification:** Instead of production telemetry, regressions are caught before shipping through Rust unit tests, Go race-detector tests, TypeScript/Vitest unit tests, and an automated Playwright E2E suite (`make e2e`) that spins up the real Go relay alongside the built Extension and PWA bundles.
