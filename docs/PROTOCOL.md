# SEC9 — Cryptographic & Wire Protocol (v1)

## 1. Primitives

- **Identity & Signatures:** Ed25519 (`ed25519-dalek`, `verify_strict`).
- **Hybrid Post-Quantum KEM:** X25519 (`x25519-dalek`, reject all-zero shared secret per RFC 7748) + ML-KEM-768 (NIST FIPS 203).
- **KDF & MAC:** HKDF-SHA256, HMAC-SHA256.
- **Message AEAD:** ChaCha20-Poly1305 with per-message derived `(MessageKey[32] || Nonce[12])`.
- **Vault At-Rest:** Argon2id (`m = 65536 KiB, t = 3, p = 1`, 16-byte random salt) + XChaCha20-Poly1305 (192-bit CSPRNG nonce) with `AAD = store_name || ":" || record_key`.
- **Optional PWA Biometric Wrapper (WebAuthn PRF):** Derives `bio_kek = HKDF-SHA256(salt = prf_salt[32], IKM = prf_secret[32], info = "SEC9-BIOMETRIC-KEK-v1")` (rejecting all-zero PRF outputs) and wraps the existing `VaultKey` inside WASM with XChaCha20-Poly1305 and `AAD = "vault:bio_wrap:v1:" || credential_id_b64`. The Argon2id master passphrase always remains a valid fallback.

## 2. 1-Step PQ-Hybrid Invite & Handshake

All hashed/signed transcripts use canonical fixed-length binary encoding (never JSON).

1. **Alice creates invite (`s9://<base64url>`):**
   - Generates ephemeral `alice_ek` (X25519), `alice_mlkem` (ML-KEM-768), and 32-byte `rdv_read_cap`.
   - `rdv_mailbox_id = SHA256(rdv_read_cap)`.
   - `T_invite = "s9-v1-invite" || 0x01 || rdv_mailbox_id[32] || alice_ik[32] || alice_ek[32] || alice_mlkem_pk[1184]`.
   - `alice_sig = Ed25519.Sign(alice_ik_sk, SHA256(T_invite))`.
   - Subscribes to `rdv_read_cap` on relay (single-use, TTL 15–30 min).

2. **Bob accepts invite:**
   - Verifies `alice_sig` using `verify_strict()`.
   - Computes `ss_x25519 = X25519(bob_ek, alice_ek)` (reject if all-zero) and `(ct_mlkem, ss_mlkem) = ML-KEM-768.Encaps(alice_mlkem_pk)`.
   - `T_full = "s9-v1-accept" || SHA256(T_invite)[32] || bob_ik[32] || bob_ek[32] || ct_mlkem[1088]`.
   - `PRK = HKDF-Extract(salt = SHA256(T_full), IKM = ss_x25519 || ss_mlkem)`.
   - Domain-separated `HKDF-Expand(PRK, info, 32)`:
     - `RootKey` (`"s9-v1-root"`)
     - `kc_key` (`"s9-v1-kc"`)
     - `read_cap_ab` (`"s9-v1-cap-ab"`), `mailbox_ab = SHA256(read_cap_ab)`
     - `read_cap_ba` (`"s9-v1-cap-ba"`), `mailbox_ba = SHA256(read_cap_ba)`
     - `sas_bytes` (`"s9-v1-sas"`) → 60-digit Safety Number (12×5 digits) + 5×5 glyph seed
   - `bob_sig = Ed25519.Sign(bob_ik_sk, SHA256(T_full))`.
   - `kc_bob = HMAC-SHA256(kc_key, "bob-kc" || SHA256(T_full))`.
   - Publishes `Accept(bob_ik, bob_ek, ct_mlkem, bob_sig, kc_bob)` to `rdv_mailbox_id`, subscribes to `read_cap_ab`.

3. **Alice processes `Accept`:**
   - Verifies `bob_sig` (`verify_strict`), decapsulates `ct_mlkem`, derives the same keys, verifies `kc_bob` in constant time.
   - Immediately unsubscribes from `rdv_read_cap`, zeroizes ephemeral invite secrets, and subscribes to `read_cap_ba`.

## 3. Double Ratchet & Bucket Padding

- Symmetric KDF chain derives `(MessageKey[32] || Nonce[12])` per message.
- DH ratchet rotates on X25519 peer public key change.
- Limits: `MAX_SKIP = 100` per chain step, `MAX_TOTAL_SKIPPED = 500` per session.
- `AAD = 0x01 || direction_byte (0x01 A->B | 0x02 B->A) || mailbox_id[32] || dh_pub[32] || pn_be[4] || n_be[4]`.
- Plaintext padded (2-byte BE length prefix + zero bytes) to bucket sizes `256`, `1024`, or `4096` bytes before encryption.

## 4. Relay Wire Protocol (JSON over WS/WSS)

- `SUB { "type": "sub", "read_caps": ["<hex64>", ...] }`
- `UNSUB { "type": "unsub", "read_caps": ["<hex64>", ...] }`
- `PUB { "type": "pub", "to": "<mailbox_hex64>", "msg_id": "<uuid>", "payload": "<base64>" }`
- `PUB_ACK { "type": "pub_ack", "msg_id": "<uuid>" }` (relay confirms frame was routed or buffered so the sender can clear its local outbox)
- `MSG { "type": "msg", "to": "<mailbox_hex64>", "msg_id": "<uuid>", "payload": "<base64>" }`
- `ACK { "type": "ack", "mailbox_id": "<hex64>", "msg_id": "<uuid>" }` (accepted only from a connection authorized via `read_cap` for that `mailbox_id`)
- `PING` / `PONG`
