export interface InitOrUnlockResult {
  salt_b64: string;
  identity_blob_b64: string;
  identity_pub_hex: string;
  is_new: boolean;
}

export interface CreateInviteResult {
  invite_token: string;
  rdv_read_cap_hex: string;
  rdv_mailbox_id_hex: string;
  pending_invite_blob_b64: string;
  expires_at_ms: number;
}

export interface AcceptInviteResult {
  session_id: string;
  session_blob_b64: string;
  rdv_mailbox_id_hex: string;
  accept_payload_b64: string;
  read_cap_hex: string;
  send_mailbox_id_hex: string;
  peer_ik_hex: string;
  safety_digits: string;
  glyph_seed: string;
}

export interface CompleteInviteResult {
  session_id: string;
  session_blob_b64: string;
  read_cap_hex: string;
  send_mailbox_id_hex: string;
  peer_ik_hex: string;
  safety_digits: string;
  glyph_seed: string;
}

export interface EncryptMessageResult {
  session_blob_b64: string;
  wire_payload_b64: string;
  send_mailbox_id_hex: string;
  ratchet_count: number;
}

export interface DecryptMessageResult {
  session_blob_b64: string;
  plaintext: string;
  ratchet_count: number;
}

export interface SessionInfoResult {
  session_id: string;
  read_cap_hex: string;
  send_mailbox_id_hex: string;
  peer_ik_hex: string;
  ratchet_count: number;
  safety_digits: string;
  glyph_seed: string;
}
