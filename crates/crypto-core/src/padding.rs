use crate::error::CryptoError;

/// Bucket sizes (in bytes) for message length obfuscation.
pub const BUCKETS: [usize; 3] = [256, 1024, 4096];

/// Maximum plaintext length that fits into the largest bucket (4096 - 2-byte BE length prefix).
pub const MAX_PLAINTEXT_LEN: usize = 4096 - 2;

/// Pads `plaintext` with a 2-byte big-endian length prefix and trailing zero bytes
/// to the smallest bucket in `[256, 1024, 4096]`.
pub fn pad(plaintext: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if plaintext.len() > MAX_PLAINTEXT_LEN {
        return Err(CryptoError::MessageTooLarge);
    }

    let needed = plaintext.len() + 2;
    let bucket = BUCKETS
        .iter()
        .copied()
        .find(|&b| b >= needed)
        .ok_or(CryptoError::MessageTooLarge)?;

    let mut out = vec![0u8; bucket];
    let len_bytes = (plaintext.len() as u16).to_be_bytes();
    out[0] = len_bytes[0];
    out[1] = len_bytes[1];
    out[2..2 + plaintext.len()].copy_from_slice(plaintext);
    Ok(out)
}

/// Removes bucket padding and validates canonical zero-byte trailing padding.
pub fn unpad(padded: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if !BUCKETS.contains(&padded.len()) {
        return Err(CryptoError::InvalidPadding);
    }

    let len = u16::from_be_bytes([padded[0], padded[1]]) as usize;
    if 2 + len > padded.len() {
        return Err(CryptoError::InvalidPadding);
    }

    // Verify all trailing padding bytes are zero.
    if padded[2 + len..].iter().any(|&b| b != 0) {
        return Err(CryptoError::InvalidPadding);
    }

    Ok(padded[2..2 + len].to_vec())
}
