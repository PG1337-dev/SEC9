import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { appStore, type AppState, type AppStore } from '../core/store';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ChannelsScreen } from './screens/ChannelsScreen';
import { ChatScreen } from './screens/ChatScreen';
import { InviteScreen } from './screens/InviteScreen';
import { LockScreen } from './screens/LockScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { VerifyScreen } from './screens/VerifyScreen';
import { WindowLockedScreen } from './screens/WindowLockedScreen';

interface AppProps {
  store?: AppStore;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

export function App({ store = appStore }: AppProps): JSX.Element {
  const [state, setState] = useState<AppState>(() => store.getState());

  useEffect(() => {
    const unsub = store.subscribe(() => {
      setState(store.getState());
    });
    void store.bootstrap();

    const handleUnload = () => {
      store.dispose();
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      unsub();
    };
  }, [store]);

  useEffect(() => {
    const handleGlobalKeyDown = (ev: KeyboardEvent) => {
      const current = store.getState();

      // Cmd/Ctrl + Shift + L -> Lock vault immediately (never blocked)
      if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === 'l') {
        if (current.vaultUnlocked) {
          ev.preventDefault();
          store.lockVault();
        }
        return;
      }

      if (!current.vaultUnlocked) return;

      // Cmd/Ctrl + K -> Invite screen
      if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        store.navigate('invite', null);
        return;
      }

      // N on channels (when not typing in an input) -> Invite screen
      if (
        current.screen === 'channels' &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        ev.key.toLowerCase() === 'n' &&
        !isEditableElement(ev.target)
      ) {
        ev.preventDefault();
        store.navigate('invite', null);
        return;
      }

      // Esc -> Back navigation (respects local Esc handlers via defaultPrevented)
      if (ev.key === 'Escape' && !ev.defaultPrevented) {
        if (current.screen === 'verify' && current.activeSessionId) {
          ev.preventDefault();
          store.navigate('chat', current.activeSessionId);
        } else if (
          current.screen === 'chat' ||
          current.screen === 'invite' ||
          current.screen === 'settings'
        ) {
          ev.preventDefault();
          store.navigate('channels', null);
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [store]);

  if (state.booting) {
    return (
      <div class="app-shell">
        <div
          class="screen-body"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            letterSpacing: '0.1em',
          }}
        >
          INITIALIZING SEC9…
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary onCrash={() => store.lockVault()}>
      <div class="app-shell">
        {state.screen === 'window-locked' && <WindowLockedScreen store={store} />}
        {state.screen === 'lock' && <LockScreen state={state} store={store} />}
        {state.screen === 'channels' && <ChannelsScreen state={state} store={store} />}
        {state.screen === 'chat' && <ChatScreen state={state} store={store} />}
        {state.screen === 'verify' && <VerifyScreen state={state} store={store} />}
        {state.screen === 'invite' && <InviteScreen state={state} store={store} />}
        {state.screen === 'settings' && <SettingsScreen state={state} store={store} />}
      </div>
    </ErrorBoundary>
  );
}
