pub mod error;
pub mod handshake;
pub mod padding;
pub mod ratchet;
pub mod safety;
pub mod vault;

pub use error::CryptoError;
pub use handshake::{
    accept_invite, complete_invite, create_invite, derive_mailbox_id, AcceptedInvite,
    CompletedInvite, CreatedInvite, PendingInvite,
};
pub use ratchet::RatchetSession;
pub use safety::SafetyNumber;
pub use vault::VaultKey;

#[cfg(test)]
mod tests {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    use ed25519_dalek::SigningKey;
    use rand_core::OsRng;

    use crate::error::CryptoError;
    use crate::handshake::{
        accept_invite, complete_invite, create_invite, derive_mailbox_id, INVITE_PREFIX,
    };
    use crate::padding::{pad, unpad, MAX_PLAINTEXT_LEN};
    use crate::ratchet::{RatchetSession, MAX_SKIP};
    use crate::vault::{decrypt_record, encrypt_record, VaultKey};

    fn setup_pair() -> (RatchetSession, RatchetSession) {
        let mut rng = OsRng;
        let alice_sk = SigningKey::generate(&mut rng);
        let bob_sk = SigningKey::generate(&mut rng);

        let created = create_invite(&alice_sk, 1_700_000_000_000, &mut rng).unwrap();
        let accepted = accept_invite(&bob_sk, &created.invite_token, &mut rng).unwrap();
        let completed =
            complete_invite(&created.pending_invite, &accepted.accept_payload, &mut rng).unwrap();

        assert_eq!(accepted.root_key, completed.root_key);
        assert_eq!(accepted.session.session_id, completed.session.session_id);
        assert_eq!(accepted.session.safety, completed.session.safety);
        assert_eq!(accepted.session.safety.digits.len(), 12);
        for block in &accepted.session.safety.digits {
            assert_eq!(block.len(), 5);
            assert!(block.chars().all(|c| c.is_ascii_digit()));
        }

        // Cross-check directional mailboxes and read_caps
        assert_eq!(
            derive_mailbox_id(&completed.session.read_cap),
            completed.session.recv_mailbox_id
        );
        assert_eq!(
            derive_mailbox_id(&accepted.session.read_cap),
            accepted.session.recv_mailbox_id
        );
        assert_eq!(
            completed.session.send_mailbox_id,
            accepted.session.recv_mailbox_id
        );
        assert_eq!(
            accepted.session.send_mailbox_id,
            completed.session.recv_mailbox_id
        );
        assert_ne!(
            completed.session.send_mailbox_id,
            completed.session.recv_mailbox_id
        );

        (completed.session, accepted.session)
    }

    #[test]
    fn handshake_happy_path_and_safety_number() {
        let (_alice, _bob) = setup_pair();
    }

    #[test]
    fn handshake_rejects_tampered_invite() {
        let mut rng = OsRng;
        let alice_sk = SigningKey::generate(&mut rng);
        let bob_sk = SigningKey::generate(&mut rng);

        let created = create_invite(&alice_sk, 1_700_000_000_000, &mut rng).unwrap();
        let encoded = created.invite_token.strip_prefix(INVITE_PREFIX).unwrap();
        let mut raw = URL_SAFE_NO_PAD.decode(encoded).unwrap();

        // Flip a bit in alice_ek
        raw[70] ^= 0x01;
        let tampered_token = format!("{}{}", INVITE_PREFIX, URL_SAFE_NO_PAD.encode(&raw));

        let err = accept_invite(&bob_sk, &tampered_token, &mut rng)
            .err()
            .expect("tampered invite must fail");
        assert!(matches!(err, CryptoError::InvalidSignature));
    }

    #[test]
    fn handshake_rejects_tampered_accept_payload() {
        let mut rng = OsRng;
        let alice_sk = SigningKey::generate(&mut rng);
        let bob_sk = SigningKey::generate(&mut rng);

        let created = create_invite(&alice_sk, 1_700_000_000_000, &mut rng).unwrap();
        let accepted = accept_invite(&bob_sk, &created.invite_token, &mut rng).unwrap();

        // 1. Flip a bit in ct_mlkem -> signature fails
        let mut tampered_ct = accepted.accept_payload.clone();
        tampered_ct[100] ^= 0x80;
        let err = complete_invite(&created.pending_invite, &tampered_ct, &mut rng)
            .err()
            .expect("tampered ct must fail");
        assert!(matches!(err, CryptoError::InvalidSignature));

        // 2. Flip a bit in kc_bob (outside bob_sig coverage) -> KeyConfirmationFailed
        let mut tampered_kc = accepted.accept_payload.clone();
        let last = tampered_kc.len() - 1;
        tampered_kc[last] ^= 0x01;
        let err = complete_invite(&created.pending_invite, &tampered_kc, &mut rng)
            .err()
            .expect("tampered kc_bob must fail");
        assert!(matches!(err, CryptoError::KeyConfirmationFailed));
    }

    #[test]
    fn double_ratchet_multi_turn_and_bob_first() {
        let mut rng = OsRng;

        // Turn pattern 1: Alice starts
        let (mut alice, mut bob) = setup_pair();
        for round in 0..5 {
            let msg_a = format!("alice round {round}");
            let ct_a = alice.encrypt(msg_a.as_bytes()).unwrap();
            let pt_a = bob.decrypt(&ct_a, &mut rng).unwrap();
            assert_eq!(pt_a, msg_a.as_bytes());

            let msg_b = format!("bob round {round}");
            let ct_b = bob.encrypt(msg_b.as_bytes()).unwrap();
            let pt_b = alice.decrypt(&ct_b, &mut rng).unwrap();
            assert_eq!(pt_b, msg_b.as_bytes());
        }

        // Turn pattern 2: Bob starts before Alice says anything
        let (mut alice2, mut bob2) = setup_pair();
        let b0 = bob2.encrypt(b"bob speaks first").unwrap();
        assert_eq!(alice2.decrypt(&b0, &mut rng).unwrap(), b"bob speaks first");

        let a0 = alice2.encrypt(b"alice replies").unwrap();
        assert_eq!(bob2.decrypt(&a0, &mut rng).unwrap(), b"alice replies");

        let b1 = bob2.encrypt(b"bob ratchets").unwrap();
        assert_eq!(alice2.decrypt(&b1, &mut rng).unwrap(), b"bob ratchets");

        // Turn pattern 3: Simultaneous first messages
        let (mut alice3, mut bob3) = setup_pair();
        let sim_a = alice3.encrypt(b"simultaneous alice").unwrap();
        let sim_b = bob3.encrypt(b"simultaneous bob").unwrap();
        assert_eq!(
            alice3.decrypt(&sim_b, &mut rng).unwrap(),
            b"simultaneous bob"
        );
        assert_eq!(
            bob3.decrypt(&sim_a, &mut rng).unwrap(),
            b"simultaneous alice"
        );
        let follow_b = bob3.encrypt(b"bob after simultaneous").unwrap();
        assert_eq!(
            alice3.decrypt(&follow_b, &mut rng).unwrap(),
            b"bob after simultaneous"
        );
    }

    #[test]
    fn double_ratchet_out_of_order_and_replay_rejection() {
        let mut rng = OsRng;
        let (mut alice, mut bob) = setup_pair();

        let m0 = alice.encrypt(b"msg 0").unwrap();
        let m1 = alice.encrypt(b"msg 1").unwrap();
        let m2 = alice.encrypt(b"msg 2").unwrap();
        let m3 = alice.encrypt(b"msg 3").unwrap();

        // Deliver out of order: 2, 0, 3, 1
        assert_eq!(bob.decrypt(&m2, &mut rng).unwrap(), b"msg 2");
        assert_eq!(bob.decrypt(&m0, &mut rng).unwrap(), b"msg 0");
        assert_eq!(bob.decrypt(&m3, &mut rng).unwrap(), b"msg 3");
        assert_eq!(bob.decrypt(&m1, &mut rng).unwrap(), b"msg 1");

        // Replay of already decrypted messages must fail
        assert!(matches!(
            bob.decrypt(&m0, &mut rng),
            Err(CryptoError::ReplayOrOutOfOrder)
        ));
        assert!(matches!(
            bob.decrypt(&m2, &mut rng),
            Err(CryptoError::ReplayOrOutOfOrder)
        ));
    }

    #[test]
    fn double_ratchet_max_skip_dos_rejection_and_state_preservation() {
        let mut rng = OsRng;
        let (mut alice, mut bob) = setup_pair();

        // Deliver first message so Bob has Alice's recv chain
        let m0 = alice.encrypt(b"first").unwrap();
        assert_eq!(bob.decrypt(&m0, &mut rng).unwrap(), b"first");

        // Forge a header claiming n = MAX_SKIP + 5
        let mut forged = alice.encrypt(b"second").unwrap();
        let bogus_n = (MAX_SKIP + 5).to_be_bytes();
        forged[38..42].copy_from_slice(&bogus_n);

        let err = bob.decrypt(&forged, &mut rng).unwrap_err();
        assert!(matches!(err, CryptoError::MaxSkipExceeded));

        // Legitimate next message must still decrypt cleanly (state was not corrupted)
        let m2 = alice.encrypt(b"legitimate").unwrap();
        assert_eq!(bob.decrypt(&m2, &mut rng).unwrap(), b"legitimate");
    }

    #[test]
    fn double_ratchet_reflection_rejection() {
        let mut rng = OsRng;
        let (mut alice, _bob) = setup_pair();

        let alice_wire = alice.encrypt(b"hello bob").unwrap();
        // Attacker reflects Alice's own frame back to Alice
        let err = alice.decrypt(&alice_wire, &mut rng).unwrap_err();
        assert!(matches!(err, CryptoError::DirectionMismatch));
    }

    #[test]
    fn bucket_padding_boundaries_and_validation() {
        for &(len, expected_bucket) in &[
            (0usize, 256usize),
            (1, 256),
            (254, 256),
            (255, 1024),
            (1022, 1024),
            (1023, 4096),
            (MAX_PLAINTEXT_LEN, 4096),
        ] {
            let input = vec![0xABu8; len];
            let padded = pad(&input).unwrap();
            assert_eq!(padded.len(), expected_bucket);
            let unpadded = unpad(&padded).unwrap();
            assert_eq!(unpadded, input);
        }

        // Exceeding max size fails
        let too_large = vec![0u8; MAX_PLAINTEXT_LEN + 1];
        assert!(matches!(pad(&too_large), Err(CryptoError::MessageTooLarge)));

        // Non-zero trailing byte fails
        let mut bad = pad(b"hello").unwrap();
        bad[100] = 0x01;
        assert!(matches!(unpad(&bad), Err(CryptoError::InvalidPadding)));
    }

    #[test]
    fn vault_xchacha20_and_aad_binding() {
        let mut rng = OsRng;
        let salt = [0x42u8; 16];
        let key = VaultKey::derive("correct horse battery staple", &salt).unwrap();

        let plaintext = br#"{"hello":"sec9"}"#;
        let ct = encrypt_record(&key, "messages", "msg-001", plaintext, &mut rng).unwrap();
        let pt = decrypt_record(&key, "messages", "msg-001", &ct).unwrap();
        assert_eq!(pt, plaintext);

        // Wrong store_name in AAD -> AeadError
        assert!(matches!(
            decrypt_record(&key, "sessions", "msg-001", &ct),
            Err(CryptoError::AeadError)
        ));

        // Wrong record_key in AAD -> AeadError
        assert!(matches!(
            decrypt_record(&key, "messages", "msg-002", &ct),
            Err(CryptoError::AeadError)
        ));

        // Wrong key -> AeadError
        let wrong_key = VaultKey::from_raw_for_test([0x99u8; 32]);
        assert!(matches!(
            decrypt_record(&wrong_key, "messages", "msg-001", &ct),
            Err(CryptoError::AeadError)
        ));
    }
}
