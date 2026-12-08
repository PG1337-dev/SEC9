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

export interface BiometricMeta {
  credentialIdB64: string;
  prfSaltB64: string;
  wrappedVaultKeyB64: string;
  enabledAt: number;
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

export type {
  AcceptInviteResult,
  CompleteInviteResult,
  CreateInviteResult,
  DecryptMessageResult,
  EncryptMessageResult,
  InitOrUnlockResult,
  SessionInfoResult,
} from '@sec9/crypto';
