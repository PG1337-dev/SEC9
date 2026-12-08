export {
  ensureWasmLoaded,
  setWasmModuleForTesting,
  wasmBridge,
  type WasmCryptoModule,
} from './wasm-bridge';

export type {
  AcceptInviteResult,
  CompleteInviteResult,
  CreateInviteResult,
  DecryptMessageResult,
  EncryptMessageResult,
  InitOrUnlockResult,
  SessionInfoResult,
} from './types';
