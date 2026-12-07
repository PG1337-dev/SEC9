use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 60-digit Safety Number (12 groups of 5 digits) + deterministic 5x5 glyph seed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SafetyNumber {
    pub digits: [String; 12],
    pub glyph_seed: u32,
}

impl SafetyNumber {
    /// Deterministically derives 12 five-digit blocks and a `u32` glyph seed from `sas_bytes`.
    pub fn from_sas_bytes(sas_bytes: &[u8; 32]) -> Self {
        // Expand 32-byte SAS material into 64 bytes using domain-separated SHA-256 counter blocks.
        let mut expanded = [0u8; 64];
        for block_idx in 0u8..2u8 {
            let mut hasher = Sha256::new();
            hasher.update(b"s9-v1-sas-expand");
            hasher.update(sas_bytes);
            hasher.update([block_idx]);
            let digest = hasher.finalize();
            let offset = (block_idx as usize) * 32;
            expanded[offset..offset + 32].copy_from_slice(&digest);
        }

        let digits: [String; 12] = std::array::from_fn(|i| {
            let off = i * 4;
            let raw = u32::from_be_bytes([
                expanded[off],
                expanded[off + 1],
                expanded[off + 2],
                expanded[off + 3],
            ]);
            format!("{:05}", raw % 100_000)
        });

        let glyph_seed = u32::from_be_bytes([
            expanded[48],
            expanded[49],
            expanded[50],
            expanded[51],
        ]);

        Self { digits, glyph_seed }
    }
}
