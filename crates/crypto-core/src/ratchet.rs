use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{CryptoRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519StaticSecret};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::CryptoError;
use crate::padding;
use crate::safety::SafetyNumber;

type HmacSha256 = Hmac<Sha256>;

pub const PROTOCOL_VERSION: u8 = 0x01;
pub const DIR_ALICE_TO_BOB: u8 = 0x01;
pub const DIR_BOB_TO_ALICE: u8 = 0x02;

pub const MAX_SKIP: u32 = 100;
pub const MAX_TOTAL_SKIPPED: usize = 500;

const HEADER_LEN: usize = 1 + 1 + 32 + 4 + 4; // 42 bytes
const AEAD_TAG_LEN: usize = 16;

const INFO_DR_RK: &[u8] = b"s9-v1-dr-rk";
const INFO_DR_MK: &[u8] = b"s9-v1-dr-mk";
const INFO_INIT_BA: &[u8] = b"s9-v1-init-ba";

/// Computes X25519 Diffie-Hellman and rejects the all-zero shared secret per RFC 7748.
pub fn x25519_dh(
    secret_bytes: &[u8; 32],
    peer_public_bytes: &[u8; 32],
) -> Result<[u8; 32], CryptoError> {
    let secret = X25519StaticSecret::from(*secret_bytes);
    let peer_public = X25519PublicKey::from(*peer_public_bytes);
    let shared = secret.diffie_hellman(&peer_public);
    let out = *shared.as_bytes();

    if bool::from(out.ct_eq(&[0u8; 32])) {
        return Err(CryptoError::InvalidSharedSecret);
    }

    Ok(out)
}

/// Generates a fresh X25519 keypair `(secret_bytes, public_bytes)`.
pub fn generate_x25519_keypair(rng: &mut (impl CryptoRng + RngCore)) -> ([u8; 32], [u8; 32]) {
    let secret = X25519StaticSecret::random_from_rng(rng);
    let public = X25519PublicKey::from(&secret);
    (secret.to_bytes(), *public.as_bytes())
}

fn kdf_rk(root_key: &[u8; 32], dh_out: &[u8; 32]) -> Result<([u8; 32], [u8; 32]), CryptoError> {
    let hk = Hkdf::<Sha256>::new(Some(root_key), dh_out);
    let mut okm = [0u8; 64];
    hk.expand(INFO_DR_RK, &mut okm)
        .map_err(|_| CryptoError::KdfError)?;

    let mut new_rk = [0u8; 32];
    let mut new_ck = [0u8; 32];
    new_rk.copy_from_slice(&okm[..32]);
    new_ck.copy_from_slice(&okm[32..64]);
    okm.zeroize();

    Ok((new_rk, new_ck))
}

type ChainStep = ([u8; 32], [u8; 32], [u8; 12]);

fn kdf_ck(chain_key: &[u8; 32]) -> Result<ChainStep, CryptoError> {
    let mut mac_ck =
        <HmacSha256 as Mac>::new_from_slice(chain_key).map_err(|_| CryptoError::KdfError)?;
    mac_ck.update(&[0x02]);
    let mut next_ck = [0u8; 32];
    next_ck.copy_from_slice(&mac_ck.finalize().into_bytes());

    let mut mac_mk =
        <HmacSha256 as Mac>::new_from_slice(chain_key).map_err(|_| CryptoError::KdfError)?;
    mac_mk.update(&[0x01]);
    let mut mk_prk = [0u8; 32];
    mk_prk.copy_from_slice(&mac_mk.finalize().into_bytes());

    let hk = Hkdf::<Sha256>::from_prk(&mk_prk).map_err(|_| CryptoError::KdfError)?;
    let mut okm = [0u8; 44];
    hk.expand(INFO_DR_MK, &mut okm)
        .map_err(|_| CryptoError::KdfError)?;
    mk_prk.zeroize();

    let mut message_key = [0u8; 32];
    let mut nonce = [0u8; 12];
    message_key.copy_from_slice(&okm[..32]);
    nonce.copy_from_slice(&okm[32..44]);
    okm.zeroize();

    Ok((next_ck, message_key, nonce))
}

fn derive_initial_ba_chain(root_key: &[u8; 32]) -> Result<[u8; 32], CryptoError> {
    let hk = Hkdf::<Sha256>::from_prk(root_key).map_err(|_| CryptoError::KdfError)?;
    let mut ck = [0u8; 32];
    hk.expand(INFO_INIT_BA, &mut ck)
        .map_err(|_| CryptoError::KdfError)?;
    Ok(ck)
}

fn build_message_aad(
    version: u8,
    direction: u8,
    mailbox_id: &[u8; 32],
    dh_pub: &[u8; 32],
    pn: u32,
    n: u32,
) -> [u8; 74] {
    let mut aad = [0u8; 74];
    aad[0] = version;
    aad[1] = direction;
    aad[2..34].copy_from_slice(mailbox_id);
    aad[34..66].copy_from_slice(dh_pub);
    aad[66..70].copy_from_slice(&pn.to_be_bytes());
    aad[70..74].copy_from_slice(&n.to_be_bytes());
    aad
}

#[derive(Debug, Clone, Copy)]
struct MessageHeader {
    version: u8,
    direction: u8,
    dh_pub: [u8; 32],
    pn: u32,
    n: u32,
}

impl MessageHeader {
    fn encode(&self) -> [u8; HEADER_LEN] {
        let mut out = [0u8; HEADER_LEN];
        out[0] = self.version;
        out[1] = self.direction;
        out[2..34].copy_from_slice(&self.dh_pub);
        out[34..38].copy_from_slice(&self.pn.to_be_bytes());
        out[38..42].copy_from_slice(&self.n.to_be_bytes());
        out
    }

    fn decode(wire: &[u8]) -> Result<(Self, &[u8]), CryptoError> {
        if wire.len() < HEADER_LEN + AEAD_TAG_LEN {
            return Err(CryptoError::InvalidFormat("wire message too short"));
        }

        let version = wire[0];
        let direction = wire[1];
        let mut dh_pub = [0u8; 32];
        dh_pub.copy_from_slice(&wire[2..34]);
        let pn = u32::from_be_bytes([wire[34], wire[35], wire[36], wire[37]]);
        let n = u32::from_be_bytes([wire[38], wire[39], wire[40], wire[41]]);

        Ok((
            Self {
                version,
                direction,
                dh_pub,
                pn,
                n,
            },
            &wire[HEADER_LEN..],
        ))
    }
}

#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
struct SkippedKeyEntry {
    #[zeroize(skip)]
    dh_pub: [u8; 32],
    #[zeroize(skip)]
    n: u32,
    message_key: [u8; 32],
    nonce: [u8; 12],
}

/// Complete Double Ratchet session state for a 1-to-1 SEC9 peer.
/// All secret key material is zeroized on drop.
#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct RatchetSession {
    #[zeroize(skip)]
    pub session_id: String,
    #[zeroize(skip)]
    pub peer_ik: [u8; 32],
    #[zeroize(skip)]
    pub safety: SafetyNumber,
    #[zeroize(skip)]
    pub send_direction: u8,
    #[zeroize(skip)]
    pub recv_direction: u8,
    pub read_cap: [u8; 32],
    #[zeroize(skip)]
    pub recv_mailbox_id: [u8; 32],
    #[zeroize(skip)]
    pub send_mailbox_id: [u8; 32],

    root_key: [u8; 32],
    dh_self_sk: [u8; 32],
    #[zeroize(skip)]
    dh_self_pk: [u8; 32],
    #[zeroize(skip)]
    dh_remote_pk: Option<[u8; 32]>,
    send_chain_key: Option<[u8; 32]>,
    recv_chain_key: Option<[u8; 32]>,

    #[zeroize(skip)]
    send_count: u32,
    #[zeroize(skip)]
    recv_count: u32,
    #[zeroize(skip)]
    prev_send_count: u32,
    #[zeroize(skip)]
    pub ratchet_count: u64,

    skipped_keys: Vec<SkippedKeyEntry>,
}

impl RatchetSession {
    /// Initializes Alice's Double Ratchet session after completing the PQ-hybrid handshake.
    /// Alice generates a fresh ratchet DH keypair against `bob_ek_pk` and derives the initial
    /// receiving chain so either party can send the first message.
    #[allow(clippy::too_many_arguments)]
    pub fn init_alice(
        session_id: String,
        peer_ik: [u8; 32],
        safety: SafetyNumber,
        root_key: [u8; 32],
        read_cap_ba: [u8; 32],
        mailbox_ba: [u8; 32],
        mailbox_ab: [u8; 32],
        bob_ek_pk: [u8; 32],
        rng: &mut (impl CryptoRng + RngCore),
    ) -> Result<Self, CryptoError> {
        let init_recv_ck = derive_initial_ba_chain(&root_key)?;
        let (dh_self_sk, dh_self_pk) = generate_x25519_keypair(rng);
        let mut dh_out = x25519_dh(&dh_self_sk, &bob_ek_pk)?;
        let (new_rk, send_ck) = kdf_rk(&root_key, &dh_out)?;
        dh_out.zeroize();

        Ok(Self {
            session_id,
            peer_ik,
            safety,
            send_direction: DIR_ALICE_TO_BOB,
            recv_direction: DIR_BOB_TO_ALICE,
            read_cap: read_cap_ba,
            recv_mailbox_id: mailbox_ba,
            send_mailbox_id: mailbox_ab,
            root_key: new_rk,
            dh_self_sk,
            dh_self_pk,
            dh_remote_pk: Some(bob_ek_pk),
            send_chain_key: Some(send_ck),
            recv_chain_key: Some(init_recv_ck),
            send_count: 0,
            recv_count: 0,
            prev_send_count: 0,
            ratchet_count: 0,
            skipped_keys: Vec::new(),
        })
    }

    /// Initializes Bob's Double Ratchet session upon accepting Alice's invite.
    /// Bob holds his ephemeral `bob_ek` as initial DH keypair and an initial sending chain
    /// so he can send immediately even before Alice sends her first message.
    #[allow(clippy::too_many_arguments)]
    pub fn init_bob(
        session_id: String,
        peer_ik: [u8; 32],
        safety: SafetyNumber,
        root_key: [u8; 32],
        read_cap_ab: [u8; 32],
        mailbox_ab: [u8; 32],
        mailbox_ba: [u8; 32],
        bob_ek_sk: [u8; 32],
        bob_ek_pk: [u8; 32],
    ) -> Result<Self, CryptoError> {
        let init_send_ck = derive_initial_ba_chain(&root_key)?;

        Ok(Self {
            session_id,
            peer_ik,
            safety,
            send_direction: DIR_BOB_TO_ALICE,
            recv_direction: DIR_ALICE_TO_BOB,
            read_cap: read_cap_ab,
            recv_mailbox_id: mailbox_ab,
            send_mailbox_id: mailbox_ba,
            root_key,
            dh_self_sk: bob_ek_sk,
            dh_self_pk: bob_ek_pk,
            dh_remote_pk: None,
            send_chain_key: Some(init_send_ck),
            recv_chain_key: None,
            send_count: 0,
            recv_count: 0,
            prev_send_count: 0,
            ratchet_count: 0,
            skipped_keys: Vec::new(),
        })
    }

    /// Encrypts `plaintext` with bucket padding and advances the sending chain.
    /// Wire format: `version[1] || direction[1] || dh_pub[32] || pn_be[4] || n_be[4] || ciphertext`.
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, CryptoError> {
        let mut padded = padding::pad(plaintext)?;
        let send_ck = self
            .send_chain_key
            .ok_or(CryptoError::InvalidFormat("send chain not initialized"))?;

        let (next_ck, mut message_key, mut nonce) = kdf_ck(&send_ck)?;

        let header = MessageHeader {
            version: PROTOCOL_VERSION,
            direction: self.send_direction,
            dh_pub: self.dh_self_pk,
            pn: self.prev_send_count,
            n: self.send_count,
        };

        let aad = build_message_aad(
            header.version,
            header.direction,
            &self.send_mailbox_id,
            &header.dh_pub,
            header.pn,
            header.n,
        );

        let cipher = ChaCha20Poly1305::new((&message_key).into());
        let ciphertext_res = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &padded,
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::AeadError);

        padded.zeroize();
        message_key.zeroize();
        nonce.zeroize();

        let ciphertext = ciphertext_res?;

        self.send_chain_key = Some(next_ck);
        self.send_count = self
            .send_count
            .checked_add(1)
            .ok_or(CryptoError::MaxSkipExceeded)?;
        self.ratchet_count += 1;

        let mut wire = Vec::with_capacity(HEADER_LEN + ciphertext.len());
        wire.extend_from_slice(&header.encode());
        wire.extend_from_slice(&ciphertext);
        Ok(wire)
    }

    /// Decrypts a wire message, handling out-of-order delivery, DH ratchets, replay rejection,
    /// reflection rejection, and `MAX_SKIP` / `MAX_TOTAL_SKIPPED` bounds.
    /// Session state is only committed after AEAD authentication and unpadding succeed.
    pub fn decrypt(
        &mut self,
        wire: &[u8],
        rng: &mut (impl CryptoRng + RngCore),
    ) -> Result<Vec<u8>, CryptoError> {
        let (header, ciphertext) = MessageHeader::decode(wire)?;

        if header.version != PROTOCOL_VERSION {
            return Err(CryptoError::InvalidFormat("unsupported protocol version"));
        }
        if header.direction != self.recv_direction {
            return Err(CryptoError::DirectionMismatch);
        }

        let aad = build_message_aad(
            header.version,
            header.direction,
            &self.recv_mailbox_id,
            &header.dh_pub,
            header.pn,
            header.n,
        );

        // 1. Check skipped message keys first (out-of-order delivery).
        if let Some(idx) = self
            .skipped_keys
            .iter()
            .position(|entry| entry.dh_pub == header.dh_pub && entry.n == header.n)
        {
            let entry = &self.skipped_keys[idx];
            let plaintext = decrypt_and_unpad(&entry.message_key, &entry.nonce, ciphertext, &aad)?;
            self.skipped_keys.remove(idx);
            self.ratchet_count += 1;
            return Ok(plaintext);
        }

        // 2. Work on a cloned state so tampered/replayed frames never corrupt session state.
        let mut next = self.clone();

        if next.dh_remote_pk != Some(header.dh_pub) {
            next.skip_message_keys(header.pn)?;
            next.dh_ratchet(header.dh_pub, rng)?;
        }

        if header.n < next.recv_count {
            return Err(CryptoError::ReplayOrOutOfOrder);
        }

        next.skip_message_keys(header.n)?;

        let recv_ck = next
            .recv_chain_key
            .ok_or(CryptoError::InvalidFormat("recv chain not initialized"))?;
        let (next_ck, mut message_key, mut nonce) = kdf_ck(&recv_ck)?;
        next.recv_chain_key = Some(next_ck);
        next.recv_count = next
            .recv_count
            .checked_add(1)
            .ok_or(CryptoError::MaxSkipExceeded)?;

        let result = decrypt_and_unpad(&message_key, &nonce, ciphertext, &aad);
        message_key.zeroize();
        nonce.zeroize();

        let plaintext = result?;
        next.ratchet_count += 1;
        *self = next;
        Ok(plaintext)
    }

    fn skip_message_keys(&mut self, until: u32) -> Result<(), CryptoError> {
        let Some(mut ck) = self.recv_chain_key else {
            return Ok(());
        };
        if until <= self.recv_count {
            return Ok(());
        }

        let to_skip = until - self.recv_count;
        if to_skip > MAX_SKIP {
            return Err(CryptoError::MaxSkipExceeded);
        }

        let remote_dh = self
            .dh_remote_pk
            .ok_or(CryptoError::InvalidFormat("missing remote DH key"))?;

        while self.recv_count < until {
            let (next_ck, message_key, nonce) = kdf_ck(&ck)?;
            ck = next_ck;

            if self.skipped_keys.len() >= MAX_TOTAL_SKIPPED {
                self.skipped_keys.remove(0);
            }
            self.skipped_keys.push(SkippedKeyEntry {
                dh_pub: remote_dh,
                n: self.recv_count,
                message_key,
                nonce,
            });
            self.recv_count += 1;
        }

        self.recv_chain_key = Some(ck);
        Ok(())
    }

    fn dh_ratchet(
        &mut self,
        new_remote_pk: [u8; 32],
        rng: &mut (impl CryptoRng + RngCore),
    ) -> Result<(), CryptoError> {
        self.prev_send_count = self.send_count;
        self.send_count = 0;
        self.recv_count = 0;
        self.dh_remote_pk = Some(new_remote_pk);

        let mut dh_recv = x25519_dh(&self.dh_self_sk, &new_remote_pk)?;
        let (mut rk1, recv_ck) = kdf_rk(&self.root_key, &dh_recv)?;
        dh_recv.zeroize();

        let (new_dh_sk, new_dh_pk) = generate_x25519_keypair(rng);
        let mut dh_send = x25519_dh(&new_dh_sk, &new_remote_pk)?;
        let rk2_res = kdf_rk(&rk1, &dh_send);
        rk1.zeroize();
        dh_send.zeroize();
        let (rk2, send_ck) = rk2_res?;

        self.root_key = rk2;
        self.recv_chain_key = Some(recv_ck);
        self.send_chain_key = Some(send_ck);
        self.dh_self_sk = new_dh_sk;
        self.dh_self_pk = new_dh_pk;
        Ok(())
    }
}

fn decrypt_and_unpad(
    message_key: &[u8; 32],
    nonce: &[u8; 12],
    ciphertext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>, CryptoError> {
    let cipher = ChaCha20Poly1305::new(message_key.into());
    let mut padded = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| CryptoError::AeadError)?;
    let res = padding::unpad(&padded);
    padded.zeroize();
    res
}
