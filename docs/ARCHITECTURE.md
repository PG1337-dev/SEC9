# SEC9 — Architecture

## 1. High-Level Overview

SEC9 consists of two runtime components and one shared Rust/WASM crypto core:

1. **Chrome Extension (MV3 Side Panel):**
   - `background.ts` (~30 LoC): configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`. Zero `host_permissions`, no Content Scripts.
   - Side Panel (`Preact + TypeScript + Vite`): owns the WASM instance, IndexedDB storage, WebSocket connection to the relay, and plain-text UI.
   - Single-writer guard: acquires `navigator.locks.request('s9-vault', { ifAvailable: true })` on startup so two Chrome windows cannot corrupt ratchet state concurrently.
2. **Rust → WASM Crypto Core (`crates/crypto-core`, `crates/crypto-wasm`):**
   - `VaultKey` and all identity/ratchet private keys live strictly inside WASM linear memory and are cleared with `zeroize` on `lock_vault`, 15-minute idle auto-lock, or panel close.
   - TypeScript receives only encrypted IndexedDB blobs, opaque wire ciphertexts, and decrypted plain text for rendering.
3. **Go Blind Relay (`relay/`):**
   - Stateless WebSocket router with no database.
   - Routes opaque frames by `mailbox_id = SHA256(read_cap)`.
   - Bounded in-memory ring buffer (50 messages per mailbox, 24h TTL, 64 MB global limit, per-IP quota) so messages are delivered when a peer reopens their Side Panel.

## 2. Atomic Outbox & Restart Resilience

- **Atomic Outbox:** `encrypt_message` advances the Double Ratchet in WASM and returns `{ sessionBlob, messageRecord, wireCiphertext, msgId }`. A single `readwrite` IndexedDB transaction atomically writes `sessions`, `messages`, and `outbox`. The client transmits `PUB` only after `tx.oncomplete`. Retries always resend the stored `wireCiphertext` without re-encrypting.
- **Relay Restarts:** All cryptographic state and `read_cap` credentials live on clients. When the Go relay restarts, clients reconnect with exponential backoff + jitter and re-issue `SUB` with their existing `read_cap` values; the Double Ratchet session continues seamlessly.

## 3. Zero-Telemetry Error Handling & Verification

- **No Sentry or External Telemetry (Intentional Trade-Off):** SEC9 does not embed Sentry, analytics, or crash-reporting SDKs. Any third-party HTTPS beacon would require relaxing `connect-src` in the CSP, violate the zero-telemetry privacy guarantee, and risk leaking UI metadata.
- **Fail-Closed Local Recovery:** The root `ErrorBoundary` catches unexpected Preact render faults, immediately invokes `lockVault()` to zeroize `VaultKey` and identity keys inside WASM linear memory, and presents a local `RELOAD SEC9` screen without making any network calls.
- **Cross-Stack Verification:** Instead of production telemetry, regressions are caught before shipping through Rust unit tests, Go race-detector tests, TypeScript/Vitest unit tests, and an automated Playwright E2E suite (`make e2e`) that spins up the real Go relay alongside the built Extension and PWA bundles.
