use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use rand_core::{CryptoRng, RngCore};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::CryptoError;

/// Argon2id parameters per SEC9 spec: m = 65536 KiB (64 MiB), t = 3, p = 1.
pub const ARGON2_M_COST_KIB: u32 = 65_536;
pub const ARGON2_T_COST: u32 = 3;
pub const ARGON2_P_COST: u32 = 1;
pub const VAULT_SALT_LEN: usize = 16;
pub const PRF_SECRET_LEN: usize = 32;
pub const PRF_SALT_LEN: usize = 32;
pub const XCHACHA_NONCE_LEN: usize = 24;
const AEAD_TAG_LEN: usize = 16;
const BIO_WRAP_HKDF_INFO: &[u8] = b"SEC9-BIOMETRIC-KEK-v1";
const BIO_WRAP_AAD_PREFIX: &str = "vault:bio_wrap:v1:";

/// Symmetric master key for IndexedDB at-rest encryption.
/// Automatically zeroized when dropped.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct VaultKey([u8; 32]);

impl VaultKey {
    /// Derives a 32-byte `VaultKey` from a passphrase and 16-byte salt using Argon2id.
    pub fn derive(passphrase: &str, salt: &[u8; VAULT_SALT_LEN]) -> Result<Self, CryptoError> {
        let params = Params::new(ARGON2_M_COST_KIB, ARGON2_T_COST, ARGON2_P_COST, Some(32))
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

fn derive_biometric_kek(prf_secret: &[u8], prf_salt: &[u8]) -> Result<VaultKey, CryptoError> {
    if prf_secret.len() != PRF_SECRET_LEN {
        return Err(CryptoError::InvalidLength {
            expected: PRF_SECRET_LEN,
            actual: prf_secret.len(),
        });
    }
    if prf_salt.len() != PRF_SALT_LEN {
        return Err(CryptoError::InvalidLength {
            expected: PRF_SALT_LEN,
            actual: prf_salt.len(),
        });
    }
    if bool::from(prf_secret.ct_eq(&[0u8; PRF_SECRET_LEN])) {
        return Err(CryptoError::InvalidFormat("all-zero WebAuthn PRF secret"));
    }

    let hk = Hkdf::<Sha256>::new(Some(prf_salt), prf_secret);
    let mut kek = [0u8; 32];
    hk.expand(BIO_WRAP_HKDF_INFO, &mut kek)
        .map_err(|_| CryptoError::KdfError)?;
    Ok(VaultKey(kek))
}

fn build_bio_wrap_aad(credential_id_b64: &str) -> Result<Vec<u8>, CryptoError> {
    let trimmed = credential_id_b64.trim();
    if trimmed.is_empty() {
        return Err(CryptoError::InvalidFormat(
            "credential_id_b64 must not be empty",
        ));
    }
    let mut aad = Vec::with_capacity(BIO_WRAP_AAD_PREFIX.len() + trimmed.len());
    aad.extend_from_slice(BIO_WRAP_AAD_PREFIX.as_bytes());
    aad.extend_from_slice(trimmed.as_bytes());
    Ok(aad)
}

/// Wraps an active `VaultKey` (DEK) with a KEK derived from WebAuthn PRF output.
/// Output layout: `nonce[24] || ciphertext_with_tag[48]`.
pub fn wrap_vault_key_with_prf(
    vault_key: &VaultKey,
    prf_secret: &[u8],
    prf_salt: &[u8],
    credential_id_b64: &str,
    rng: &mut (impl CryptoRng + RngCore),
) -> Result<Vec<u8>, CryptoError> {
    let bio_kek = derive_biometric_kek(prf_secret, prf_salt)?;
    let aad = build_bio_wrap_aad(credential_id_b64)?;

    let mut nonce_bytes = [0u8; XCHACHA_NONCE_LEN];
    rng.fill_bytes(&mut nonce_bytes);

    let cipher = XChaCha20Poly1305::new((&bio_kek.0).into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &vault_key.0,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::AeadError)?;

    let mut out = Vec::with_capacity(XCHACHA_NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Unwraps a `VaultKey` (DEK) previously wrapped with `wrap_vault_key_with_prf`.
pub fn unwrap_vault_key_with_prf(
    wrapped_blob: &[u8],
    prf_secret: &[u8],
    prf_salt: &[u8],
    credential_id_b64: &str,
) -> Result<VaultKey, CryptoError> {
    let expected_len = XCHACHA_NONCE_LEN + 32 + AEAD_TAG_LEN;
    if wrapped_blob.len() != expected_len {
        return Err(CryptoError::InvalidLength {
            expected: expected_len,
            actual: wrapped_blob.len(),
        });
    }

    let bio_kek = derive_biometric_kek(prf_secret, prf_salt)?;
    let aad = build_bio_wrap_aad(credential_id_b64)?;
    let (nonce_bytes, ciphertext) = wrapped_blob.split_at(XCHACHA_NONCE_LEN);

    let cipher = XChaCha20Poly1305::new((&bio_kek.0).into());
    let mut plaintext = cipher
        .decrypt(
            XNonce::from_slice(nonce_bytes),
            Payload {
                msg: ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::AeadError)?;

    if plaintext.len() != 32 {
        plaintext.zeroize();
        return Err(CryptoError::InvalidLength {
            expected: 32,
            actual: plaintext.len(),
        });
    }

    let mut raw = [0u8; 32];
    raw.copy_from_slice(&plaintext);
    plaintext.zeroize();
    Ok(VaultKey(raw))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand_core::OsRng;

    #[test]
    fn biometric_prf_wrap_unwrap_roundtrip() {
        let mut rng = OsRng;
        let mut raw_key = [0u8; 32];
        rng.fill_bytes(&mut raw_key);
        let original = VaultKey::from_raw_for_test(raw_key);

        let mut prf_secret = [0u8; PRF_SECRET_LEN];
        let mut prf_salt = [0u8; PRF_SALT_LEN];
        rng.fill_bytes(&mut prf_secret);
        rng.fill_bytes(&mut prf_salt);
        let cred_id = "Y3JlZF9pZF90ZXN0";

        let wrapped =
            wrap_vault_key_with_prf(&original, &prf_secret, &prf_salt, cred_id, &mut rng).unwrap();
        let unwrapped =
            unwrap_vault_key_with_prf(&wrapped, &prf_secret, &prf_salt, cred_id).unwrap();

        assert_eq!(original.0, unwrapped.0);

        // Wrong credential_id AAD fails
        assert!(unwrap_vault_key_with_prf(&wrapped, &prf_secret, &prf_salt, "other_cred").is_err());

        // Wrong PRF salt fails
        let mut bad_salt = prf_salt;
        bad_salt[0] ^= 0xff;
        assert!(unwrap_vault_key_with_prf(&wrapped, &prf_secret, &bad_salt, cred_id).is_err());

        // Wrong PRF secret fails
        let mut bad_secret = prf_secret;
        bad_secret[0] ^= 0xff;
        assert!(unwrap_vault_key_with_prf(&wrapped, &bad_secret, &prf_salt, cred_id).is_err());

        // All-zero PRF secret rejected
        let zero_secret = [0u8; PRF_SECRET_LEN];
        assert!(
            wrap_vault_key_with_prf(&original, &zero_secret, &prf_salt, cred_id, &mut rng).is_err()
        );
        assert!(unwrap_vault_key_with_prf(&wrapped, &zero_secret, &prf_salt, cred_id).is_err());
    }
}
