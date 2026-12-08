import './ui/tokens.css';
import './ui/global.css';

export { App } from './ui/App';
export { appStore, AppStore, type AppState } from './core/store';
export {
  getPlatform,
  setPlatformAdapter,
  type PlatformAdapter,
  type PlatformKind,
  type PwaInstallOutcome,
} from './core/platform';
export {
  buildInviteWebLink,
  extractInviteToken,
  parseInviteToken,
  validateRelayUrl,
} from './core/invite-utils';
export type { Preferences, ThemeId, ChannelSession, ChatMessage } from './core/types';
