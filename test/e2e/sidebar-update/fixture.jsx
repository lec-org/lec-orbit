import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { App } from '../../../src/app/App';
import styles from '../../../src/app/App.module.css';
import hubStyles from '../../../src/pages/hub/Hub.module.css';
import { getOrbitClient } from '../../../src/services/orbitClient';
import { useHubLaunchStore } from '../../../src/stores/useHubLaunchStore';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

// 模拟桌面桥的状态回传，Electron 测试负责在需要时挂载真实子视图。
const bridge = getOrbitClient();
window.orbit = {
  ...bridge,
  system: {
    ...bridge.system,
    onUpdateStateChanged(listener) {
      window.fixture.notifyUpdate = listener;
      return () => { delete window.fixture.notifyUpdate; };
    },
  },
  doc: { ...bridge.doc, activate: async () => ({ ...await bridge.doc.getState(), active: true, mounted: true }) },
  blog: {
    ...bridge.blog,
    activate: async () => {
      const state = useOrbitStore.getState();
      state.setBlogState({ ...state.blogState, active: true, mounted: true, url: 'https://example.test/' });
    },
    deactivate: async () => {
      const state = useOrbitStore.getState();
      state.setBlogState({ ...state.blogState, active: false }); // 已创建的视图仍在待机，但不再盖住工作台。
    },
  },
  hub: { ...bridge.hub, close: async () => useOrbitStore.getState().setHubRuntime({ apps: [] }) },
};

localStorage.setItem('orbit:sidebar-prefs:v1', JSON.stringify({ mode: 'sidebar' }));
useOrbitStore.setState(({ config }) => ({
  ready: true, bootstrap: async () => {}, activeTab: 'products',
  config: { ...config, theme: 'light', lastSeenAppVersion: '0.2.9' },
}));
window.fixture = {
  workspaceViewport: `.${hubStyles.workspaceViewport}`,
  backgroundTask() {
    const store = useHubLaunchStore.getState();
    store.registerTask({ appId: 'fixture', appName: '测试任务', version: '1', launchInput: {} }, 'downloading');
    store.minimizeToBackground('fixture');
  },
  openWorkspace() {
    useOrbitStore.getState().setHubRuntime({ apps: [{
      appId: 'fixture-workspace', name: '测试主区应用', type: 'miniapp', engine: 'web', version: '1',
      mode: 'workspace', supportedModes: ['workspace'], sidepanelWidth: 320, source: 'builtin',
      crossOriginIsolated: false, loading: false, overlayHidden: false,
    }] });
  },
  openMemberBlogs() {
    useOrbitStore.setState(({ auth }) => ({
      auth: { ...auth, authenticated: true },
      selectedBlogUserId: 'fixture-member',
      refreshMemberBlogs: async () => {},
      refreshBlogPublicConfig: async () => {},
    }));
    useOrbitStore.getState().setActiveTab('blogs');
  },
  actions: () => document.querySelector(`.${styles.updateCardActions}`),
  update: info => useOrbitStore.getState().setUpdateInfo({
    available: true, checked: true, currentVersion: '0.2.9', latestVersion: '0.2.10', ...info,
  }),
};
createRoot(document.getElementById('root')).render(<App />);
