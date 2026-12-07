import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { appStore, type AppState, type AppStore } from '../core/store';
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
    window.addEventListener('pagehide', handleUnload);
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('pagehide', handleUnload);
      window.removeEventListener('beforeunload', handleUnload);
      unsub();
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
    <div class="app-shell">
      {state.screen === 'window-locked' && <WindowLockedScreen store={store} />}
      {state.screen === 'lock' && <LockScreen state={state} store={store} />}
      {state.screen === 'channels' && <ChannelsScreen state={state} store={store} />}
      {state.screen === 'chat' && <ChatScreen state={state} store={store} />}
      {state.screen === 'verify' && <VerifyScreen state={state} store={store} />}
      {state.screen === 'invite' && <InviteScreen state={state} store={store} />}
      {state.screen === 'settings' && <SettingsScreen state={state} store={store} />}
    </div>
  );
}
