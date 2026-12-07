export type ThemeId = 'neon' | 'matrix' | 'eink';

export type ScreenName =
  | 'lock'
  | 'window-locked'
  | 'channels'
  | 'chat'
  | 'verify'
  | 'invite'
  | 'settings';

export type RelayStatus = 'disconnected' | 'connecting' | 'connected';

export type MessageDirection = 'out' | 'in';

export type MessageStatus = 'queued' | 'sent' | 'received';

export interface Preferences {
  theme: ThemeId;
  soundEnabled: boolean;
  relayUrl: string;
}

const ENV_DEFAULT_RELAY =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_DEFAULT_RELAY_URL?.trim() || 'ws://localhost:8080/ws';

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'neon',
  soundEnabled: true,
  relayUrl: ENV_DEFAULT_RELAY,
};

export interface VaultMeta {
  saltB64: string;
  identityBlobB64: string;
  identityPubHex: string;
}

export interface ChannelSession {
  sessionId: string;
  alias: string;
  verified: boolean;
  createdAt: number;
  lastActivityAt: number;
  lastPreview: string;
  unreadCount: number;
  readCapHex: string;
  readMailboxIdHex: string;
  sendMailboxIdHex: string;
  peerIkHex: string;
  ratchetCount: number;
  safetyDigits: string;
  glyphSeed: string;
  sessionBlobB64: string;
}

export interface PendingInvite {
  id: string;
  alias: string;
  inviteToken: string;
  rdvReadCapHex: string;
  rdvMailboxIdHex: string;
  pendingBlobB64: string;
  createdAt: number;
  expiresAtMs: number;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  direction: MessageDirection;
  text: string;
  timestamp: number;
  status: MessageStatus;
  ratchetCount: number;
}

export interface OutboxRecord {
  msgId: string;
  sessionId: string;
  toMailboxHex: string;
  wirePayloadB64: string;
  createdAt: number;
  kind: 'msg' | 'accept';
}

// --- WASM Contract Types ---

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
