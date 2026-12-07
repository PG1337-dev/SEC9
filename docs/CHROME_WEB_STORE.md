# Chrome Web Store Submission Checklist (SEC9)

## 1. Build the Upload Package

```bash
make zip-cws
```

This builds `sec9-chrome-web-store.zip` with `manifest.json` at the archive root and `wss://sec9-relay.fly.dev/ws` as the default blind relay (users can still switch to their own relay in Settings).

## 2. Store Listing Copy

- **Name:** `SEC9 — Post-Quantum 1-to-1 Messenger`
- **Summary (<= 132 chars):**
  `Minimalist 1-to-1 E2EE text chat in the Chrome Side Panel. ML-KEM-768 + X25519 (Rust/WASM), Double Ratchet, zero-knowledge relay.`
- **Category:** Communication
- **Privacy Policy URL:** `https://pg1337-dev.github.io/SEC9/privacy.html`
- **Homepage / Support URL:** `https://github.com/PG1337-dev/SEC9`
- **Support / Donate Link:** `https://buymeacoffee.com/gpvspbn`

## 3. Privacy Practices Tab (Exact Answers)

- **Single Purpose Description:**
  `SEC9 provides end-to-end encrypted 1-to-1 text messaging inside Chrome's Side Panel using a local Rust/WebAssembly cryptographic core and a stateless blind relay.`
- **Permission Justifications:**
  - `sidePanel`: `Required to display the SEC9 encrypted chat interface, contact channels, and key verification controls inside Chrome's Side Panel.`
- **Host Permissions:** None (`[]`).
- **Remote Code:** `No, I am not using remote code.` (All JS and the compiled `.wasm` binary are bundled locally inside the extension package.)
- **Data Collection Disclosures:**
  - Check **None** (or if declaring transient network routing: SEC9 collects no personal data, sells no data, and sends only end-to-end encrypted ciphertext over WSS to the configured blind relay; no database is used).
- **Certifications:** Check all three standard Chrome Web Store privacy compliance boxes.

## 4. Assets Needed in Developer Dashboard

- Store icon: `extension/public/icons/icon128.png` (128×128 PNG, already in repo).
- Screenshots: 1–2 PNGs at `1280×800` (open SEC9 Side Panel in Chrome showing `CHANNELS` / `CHAT` / `VERIFY` in Soft Neon theme).
