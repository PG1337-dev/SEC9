use std::cell::RefCell;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ed25519_dalek::SigningKey;
use rand_core::{OsRng, RngCore};
use sec9_crypto_core::error::CryptoError;
use sec9_crypto_core::handshake::{self, PendingInvite};
use sec9_crypto_core::ratchet::RatchetSession;
use sec9_crypto_core::vault::{self, VaultKey, VAULT_SALT_LEN};
use serde::Serialize;
use wasm_bindgen::prelude::*;
use zeroize::Zeroize;

const IDENTITY_STORE: &str = "identity";
const IDENTITY_KEY: &str = "primary";
const PENDING_INVITE_STORE: &str = "pending_invites";
const SESSION_STORE: &str = "sessions";
const INVITE_TTL_MS: u64 = 30 * 60 * 1000; // 30 minutes

/// In-memory secret state held exclusively inside WASM linear memory.
/// Both `VaultKey` and `SigningKey` implement `ZeroizeOnDrop`.
struct VaultRuntime {
    vault_key: VaultKey,
    identity_sk: SigningKey,
}

thread_local! {
    static VAULT: RefCell<Option<VaultRuntime>> = const { RefCell::new(None) };
}

fn to_js_err(err: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&err.to_string())
}

fn with_vault<F, T>(f: F) -> Result<T, JsValue>
where
    F: FnOnce(&VaultRuntime) -> Result<T, CryptoError>,
{
    VAULT.with(|cell| {
        let guard = cell.borrow();
        let rt = guard
            .as_ref()
            .ok_or_else(|| to_js_err(CryptoError::VaultLocked))?;
        f(rt).map_err(to_js_err)
    })
}

fn encode_json<T: Serialize>(value: &T) -> Result<String, JsValue> {
    serde_json::to_string(value).map_err(to_js_err)
}

#[cfg(target_arch = "wasm32")]
fn now_ms() -> u64 {
    js_sys::Date::now() as u64
}

#[cfg(not(target_arch = "wasm32"))]
fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn seal_session(vault_key: &VaultKey, session: &RatchetSession) -> Result<String, CryptoError> {
    let mut json_bytes =
        serde_json::to_vec(session).map_err(|e| CryptoError::SerializationError(e.to_string()))?;
    let mut rng = OsRng;
    let encrypted = vault::encrypt_record(
        vault_key,
        SESSION_STORE,
        &session.session_id,
        &json_bytes,
        &mut rng,
    );
    json_bytes.zeroize();
    Ok(STANDARD.encode(encrypted?))
}

fn unseal_session(
    vault_key: &VaultKey,
    session_id: &str,
    session_blob_b64: &str,
) -> Result<RatchetSession, CryptoError> {
    let blob = STANDARD
        .decode(session_blob_b64)
        .map_err(|_| CryptoError::InvalidFormat("invalid base64 in session_blob_b64"))?;
    let mut json_bytes = vault::decrypt_record(vault_key, SESSION_STORE, session_id, &blob)?;
    let session_res: Result<RatchetSession, CryptoError> = serde_json::from_slice(&json_bytes)
        .map_err(|e| CryptoError::SerializationError(e.to_string()));
    json_bytes.zeroize();
    let session = session_res?;
    if session.session_id != session_id {
        return Err(CryptoError::InvalidFormat("session_id mismatch"));
    }
    Ok(session)
}

fn seal_pending_invite(
    vault_key: &VaultKey,
    rdv_mailbox_id_hex: &str,
    pending: &PendingInvite,
) -> Result<String, CryptoError> {
    let mut pending_json =
        serde_json::to_vec(pending).map_err(|e| CryptoError::SerializationError(e.to_string()))?;
    let mut rng = OsRng;
    let encrypted = vault::encrypt_record(
        vault_key,
        PENDING_INVITE_STORE,
        rdv_mailbox_id_hex,
        &pending_json,
        &mut rng,
    );
    pending_json.zeroize();
    Ok(STANDARD.encode(encrypted?))
}

fn unseal_pending_invite(
    vault_key: &VaultKey,
    rdv_mailbox_id_hex: &str,
    pending_invite_blob_b64: &str,
) -> Result<PendingInvite, CryptoError> {
    let blob = STANDARD
        .decode(pending_invite_blob_b64)
        .map_err(|_| CryptoError::InvalidFormat("invalid base64 in pending_invite_blob_b64"))?;
    let mut pending_json =
        vault::decrypt_record(vault_key, PENDING_INVITE_STORE, rdv_mailbox_id_hex, &blob)?;
    let pending_res: Result<PendingInvite, CryptoError> = serde_json::from_slice(&pending_json)
        .map_err(|e| CryptoError::SerializationError(e.to_string()));
    pending_json.zeroize();
    pending_res
}

#[derive(Serialize)]
struct InitVaultResponse {
    salt_b64: String,
    identity_blob_b64: String,
    identity_pub_hex: String,
    is_new: bool,
}

#[derive(Serialize)]
struct UnlockBiometricResponse {
    identity_pub_hex: String,
}

#[derive(Serialize)]
struct CreateInviteResponse {
    invite_token: String,
    rdv_read_cap_hex: String,
    rdv_mailbox_id_hex: String,
    pending_invite_blob_b64: String,
    expires_at_ms: u64,
}

#[derive(Serialize)]
struct AcceptInviteResponse {
    session_id: String,
    session_blob_b64: String,
    rdv_mailbox_id_hex: String,
    accept_payload_b64: String,
    read_cap_hex: String,
    send_mailbox_id_hex: String,
    peer_ik_hex: String,
    safety_digits: [String; 12],
    glyph_seed: u32,
}

#[derive(Serialize)]
struct CompleteInviteResponse {
    session_id: String,
    session_blob_b64: String,
    read_cap_hex: String,
    send_mailbox_id_hex: String,
    peer_ik_hex: String,
    safety_digits: [String; 12],
    glyph_seed: u32,
}

#[derive(Serialize)]
struct EncryptMessageResponse {
    session_blob_b64: String,
    wire_payload_b64: String,
    send_mailbox_id_hex: String,
    ratchet_count: u64,
}

#[derive(Serialize)]
struct DecryptMessageResponse {
    session_blob_b64: String,
    plaintext: String,
    ratchet_count: u64,
}

#[derive(Serialize)]
struct SessionInfoResponse {
    session_id: String,
    read_cap_hex: String,
    send_mailbox_id_hex: String,
    peer_ik_hex: String,
    ratchet_count: u64,
    safety_digits: [String; 12],
    glyph_seed: u32,
}

/// Initializes a new vault (if `salt_b64` / `identity_blob_b64` are empty/None)
/// or unlocks an existing vault using Argon2id.
#[wasm_bindgen]
pub fn init_or_unlock_vault(
    passphrase: &str,
    salt_b64: Option<String>,
    identity_blob_b64: Option<String>,
) -> Result<String, JsValue> {
    if passphrase.is_empty() {
        return Err(to_js_err(CryptoError::InvalidFormat(
            "passphrase must not be empty",
        )));
    }

    let mut rng = OsRng;
    let mut salt = [0u8; VAULT_SALT_LEN];
    let existing_salt = salt_b64
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let salt_out_b64 = match existing_salt {
        None => {
            rng.fill_bytes(&mut salt);
            STANDARD.encode(salt)
        }
        Some(s) => {
            let decoded = STANDARD
                .decode(&s)
                .map_err(|_| to_js_err(CryptoError::InvalidFormat("invalid salt_b64")))?;
            if decoded.len() != VAULT_SALT_LEN {
                return Err(to_js_err(CryptoError::InvalidLength {
                    expected: VAULT_SALT_LEN,
                    actual: decoded.len(),
                }));
            }
            salt.copy_from_slice(&decoded);
            s
        }
    };

    let vault_key = VaultKey::derive(passphrase, &salt).map_err(to_js_err)?;

    let existing_blob = identity_blob_b64
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (identity_sk, out_identity_blob_b64, is_new) = match existing_blob {
        None => {
            let sk = SigningKey::generate(&mut rng);
            let mut sk_bytes = sk.to_bytes();
            let encrypted = vault::encrypt_record(
                &vault_key,
                IDENTITY_STORE,
                IDENTITY_KEY,
                &sk_bytes,
                &mut rng,
            );
            sk_bytes.zeroize();
            let blob_b64 = STANDARD.encode(encrypted.map_err(to_js_err)?);
            (sk, blob_b64, true)
        }
        Some(blob_b64) => {
            let raw = STANDARD
                .decode(&blob_b64)
                .map_err(|_| to_js_err(CryptoError::InvalidFormat("invalid identity_blob_b64")))?;
            let mut sk_bytes =
                vault::decrypt_record(&vault_key, IDENTITY_STORE, IDENTITY_KEY, &raw)
                    .map_err(to_js_err)?;
            if sk_bytes.len() != 32 {
                sk_bytes.zeroize();
                return Err(to_js_err(CryptoError::InvalidLength {
                    expected: 32,
                    actual: sk_bytes.len(),
                }));
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&sk_bytes);
            sk_bytes.zeroize();
            let sk = SigningKey::from_bytes(&arr);
            arr.zeroize();
            (sk, blob_b64, false)
        }
    };

    let identity_pub_hex = hex::encode(identity_sk.verifying_key().to_bytes());

    VAULT.with(|cell| {
        *cell.borrow_mut() = Some(VaultRuntime {
            vault_key,
            identity_sk,
        });
    });

    encode_json(&InitVaultResponse {
        salt_b64: salt_out_b64,
        identity_blob_b64: out_identity_blob_b64,
        identity_pub_hex,
        is_new,
    })
}

/// Wraps the currently unlocked `VaultKey` using a WebAuthn PRF output (`Uint8Array`).
/// The `VaultKey` never leaves WASM linear memory in plaintext.
#[wasm_bindgen]
pub fn wrap_vault_key_with_prf(
    mut prf_secret: Vec<u8>,
    prf_salt: &[u8],
    credential_id_b64: &str,
) -> Result<String, JsValue> {
    let res = with_vault(|rt| {
        let mut rng = OsRng;
        let wrapped = vault::wrap_vault_key_with_prf(
            &rt.vault_key,
            &prf_secret,
            prf_salt,
            credential_id_b64,
            &mut rng,
        )?;
        Ok(STANDARD.encode(wrapped))
    });
    prf_secret.zeroize();
    res
}

/// Unlocks an existing vault using a WebAuthn PRF output (`Uint8Array`) and wrapped `VaultKey`.
#[wasm_bindgen]
pub fn unlock_vault_with_prf(
    mut prf_secret: Vec<u8>,
    prf_salt: &[u8],
    credential_id_b64: &str,
    wrapped_vault_key_b64: &str,
    identity_blob_b64: &str,
) -> Result<String, JsValue> {
    let wrapped_raw = STANDARD
        .decode(wrapped_vault_key_b64.trim())
        .map_err(|_| to_js_err(CryptoError::InvalidFormat("invalid wrapped_vault_key_b64")));

    let unwrap_res = wrapped_raw.and_then(|blob| {
        vault::unwrap_vault_key_with_prf(&blob, &prf_secret, prf_salt, credential_id_b64)
            .map_err(to_js_err)
    });
    prf_secret.zeroize();

    let vault_key = unwrap_res?;

    let raw_id = STANDARD
        .decode(identity_blob_b64.trim())
        .map_err(|_| to_js_err(CryptoError::InvalidFormat("invalid identity_blob_b64")))?;
    let mut sk_bytes = vault::decrypt_record(&vault_key, IDENTITY_STORE, IDENTITY_KEY, &raw_id)
        .map_err(to_js_err)?;
    if sk_bytes.len() != 32 {
        sk_bytes.zeroize();
        return Err(to_js_err(CryptoError::InvalidLength {
            expected: 32,
            actual: sk_bytes.len(),
        }));
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&sk_bytes);
    sk_bytes.zeroize();
    let identity_sk = SigningKey::from_bytes(&arr);
    arr.zeroize();

    let identity_pub_hex = hex::encode(identity_sk.verifying_key().to_bytes());

    VAULT.with(|cell| {
        *cell.borrow_mut() = Some(VaultRuntime {
            vault_key,
            identity_sk,
        });
    });

    encode_json(&UnlockBiometricResponse { identity_pub_hex })
}

/// Immediately zeroizes `VaultKey` and `Ed25519` identity keypair from WASM memory.
#[wasm_bindgen]
pub fn lock_vault() {
    VAULT.with(|cell| {
        *cell.borrow_mut() = None;
    });
}

/// Returns `true` if the vault is currently unlocked in WASM memory.
#[wasm_bindgen]
pub fn is_vault_unlocked() -> bool {
    VAULT.with(|cell| cell.borrow().is_some())
}

/// Encrypts a JSON record for IndexedDB at-rest storage using XChaCha20-Poly1305.
#[wasm_bindgen]
pub fn vault_encrypt_record(
    store_name: &str,
    record_key: &str,
    plaintext_json: &str,
) -> Result<String, JsValue> {
    with_vault(|rt| {
        let mut rng = OsRng;
        let encrypted = vault::encrypt_record(
            &rt.vault_key,
            store_name,
            record_key,
            plaintext_json.as_bytes(),
            &mut rng,
        )?;
        Ok(STANDARD.encode(encrypted))
    })
}

/// Decrypts an IndexedDB record encrypted with `vault_encrypt_record`.
#[wasm_bindgen]
pub fn vault_decrypt_record(
    store_name: &str,
    record_key: &str,
    ciphertext_b64: &str,
) -> Result<String, JsValue> {
    with_vault(|rt| {
        let blob = STANDARD
            .decode(ciphertext_b64)
            .map_err(|_| CryptoError::InvalidFormat("invalid base64 in ciphertext_b64"))?;
        let plaintext = vault::decrypt_record(&rt.vault_key, store_name, record_key, &blob)?;
        String::from_utf8(plaintext)
            .map_err(|_| CryptoError::InvalidFormat("decrypted record is not valid UTF-8"))
    })
}

/// Creates a 1-step PQ-hybrid invite (`s9://<base64url>`) and returns the sealed `PendingInvite` blob.
#[wasm_bindgen]
pub fn create_invite() -> Result<String, JsValue> {
    let resp = with_vault(|rt| {
        let mut rng = OsRng;
        let expires_at_ms = now_ms().saturating_add(INVITE_TTL_MS);
        let created = handshake::create_invite(&rt.identity_sk, expires_at_ms, &mut rng)?;

        let rdv_read_cap_hex = hex::encode(created.pending_invite.rdv_read_cap);
        let rdv_mailbox_id_hex = hex::encode(created.pending_invite.rdv_mailbox_id);
        let pending_invite_blob_b64 =
            seal_pending_invite(&rt.vault_key, &rdv_mailbox_id_hex, &created.pending_invite)?;

        Ok(CreateInviteResponse {
            invite_token: created.invite_token,
            rdv_read_cap_hex,
            rdv_mailbox_id_hex,
            pending_invite_blob_b64,
            expires_at_ms,
        })
    })?;

    encode_json(&resp)
}

/// Accepts an `s9://` invite token, establishes Bob's session, and returns the Accept payload.
#[wasm_bindgen]
pub fn accept_invite(invite_token: &str) -> Result<String, JsValue> {
    let resp = with_vault(|rt| {
        let mut rng = OsRng;
        let accepted = handshake::accept_invite(&rt.identity_sk, invite_token, &mut rng)?;
        let session_blob_b64 = seal_session(&rt.vault_key, &accepted.session)?;

        Ok(AcceptInviteResponse {
            session_id: accepted.session.session_id.clone(),
            session_blob_b64,
            rdv_mailbox_id_hex: hex::encode(accepted.rdv_mailbox_id),
            accept_payload_b64: STANDARD.encode(&accepted.accept_payload),
            read_cap_hex: hex::encode(accepted.session.read_cap),
            send_mailbox_id_hex: hex::encode(accepted.session.send_mailbox_id),
            peer_ik_hex: hex::encode(accepted.session.peer_ik),
            safety_digits: accepted.session.safety.digits.clone(),
            glyph_seed: accepted.session.safety.glyph_seed,
        })
    })?;

    encode_json(&resp)
}

/// Completes Alice's invite handshake upon receiving Bob's Accept payload.
#[wasm_bindgen]
pub fn complete_invite(
    rdv_mailbox_id_hex: &str,
    pending_invite_blob_b64: &str,
    accept_payload_b64: &str,
) -> Result<String, JsValue> {
    let resp = VAULT.with(|cell| {
        let guard = cell.borrow();
        let rt = guard
            .as_ref()
            .ok_or_else(|| to_js_err(CryptoError::VaultLocked))?;

        let pending =
            unseal_pending_invite(&rt.vault_key, rdv_mailbox_id_hex, pending_invite_blob_b64)
                .map_err(to_js_err)?;

        if now_ms() > pending.expires_at_ms {
            return Err(JsValue::from_str("invite expired"));
        }

        let accept_payload = STANDARD.decode(accept_payload_b64).map_err(|_| {
            to_js_err(CryptoError::InvalidFormat(
                "invalid base64 in accept_payload_b64",
            ))
        })?;

        let mut rng = OsRng;
        let completed =
            handshake::complete_invite(&pending, &accept_payload, &mut rng).map_err(to_js_err)?;
        let session_blob_b64 =
            seal_session(&rt.vault_key, &completed.session).map_err(to_js_err)?;

        Ok(CompleteInviteResponse {
            session_id: completed.session.session_id.clone(),
            session_blob_b64,
            read_cap_hex: hex::encode(completed.session.read_cap),
            send_mailbox_id_hex: hex::encode(completed.session.send_mailbox_id),
            peer_ik_hex: hex::encode(completed.session.peer_ik),
            safety_digits: completed.session.safety.digits.clone(),
            glyph_seed: completed.session.safety.glyph_seed,
        })
    })?;

    encode_json(&resp)
}

/// Encrypts a plaintext message using Double Ratchet and returns the updated sealed session blob.
#[wasm_bindgen]
pub fn encrypt_message(
    session_id: &str,
    session_blob_b64: &str,
    plaintext: &str,
) -> Result<String, JsValue> {
    let resp = with_vault(|rt| {
        let mut session = unseal_session(&rt.vault_key, session_id, session_blob_b64)?;
        let wire_bytes = session.encrypt(plaintext.as_bytes())?;
        let updated_blob = seal_session(&rt.vault_key, &session)?;

        Ok(EncryptMessageResponse {
            session_blob_b64: updated_blob,
            wire_payload_b64: STANDARD.encode(wire_bytes),
            send_mailbox_id_hex: hex::encode(session.send_mailbox_id),
            ratchet_count: session.ratchet_count,
        })
    })?;

    encode_json(&resp)
}

/// Decrypts an incoming wire message using Double Ratchet and returns the updated sealed session blob.
#[wasm_bindgen]
pub fn decrypt_message(
    session_id: &str,
    session_blob_b64: &str,
    wire_payload_b64: &str,
) -> Result<String, JsValue> {
    let resp = with_vault(|rt| {
        let mut session = unseal_session(&rt.vault_key, session_id, session_blob_b64)?;
        let wire_bytes = STANDARD
            .decode(wire_payload_b64)
            .map_err(|_| CryptoError::InvalidFormat("invalid base64 in wire_payload_b64"))?;

        let mut rng = OsRng;
        let mut pt_bytes = session.decrypt(&wire_bytes, &mut rng)?;
        let plaintext_res = std::str::from_utf8(&pt_bytes)
            .map(|s| s.to_owned())
            .map_err(|_| CryptoError::InvalidFormat("decrypted plaintext is not valid UTF-8"));
        pt_bytes.zeroize();
        let plaintext = plaintext_res?;

        let updated_blob = seal_session(&rt.vault_key, &session)?;

        Ok(DecryptMessageResponse {
            session_blob_b64: updated_blob,
            plaintext,
            ratchet_count: session.ratchet_count,
        })
    })?;

    encode_json(&resp)
}

/// Returns public metadata and safety number for a sealed session blob.
#[wasm_bindgen]
pub fn get_session_info(session_id: &str, session_blob_b64: &str) -> Result<String, JsValue> {
    let resp = with_vault(|rt| {
        let session = unseal_session(&rt.vault_key, session_id, session_blob_b64)?;
        Ok(SessionInfoResponse {
            session_id: session.session_id.clone(),
            read_cap_hex: hex::encode(session.read_cap),
            send_mailbox_id_hex: hex::encode(session.send_mailbox_id),
            peer_ik_hex: hex::encode(session.peer_ik),
            ratchet_count: session.ratchet_count,
            safety_digits: session.safety.digits.clone(),
            glyph_seed: session.safety.glyph_seed,
        })
    })?;

    encode_json(&resp)
}
