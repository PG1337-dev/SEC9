use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use ml_kem::kem::{Decapsulate, DecapsulationKey, Encapsulate, EncapsulationKey};
use ml_kem::{Ciphertext, Encoded, EncodedSizeUser, KemCore, MlKem768, MlKem768Params};
use rand_core::{CryptoRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::CryptoError;
use crate::ratchet::{generate_x25519_keypair, x25519_dh, RatchetSession, PROTOCOL_VERSION};
use crate::safety::SafetyNumber;

type HmacSha256 = Hmac<Sha256>;

pub const INVITE_PREFIX: &str = "s9://";

const INVITE_DOMAIN: &[u8] = b"s9-v1-invite";
const ACCEPT_DOMAIN: &[u8] = b"s9-v1-accept";
const INFO_ROOT: &[u8] = b"s9-v1-root";
const INFO_KC: &[u8] = b"s9-v1-kc";
const INFO_CAP_AB: &[u8] = b"s9-v1-cap-ab";
const INFO_CAP_BA: &[u8] = b"s9-v1-cap-ba";
const INFO_SAS: &[u8] = b"s9-v1-sas";
const KC_BOB_LABEL: &[u8] = b"bob-kc";

pub const MLKEM_PK_LEN: usize = 1184;
pub const MLKEM_DK_LEN: usize = 2400;
pub const MLKEM_CT_LEN: usize = 1088;

const INVITE_WIRE_LEN: usize = 1 + 32 + 32 + 32 + MLKEM_PK_LEN + 64; // 1345 bytes
const ACCEPT_WIRE_LEN: usize = 1 + 32 + 32 + MLKEM_CT_LEN + 64 + 32; // 1249 bytes

/// Computes `mailbox_id = SHA256(read_cap)`.
pub fn derive_mailbox_id(read_cap: &[u8; 32]) -> [u8; 32] {
    let digest = Sha256::digest(read_cap);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Ephemeral invite state stored encrypted in Alice's vault until Bob accepts.
/// Automatically zeroized on drop.
#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct PendingInvite {
    pub rdv_read_cap: [u8; 32],
    #[zeroize(skip)]
    pub rdv_mailbox_id: [u8; 32],
    alice_ek_sk: [u8; 32],
    alice_mlkem_dk: Vec<u8>,
    #[zeroize(skip)]
    h_invite: [u8; 32],
    #[zeroize(skip)]
    pub expires_at_ms: u64,
}

/// Output of `create_invite`.
pub struct CreatedInvite {
    pub invite_token: String,
    pub pending_invite: PendingInvite,
}

/// Output of `accept_invite`.
pub struct AcceptedInvite {
    pub session: RatchetSession,
    pub rdv_mailbox_id: [u8; 32],
    pub accept_payload: Vec<u8>,
    #[cfg(test)]
    pub root_key: [u8; 32],
}

/// Output of `complete_invite`.
pub struct CompletedInvite {
    pub session: RatchetSession,
    #[cfg(test)]
    pub root_key: [u8; 32],
}

#[derive(Zeroize, ZeroizeOnDrop)]
struct DerivedHandshakeKeys {
    root_key: [u8; 32],
    kc_key: [u8; 32],
    read_cap_ab: [u8; 32],
    read_cap_ba: [u8; 32],
    #[zeroize(skip)]
    mailbox_ab: [u8; 32],
    #[zeroize(skip)]
    mailbox_ba: [u8; 32],
    #[zeroize(skip)]
    safety: SafetyNumber,
}

fn hash_t_invite(
    rdv_mailbox_id: &[u8; 32],
    alice_ik: &[u8; 32],
    alice_ek: &[u8; 32],
    alice_mlkem_pk: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(INVITE_DOMAIN);
    hasher.update([PROTOCOL_VERSION]);
    hasher.update(rdv_mailbox_id);
    hasher.update(alice_ik);
    hasher.update(alice_ek);
    hasher.update(alice_mlkem_pk);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn hash_t_full(
    h_invite: &[u8; 32],
    bob_ik: &[u8; 32],
    bob_ek: &[u8; 32],
    ct_mlkem: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(ACCEPT_DOMAIN);
    hasher.update(h_invite);
    hasher.update(bob_ik);
    hasher.update(bob_ek);
    hasher.update(ct_mlkem);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn derive_handshake_keys(
    h_full: &[u8; 32],
    ss_x25519: &[u8; 32],
    ss_mlkem: &[u8; 32],
) -> Result<DerivedHandshakeKeys, CryptoError> {
    let mut ikm = [0u8; 64];
    ikm[..32].copy_from_slice(ss_x25519);
    ikm[32..64].copy_from_slice(ss_mlkem);

    let hk = Hkdf::<Sha256>::new(Some(h_full), &ikm);
    ikm.zeroize();

    let mut root_key = [0u8; 32];
    let mut kc_key = [0u8; 32];
    let mut read_cap_ab = [0u8; 32];
    let mut read_cap_ba = [0u8; 32];
    let mut sas_bytes = [0u8; 32];

    hk.expand(INFO_ROOT, &mut root_key)
        .map_err(|_| CryptoError::KdfError)?;
    hk.expand(INFO_KC, &mut kc_key)
        .map_err(|_| CryptoError::KdfError)?;
    hk.expand(INFO_CAP_AB, &mut read_cap_ab)
        .map_err(|_| CryptoError::KdfError)?;
    hk.expand(INFO_CAP_BA, &mut read_cap_ba)
        .map_err(|_| CryptoError::KdfError)?;
    hk.expand(INFO_SAS, &mut sas_bytes)
        .map_err(|_| CryptoError::KdfError)?;

    let mailbox_ab = derive_mailbox_id(&read_cap_ab);
    let mailbox_ba = derive_mailbox_id(&read_cap_ba);
    let safety = SafetyNumber::from_sas_bytes(&sas_bytes);
    sas_bytes.zeroize();

    Ok(DerivedHandshakeKeys {
        root_key,
        kc_key,
        read_cap_ab,
        read_cap_ba,
        mailbox_ab,
        mailbox_ba,
        safety,
    })
}

fn compute_kc_bob(kc_key: &[u8; 32], h_full: &[u8; 32]) -> Result<[u8; 32], CryptoError> {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(kc_key).map_err(|_| CryptoError::KdfError)?;
    mac.update(KC_BOB_LABEL);
    mac.update(h_full);
    let mut out = [0u8; 32];
    out.copy_from_slice(&mac.finalize().into_bytes());
    Ok(out)
}

fn verify_kc_bob(
    kc_key: &[u8; 32],
    h_full: &[u8; 32],
    kc_bob: &[u8; 32],
) -> Result<(), CryptoError> {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(kc_key).map_err(|_| CryptoError::KdfError)?;
    mac.update(KC_BOB_LABEL);
    mac.update(h_full);
    mac.verify_slice(kc_bob)
        .map_err(|_| CryptoError::KeyConfirmationFailed)
}

fn derive_session_id(h_full: &[u8; 32], mailbox_ab: &[u8; 32], mailbox_ba: &[u8; 32]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"s9-v1-session-id");
    hasher.update(h_full);
    hasher.update(mailbox_ab);
    hasher.update(mailbox_ba);
    let digest = hasher.finalize();
    hex::encode(&digest[..16])
}

/// Step 1 (Alice): Creates a 1-step PQ-hybrid invite token `s9://<base64url>`
/// and returns the ephemeral `PendingInvite` state.
pub fn create_invite(
    alice_ik_sk: &SigningKey,
    expires_at_ms: u64,
    rng: &mut (impl CryptoRng + RngCore),
) -> Result<CreatedInvite, CryptoError> {
    let mut rdv_read_cap = [0u8; 32];
    rng.fill_bytes(&mut rdv_read_cap);
    let rdv_mailbox_id = derive_mailbox_id(&rdv_read_cap);

    let (alice_ek_sk, alice_ek_pk) = generate_x25519_keypair(rng);
    let (mlkem_dk, mlkem_ek) = MlKem768::generate(rng);

    let alice_mlkem_pk = mlkem_ek.as_bytes();
    let alice_mlkem_dk = mlkem_dk.as_bytes();
    if alice_mlkem_pk.len() != MLKEM_PK_LEN || alice_mlkem_dk.len() != MLKEM_DK_LEN {
        return Err(CryptoError::InvalidLength {
            expected: MLKEM_PK_LEN,
            actual: alice_mlkem_pk.len(),
        });
    }

    let alice_ik_pk = alice_ik_sk.verifying_key().to_bytes();
    let h_invite = hash_t_invite(
        &rdv_mailbox_id,
        &alice_ik_pk,
        &alice_ek_pk,
        alice_mlkem_pk.as_slice(),
    );

    let alice_sig = alice_ik_sk.sign(&h_invite).to_bytes();

    // Canonical wire invite: version[1] || rdv_mailbox_id[32] || alice_ik[32] || alice_ek[32] || mlkem_pk[1184] || sig[64]
    let mut wire = Vec::with_capacity(INVITE_WIRE_LEN);
    wire.push(PROTOCOL_VERSION);
    wire.extend_from_slice(&rdv_mailbox_id);
    wire.extend_from_slice(&alice_ik_pk);
    wire.extend_from_slice(&alice_ek_pk);
    wire.extend_from_slice(alice_mlkem_pk.as_slice());
    wire.extend_from_slice(&alice_sig);

    let invite_token = format!("{}{}", INVITE_PREFIX, URL_SAFE_NO_PAD.encode(&wire));

    let pending_invite = PendingInvite {
        rdv_read_cap,
        rdv_mailbox_id,
        alice_ek_sk,
        alice_mlkem_dk: alice_mlkem_dk.as_slice().to_vec(),
        h_invite,
        expires_at_ms,
    };

    Ok(CreatedInvite {
        invite_token,
        pending_invite,
    })
}

/// Step 2 (Bob): Parses and strictly verifies Alice's invite token, performs X25519 + ML-KEM-768
/// encapsulation, derives session keys, and returns Bob's initialized `RatchetSession` and
/// the canonical binary `accept_payload` to publish to `rdv_mailbox_id`.
pub fn accept_invite(
    bob_ik_sk: &SigningKey,
    invite_token: &str,
    rng: &mut (impl CryptoRng + RngCore),
) -> Result<AcceptedInvite, CryptoError> {
    let trimmed = invite_token.trim();
    let encoded = trimmed
        .strip_prefix(INVITE_PREFIX)
        .ok_or(CryptoError::InvalidFormat("invite must start with s9://"))?;

    let raw = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| CryptoError::InvalidFormat("invalid base64url in invite"))?;

    if raw.len() != INVITE_WIRE_LEN {
        return Err(CryptoError::InvalidLength {
            expected: INVITE_WIRE_LEN,
            actual: raw.len(),
        });
    }

    if raw[0] != PROTOCOL_VERSION {
        return Err(CryptoError::InvalidFormat("unsupported invite version"));
    }

    let mut rdv_mailbox_id = [0u8; 32];
    rdv_mailbox_id.copy_from_slice(&raw[1..33]);

    let mut alice_ik = [0u8; 32];
    alice_ik.copy_from_slice(&raw[33..65]);

    let mut alice_ek = [0u8; 32];
    alice_ek.copy_from_slice(&raw[65..97]);

    let alice_mlkem_pk_slice = &raw[97..97 + MLKEM_PK_LEN];
    let sig_slice = &raw[97 + MLKEM_PK_LEN..INVITE_WIRE_LEN];

    let h_invite = hash_t_invite(&rdv_mailbox_id, &alice_ik, &alice_ek, alice_mlkem_pk_slice);

    let alice_vk =
        VerifyingKey::from_bytes(&alice_ik).map_err(|_| CryptoError::InvalidSignature)?;
    let alice_sig = Signature::from_slice(sig_slice).map_err(|_| CryptoError::InvalidSignature)?;
    alice_vk
        .verify_strict(&h_invite, &alice_sig)
        .map_err(|_| CryptoError::InvalidSignature)?;

    // Hybrid KEM: X25519 + ML-KEM-768
    let (bob_ek_sk, bob_ek_pk) = generate_x25519_keypair(rng);
    let mut ss_x25519 = x25519_dh(&bob_ek_sk, &alice_ek)?;

    let ek_encoded = Encoded::<EncapsulationKey<MlKem768Params>>::try_from(alice_mlkem_pk_slice)
        .map_err(|_| CryptoError::InvalidFormat("invalid ML-KEM encapsulation key"))?;
    let mlkem_ek = EncapsulationKey::<MlKem768Params>::from_bytes(&ek_encoded);
    let (ct_mlkem, ss_mlkem_arr) = mlkem_ek
        .encapsulate(rng)
        .map_err(|_| CryptoError::KdfError)?;

    let mut ss_mlkem = [0u8; 32];
    ss_mlkem.copy_from_slice(ss_mlkem_arr.as_slice());

    let bob_ik_pk = bob_ik_sk.verifying_key().to_bytes();
    let h_full = hash_t_full(&h_invite, &bob_ik_pk, &bob_ek_pk, ct_mlkem.as_slice());

    let keys = derive_handshake_keys(&h_full, &ss_x25519, &ss_mlkem)?;
    ss_x25519.zeroize();
    ss_mlkem.zeroize();

    let bob_sig = bob_ik_sk.sign(&h_full).to_bytes();
    let kc_bob = compute_kc_bob(&keys.kc_key, &h_full)?;

    // Canonical Accept payload: version[1] || bob_ik[32] || bob_ek[32] || ct_mlkem[1088] || bob_sig[64] || kc_bob[32]
    let mut accept_payload = Vec::with_capacity(ACCEPT_WIRE_LEN);
    accept_payload.push(PROTOCOL_VERSION);
    accept_payload.extend_from_slice(&bob_ik_pk);
    accept_payload.extend_from_slice(&bob_ek_pk);
    accept_payload.extend_from_slice(ct_mlkem.as_slice());
    accept_payload.extend_from_slice(&bob_sig);
    accept_payload.extend_from_slice(&kc_bob);

    let session_id = derive_session_id(&h_full, &keys.mailbox_ab, &keys.mailbox_ba);
    let session = RatchetSession::init_bob(
        session_id,
        alice_ik,
        keys.safety.clone(),
        keys.root_key,
        keys.read_cap_ab,
        keys.mailbox_ab,
        keys.mailbox_ba,
        bob_ek_sk,
        bob_ek_pk,
    )?;

    Ok(AcceptedInvite {
        session,
        rdv_mailbox_id,
        accept_payload,
        #[cfg(test)]
        root_key: keys.root_key,
    })
}

/// Step 3 (Alice): Processes Bob's `accept_payload`, strictly verifies `bob_sig`,
/// decapsulates ML-KEM-768, verifies `kc_bob` in constant time, and initializes
/// Alice's `RatchetSession`.
pub fn complete_invite(
    pending: &PendingInvite,
    accept_payload: &[u8],
    rng: &mut (impl CryptoRng + RngCore),
) -> Result<CompletedInvite, CryptoError> {
    if accept_payload.len() != ACCEPT_WIRE_LEN {
        return Err(CryptoError::InvalidLength {
            expected: ACCEPT_WIRE_LEN,
            actual: accept_payload.len(),
        });
    }

    if accept_payload[0] != PROTOCOL_VERSION {
        return Err(CryptoError::InvalidFormat("unsupported accept version"));
    }

    let mut bob_ik = [0u8; 32];
    bob_ik.copy_from_slice(&accept_payload[1..33]);

    let mut bob_ek = [0u8; 32];
    bob_ek.copy_from_slice(&accept_payload[33..65]);

    let ct_slice = &accept_payload[65..65 + MLKEM_CT_LEN];
    let sig_slice = &accept_payload[65 + MLKEM_CT_LEN..65 + MLKEM_CT_LEN + 64];

    let mut kc_bob = [0u8; 32];
    kc_bob.copy_from_slice(&accept_payload[65 + MLKEM_CT_LEN + 64..ACCEPT_WIRE_LEN]);

    let h_full = hash_t_full(&pending.h_invite, &bob_ik, &bob_ek, ct_slice);

    let bob_vk = VerifyingKey::from_bytes(&bob_ik).map_err(|_| CryptoError::InvalidSignature)?;
    let bob_sig = Signature::from_slice(sig_slice).map_err(|_| CryptoError::InvalidSignature)?;
    bob_vk
        .verify_strict(&h_full, &bob_sig)
        .map_err(|_| CryptoError::InvalidSignature)?;

    // Hybrid KEM decapsulation: X25519 + ML-KEM-768
    let mut ss_x25519 = x25519_dh(&pending.alice_ek_sk, &bob_ek)?;

    let dk_encoded =
        Encoded::<DecapsulationKey<MlKem768Params>>::try_from(pending.alice_mlkem_dk.as_slice())
            .map_err(|_| CryptoError::InvalidFormat("invalid ML-KEM decapsulation key"))?;
    let mlkem_dk = DecapsulationKey::<MlKem768Params>::from_bytes(&dk_encoded);
    let ct_mlkem = Ciphertext::<MlKem768>::try_from(ct_slice)
        .map_err(|_| CryptoError::InvalidFormat("invalid ML-KEM ciphertext"))?;
    let ss_mlkem_arr = mlkem_dk
        .decapsulate(&ct_mlkem)
        .map_err(|_| CryptoError::KdfError)?;

    let mut ss_mlkem = [0u8; 32];
    ss_mlkem.copy_from_slice(ss_mlkem_arr.as_slice());

    let keys = derive_handshake_keys(&h_full, &ss_x25519, &ss_mlkem)?;
    ss_x25519.zeroize();
    ss_mlkem.zeroize();

    // Constant-time key confirmation check
    verify_kc_bob(&keys.kc_key, &h_full, &kc_bob)?;

    let session_id = derive_session_id(&h_full, &keys.mailbox_ab, &keys.mailbox_ba);
    let session = RatchetSession::init_alice(
        session_id,
        bob_ik,
        keys.safety.clone(),
        keys.root_key,
        keys.read_cap_ba,
        keys.mailbox_ba,
        keys.mailbox_ab,
        bob_ek,
        rng,
    )?;

    Ok(CompletedInvite {
        session,
        #[cfg(test)]
        root_key: keys.root_key,
    })
}
