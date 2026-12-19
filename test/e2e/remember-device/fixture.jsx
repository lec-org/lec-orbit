import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { App } from '../../../src/app/App';
import { getOrbitClient } from '../../../src/services/orbitClient';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

const fallback = getOrbitClient();
const signedOut = { authenticated: false, profile: null, isStudioMember: false, isAdmin: false, canRememberDevice: true };
const signedIn = { ...signedOut, authenticated: true, profile: { subject: 'test', username: 'orbit-test' } };
const cancelled = { status: 'error', message: '已取消浏览器登录。' };
const authListeners = new Set();
const notifyAuth = state => {
  for (const listener of [...authListeners]) listener(state);
};
let finishExternal;

const fixture = window.fixture = {
  password: [], mfa: [], external: [], copies: [], restore: [], opened: 0,
  nextSignOut: 'remote-revoke-failed',
  state: () => useOrbitStore.getState().auth,
  emit: (patch = {}) => notifyAuth({ ...signedOut, ...patch }),
  authenticated: (patch = {}) => notifyAuth({ ...signedIn, ...patch }),
  completeExternal: (patch = {}) => finishExternal({ status: 'authenticated', auth: { ...signedIn, ...patch } }),
  startDelayedSignOut: () => {
    fixture.deferSignOut = true;
    fixture.delayedSignOut = useOrbitStore.getState().signOut();
  },
};

window.orbit = {
  ...fallback,
  system: {
    ...fallback.system,
    onGlobalShortcut: listener => {
      fixture.shortcutReady = true;
      if (fixture.pendingShortcut) listener(fixture.pendingShortcut);
      return () => { fixture.shortcutReady = false; };
    },
    getConfig: () => new Promise(resolve => { fixture.finishConfig = () => resolve(fallback.system.getConfig()); }),
    copyText: async text => { fixture.copies.push(text); },
  },
  auth: {
    ...fallback.auth,
    onStateChanged: listener => {
      authListeners.add(listener);
      return () => { authListeners.delete(listener); };
    },
    getState: async () => ({ ...signedOut, restoreStatus: 'restoring' }),
    retryRestore: () => new Promise(resolve => {
      fixture.restore.push(patch => resolve({ ...signedOut, ...patch }));
    }),
    signInWithPassword: async input => {
      fixture.password.push(input);
      if (input.handle === 'incorrect-password') return { status: 'error', message: '账号或密码错误。', canFallbackWeb: true };
      return { status: 'mfa_required', methods: ['totp'], message: '需要两步验证。' };
    },
    verifyMfa: async input => {
      fixture.mfa.push(input);
      return { status: 'authenticated', auth: { ...signedIn, notice: 'remembered' } };
    },
    signInWithEmbeddedWindow: (options, onAuthorizationUrl) => new Promise(resolve => {
      fixture.external.push(options);
      finishExternal = resolve;
      onAuthorizationUrl('https://example.invalid/orbit-login');
    }),
    cancelExternalSignIn: async () => finishExternal?.(cancelled),
    signOut: async () => fixture.deferSignOut
      ? new Promise(resolve => { fixture.finishSignOut = () => resolve(signedOut); })
      : { ...signedOut, notice: fixture.nextSignOut },
    openDeviceSessions: async () => { fixture.opened += 1; },
  },
};

// Exercise real bootstrap, auth events, and surfaces without fetching unrelated app data.
const noop = async () => {};
useOrbitStore.setState({
  refreshPunchData: noop, refreshStudioMembers: noop, refreshCardGame: noop,
  refreshOrbitCenter: noop, refreshMemberBlogs: noop, refreshDocRecents: noop,
});

createRoot(document.querySelector('#root')).render(<App />);
