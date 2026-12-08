declare module '../wasm/crypto_wasm.js' {
  export default function init(moduleOrPath?: unknown): Promise<unknown>;
  export function init_or_unlock_vault(
    passphrase: string,
    salt_b64: string | undefined,
    identity_blob_b64: string | undefined,
  ): unknown;
  export function lock_vault(): void;
  export function is_vault_unlocked(): boolean;
  export function vault_encrypt_record(
    store_name: string,
    record_key: string,
    plaintext_json: string,
  ): string;
  export function vault_decrypt_record(
    store_name: string,
    record_key: string,
    ciphertext_b64: string,
  ): string;
  export function create_invite(): unknown;
  export function accept_invite(invite_token: string): unknown;
  export function complete_invite(
    rdv_mailbox_id_hex: string,
    pending_invite_blob_b64: string,
    accept_payload_b64: string,
  ): unknown;
  export function encrypt_message(
    session_id: string,
    session_blob_b64: string,
    plaintext: string,
  ): unknown;
  export function decrypt_message(
    session_id: string,
    session_blob_b64: string,
    wire_payload_b64: string,
  ): unknown;
  export function get_session_info(
    session_id: string,
    session_blob_b64: string,
  ): unknown;
}
