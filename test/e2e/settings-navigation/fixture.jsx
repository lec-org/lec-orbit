import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { App } from '../../../src/app/App';
import { getOrbitClient } from '../../../src/services/orbitClient';
import { orbitServerApi } from '../../../src/services/orbitServerApi';
import { punchApi } from '../../../src/services/punchApi';
import { OrbitPermission } from '../../../src/shared/permissions';
import { useHubStore, useOrbitStore } from '../../../src/stores/useOrbitStore';

// 挂载真实主窗，桌面桥和业务数据只使用本地样例。
const fixture = window.fixture = {
  invites: [], botReads: 0, recording: [], shortcuts: [], changes: [], external: [],
  get paletteOpen() { return useOrbitStore.getState().commandPaletteOpen; },
  settings: () => useOrbitStore.getState().setActiveTab('settings'),
  theme: theme => useOrbitStore.setState(({ config }) => ({ config: { ...config, theme } })),
  signIn: (subject, role) => useOrbitStore.setState(state => ({
    authEpoch: state.authEpoch + 1,
    auth: { authenticated: true, isStudioMember: true, isAdmin: false,
      permissions: [OrbitPermission.PunchMemberManage],
      profile: { subject, name: '陆知夏', username: 'zhixia', organizationRoles: [role] } },
  })),
};
const client = getOrbitClient();
window.orbit = {
  ...client, platform: 'linux',
  auth: {
    ...client.auth,
    getSocialConnections: async () => ({ ok: true, items: [
      { connectorId: 'gh', name: 'GitHub', target: 'github', linked: true,
        identity: { username: 'zhixia', email: 'zhixia@example.org' } },
      { connectorId: 'fs', name: '飞书', target: 'feishu', linked: false },
    ] }),
    listStudioInvites: async () => {
      const subject = useOrbitStore.getState().auth.profile.subject;
      fixture.invites.push(subject);
      if (fixture.denied) return null;
      return [{ id: 'batch', label: '秋季招新', code: `TEST-${subject}`, status: 'active', usedCount: 2,
        maxUses: 25, allowedStudentNumbers: [], expiresAt: null }];
    },
  },
  system: {
    ...client.system,
    getVersionChangelog: async version => ({ version,
      items: [{ id: 'settings', category: 'feat', title: '设置分类' }],
      contributors: [{ githubLogin: 'zhixia', commits: 1 }] }),
    setShortcutRecording: state => fixture.recording.push(state),
    isGlobalShortcutActive: async () => true,
    setGlobalShortcut: async (action, accelerator) => {
      fixture.shortcuts.push([action, accelerator]);
      if (fixture.shortcutError) throw new Error(fixture.shortcutError);
    },
    openExternal: async url => { fixture.external.push(url); },
    updateConfig: async patch => {
      fixture.changes.push(patch);
      return { ...useOrbitStore.getState().config, ...patch };
    },
  },
  hub: {
    ...client.hub,
    onManageOverlay: callback => { fixture.navigate = callback; return () => { delete fixture.navigate; }; },
  },
};
orbitServerApi.getMiniApp = async () => { throw new Error('offline fixture'); };
orbitServerApi.listBotTokens = async () => { fixture.botReads++; return { items: [] }; };
orbitServerApi.createBotToken = () => new Promise(resolve => {
  fixture.finishBot = () => resolve({ rawToken: 'fixture-once-only' });
});
orbitServerApi.getPetProfile = async () => ({ profile: { level: 5, affection: 36, satiety: 75 }, coinBalance: 120 });
punchApi.fetchAdminMembers = async () => [{ id: '1', username: 'zhixia', displayName: '陆知夏',
  studentId: '202610000001', role: 'member', enrollYear: 2026, status: 'active' }];
punchApi.fetchEligibilityEntries = async () => [];
const noop = async () => {};
useHubStore.setState({
  hubInstalled: [{
    appId: 'fixture-extension',
    version: '1.0.0',
    sha256: 'a'.repeat(64),
    sizeBytes: 1024,
    installDir: '/tmp/fixture-extension',
    installedAt: 1,
    lastOpenedAt: 1,
    manifest: {
      schemaVersion: 1,
      id: 'fixture-extension',
      name: '测试扩展',
      version: '1.0.0',
      type: 'miniapp',
      engine: 'web',
      entry: 'index.html',
      description: '',
      tags: [],
      window: {
        defaultMode: 'overlay',
        supportedModes: ['overlay'],
        sidepanelWidth: 400,
        width: 280,
        height: 260,
        resizable: false,
        allowFullscreen: false,
      },
      runtime: { crossOriginIsolated: false },
      permissions: { scopes: ['window.overlay'], networkDomains: [] },
    },
  }],
});
useOrbitStore.setState(({ config }) => ({
  ready: true, bootstrap: noop, syncStaleData: noop, refreshStudioMembers: noop,
  studioMembers: [{ id: 'A', username: 'zhixia', name: '陆知夏', roles: ['member'], social: { github: { username: 'zhixia' } } }],
  activeTab: 'settings',
  config: { ...config, theme: 'light', backdropMotion: false, lastSeenAppVersion: '0.2.10' },
  updateInfo: { checked: false, currentVersion: '0.2.10', available: false, stage: 'idle' },
}));
fixture.signIn('A', 'captain');
createRoot(document.querySelector('#root')).render(<App />);
