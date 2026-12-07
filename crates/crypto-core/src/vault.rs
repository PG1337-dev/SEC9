use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand_core::{CryptoRng, RngCore};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::CryptoError;

/// Argon2id parameters per SEC9 spec: m = 65536 KiB (64 MiB), t = 3, p = 1.
pub const ARGON2_M_COST_KIB: u32 = 65_536;
pub const ARGON2_T_COST: u32 = 3;
pub const ARGON2_P_COST: u32 = 1;
pub const VAULT_SALT_LEN: usize = 16;
pub const XCHACHA_NONCE_LEN: usize = 24;
const AEAD_TAG_LEN: usize = 16;

/// Symmetric master key for IndexedDB at-rest encryption.
/// Automatically zeroized when dropped.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct VaultKey([u8; 32]);

impl VaultKey {
    /// Derives a 32-byte `VaultKey` from a passphrase and 16-byte salt using Argon2id.
    pub fn derive(passphrase: &str, salt: &[u8; VAULT_SALT_LEN]) -> Result<Self, CryptoError> {
        let params = Params::new(
            ARGON2_M_COST_KIB,
            ARGON2_T_COST,
            ARGON2_P_COST,
            Some(32),
        )
        .map_err(|_| CryptoError::KdfError)?;

        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let mut key = [0u8; 32];
        argon2
            .hash_password_into(passphrase.as_bytes(), salt, &mut key)
            .map_err(|_| CryptoError::KdfError)?;

        Ok(Self(key))
    }

    #[cfg(test)]
    pub(crate) fn from_raw_for_test(raw: [u8; 32]) -> Self {
        Self(raw)
    }
}

fn build_record_aad(store_name: &str, record_key: &str) -> Vec<u8> {
    let mut aad = Vec::with_capacity(store_name.len() + 1 + record_key.len());
    aad.extend_from_slice(store_name.as_bytes());
    aad.push(b':');
    aad.extend_from_slice(record_key.as_bytes());
    aad
}

/// Encrypts an IndexedDB record with XChaCha20-Poly1305 (random 192-bit nonce)
/// bound to `AAD = store_name || ":" || record_key`.
/// Output layout: `nonce[24] || ciphertext_with_tag`.
pub fn encrypt_record(
    vault_key: &VaultKey,
    store_name: &str,
    record_key: &str,
    plaintext: &[u8],
    rng: &mut (impl CryptoRng + RngCore),
) -> Result<Vec<u8>, CryptoError> {
    let mut nonce_bytes = [0u8; XCHACHA_NONCE_LEN];
    rng.fill_bytes(&mut nonce_bytes);

    let cipher = XChaCha20Poly1305::new((&vault_key.0).into());
    let aad = build_record_aad(store_name, record_key);
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::AeadError)?;

    let mut out = Vec::with_capacity(XCHACHA_NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypts an IndexedDB record encrypted with `encrypt_record`.
pub fn decrypt_record(
    vault_key: &VaultKey,
    store_name: &str,
    record_key: &str,
    blob: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    if blob.len() < XCHACHA_NONCE_LEN + AEAD_TAG_LEN {
        return Err(CryptoError::InvalidFormat("vault ciphertext too short"));
    }

    let (nonce_bytes, ciphertext) = blob.split_at(XCHACHA_NONCE_LEN);
    let cipher = XChaCha20Poly1305::new((&vault_key.0).into());
    let aad = build_record_aad(store_name, record_key);

    cipher
        .decrypt(
            XNonce::from_slice(nonce_bytes),
            Payload {
                msg: ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::AeadError)
}
