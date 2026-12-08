# SEC9

[![CI](https://github.com/PG1337-dev/SEC9/actions/workflows/ci.yml/badge.svg)](https://github.com/PG1337-dev/SEC9/actions/workflows/ci.yml)

One afternoon I decided to write a messenger for two people. No stickers, no stories, no cloud backups, and no mysterious corporate servers that swear they read nothing while somehow remembering everything. I wanted something plain: a Chrome side panel, a contact list straight out of old ICQ, the little "uh-oh!" chime, and cryptography I wouldn't be embarrassed to show a paranoid friend.

That is how **SEC9** happened.

👉 **[Install SEC9 from the Chrome Web Store](https://chromewebstore.google.com/detail/sec9/gjpcccppcipohjflkepojichaclloahh)** · **[Mobile PWA (chat.sec9.app)](https://chat.sec9.app)** · **[sec9.app](https://sec9.app)**

Human beings will build extraordinarily complicated machinery just to tell each other "meet me outside the subway in ten minutes." Here, that sentence travels under a post-quantum `ML-KEM-768 + X25519` hybrid written in Rust and compiled to WebAssembly. So it goes.

---

## What It Actually Is

SEC9 is an open-source 1-to-1 text messenger that runs as a Chrome Extension (Manifest V3) and a standalone Mobile/Web PWA ([chat.sec9.app](https://chat.sec9.app)).

All source code is public, and the protocol is written down in plain sight. We follow Kerckhoffs's principle: if a system breaks because someone read the repository, it was a bad system to begin with.

The moving parts:

- **Crypto Core (`crates/crypto-core` + `crates/crypto-wasm`)**: Written in Rust and compiled to a ~356 KB `.wasm` module (156 KB gzipped). Chrome's built-in Web Crypto API still does not offer `ML-KEM-768`, `Argon2id`, `XChaCha20-Poly1305`, or deterministic memory wiping via `zeroize`. WebAssembly is doing real work here.
- **Key Exchange**: A single-step `s9://...` invite token. There are no secrets inside it, only ephemeral public keys, an `Ed25519` signature (`verify_strict`), and the hash of a one-time rendezvous mailbox. Send the token (or a `https://sec9.app/#s9://...` link) through any channel, your friend opens it in the extension or mobile PWA, and a Double Ratchet session starts. To make sure nobody meddled in transit, compare the 60-digit Safety Number (or the 5x5 glyph) once out-of-band.
- **Local Vault**: Chat history and ratchet state live in IndexedDB, encrypted with `XChaCha20-Poly1305` under a key derived by `Argon2id` (`64 MiB`). That vault key stays strictly inside WASM linear memory. Close the panel or hit `Lock`, and the keys are zeroized. On the PWA, you can optionally wrap the vault key with hardware biometrics (WebAuthn PRF) while keeping your master passphrase as a fallback. Outgoing messages use an Atomic Outbox: nothing hits the network until the updated ratchet state and ciphertext are committed in a single IndexedDB transaction.
- **Blind Relay (`relay/`)**: A small Go server with no database at all. It routes opaque bytes by `mailbox_id = SHA256(read_cap)` and checks read capabilities before accepting `ACK` frames. A bounded RAM ring buffer (50 messages per mailbox, 24h TTL, 64 MB global cap) holds ciphertext while a peer is offline. If the server crashes and restarts, both sides reconnect and keep talking on the same keys.
- **Shared UI (`packages/app`, `apps/extension`, `apps/pwa`)**: Preact, TypeScript, and Vite. The Chrome background service worker is ~350 bytes and does one thing: open the Side Panel. Zero `host_permissions`, no Content Scripts, no `innerHTML`, no Sentry or third-party telemetry (crashes are caught locally by a fail-closed `ErrorBoundary` that locks the vault). Comes with three themes (`Soft Neon`, `Matrix Green`, `E-Ink Mono`) and a procedural Web Audio "uh-oh!" synth, because bundling someone else's copyrighted `.mp3` in a public repo is bad manners.

---

## An Honest Word About Security

People on the internet love to promise "military-grade encryption." We will not do that here.

The primitives are standard and widely studied (`ml-kem`, `x25519-dalek`, `ed25519-dalek`, `chacha20poly1305`, `argon2`), **but this project has never had an independent cryptographic audit**. If your life depends on operational security, use Signal.

SEC9 also will not protect you from a keylogger on a compromised laptop, a stranger reading over your shoulder, or network traffic analysis (the relay cannot read your text, though it can see IP addresses and packet timing). Every assumption and non-goal is written down in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md). So it goes.

---

## Repository Layout

```text
SEC9/
├── crates/
│   ├── crypto-core/     # Pure Rust: PQ handshake, Double Ratchet, Vault + PRF wrap, Safety Number
│   └── crypto-wasm/     # Thin wasm-bindgen facade (private keys never leave WASM)
├── packages/
│   ├── crypto/          # Compiled WASM package + typed TS bridge
│   └── app/             # Shared Preact UI, VaultDB, Atomic Outbox, WebAuthn PRF, Vitest suite
├── apps/
│   ├── extension/       # Chrome Extension MV3 shell (Side Panel)
│   └── pwa/             # Hardened standalone Mobile/Web PWA (chat.sec9.app)
├── relay/               # Go Blind Relay (WSS/WS, ringbuf, ratelimit, Dockerfile)
├── tests/e2e/           # Cross-stack Playwright E2E suite (Go relay + Extension + PWA)
├── pages/               # Landing & invite helper (sec9.app)
├── docs/                # ARCHITECTURE.md, PROTOCOL.md, THREAT_MODEL.md, SECURITY.md
└── Makefile             # Build, unit test, and E2E targets
```

---

## Run Locally in One Minute

You will need Rust (`wasm32-unknown-unknown` target + `wasm-pack`), Go, and Node.js.

```bash
# 1. Run all unit test suites (Rust + Go with -race + Vitest)
make test

# 2. Build WASM, Chrome extension, PWA, and Go relay
make build

# 3. Run the cross-stack Playwright E2E suite (real Go relay + Extension + PWA)
make e2e

# 4. Start the local Go relay on ws://localhost:8080/ws
make run-relay
```

Then in Chrome:
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `apps/extension/dist`.
3. Click the **SEC9** icon to open the Side Panel.

To test a 1-to-1 chat by yourself, load `apps/extension/dist` in a second Chrome profile (or preview `apps/pwa/dist` alongside it). In the first profile click `+ INVITE -> GENERATE INVITE TOKEN`, in the second click `+ INVITE -> ACCEPT INVITE`, paste the token, and start typing.

The default relay address is configured at build time via `VITE_DEFAULT_RELAY_URL` (defaults to `ws://localhost:8080/ws`), and anyone can point the extension at their own self-hosted relay in `Settings`.

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - system components, MV3 design, and Atomic Outbox
- [docs/PROTOCOL.md](docs/PROTOCOL.md) - canonical binary transcripts, HKDF labels, Double Ratchet, and relay wire protocol
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) - STRIDE threat model and explicit v1 non-goals
- [docs/SECURITY.md](docs/SECURITY.md) - security policy and audit disclaimer

---

## Support

The blind relay runs on Fly.io out of my own pocket. If SEC9 was useful or made you smile, you can buy me a coffee here: https://buymeacoffee.com/gpvspbn

---

## License

MIT. Read it, break it, host your own relay.
