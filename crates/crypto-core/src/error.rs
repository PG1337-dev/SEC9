use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("invalid format: {0}")]
    InvalidFormat(&'static str),

    #[error("invalid length: expected {expected}, got {actual}")]
    InvalidLength { expected: usize, actual: usize },

    #[error("signature verification failed")]
    InvalidSignature,

    #[error("invalid shared secret (all-zero X25519 output)")]
    InvalidSharedSecret,

    #[error("key confirmation failed")]
    KeyConfirmationFailed,

    #[error("AEAD encryption or decryption failed")]
    AeadError,

    #[error("invalid padding")]
    InvalidPadding,

    #[error("plaintext exceeds maximum padded bucket size")]
    MessageTooLarge,

    #[error("replay or out-of-order message rejected")]
    ReplayOrOutOfOrder,

    #[error("skipped message limit exceeded")]
    MaxSkipExceeded,

    #[error("message direction mismatch (possible reflection attack)")]
    DirectionMismatch,

    #[error("KDF error")]
    KdfError,

    #[error("vault is locked")]
    VaultLocked,

    #[error("serialization error: {0}")]
    SerializationError(String),
}
