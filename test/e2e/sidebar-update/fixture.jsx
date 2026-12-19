import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { App } from '../../../src/app/App';
import styles from '../../../src/app/App.module.css';
import { useHubLaunchStore } from '../../../src/stores/useHubLaunchStore';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

localStorage.setItem('orbit:sidebar-prefs:v1', JSON.stringify({ mode: 'sidebar' }));
useOrbitStore.setState(({ config }) => ({
  ready: true, bootstrap: async () => {}, activeTab: 'products',
  config: { ...config, theme: 'light', lastSeenAppVersion: '0.2.9' },
}));
window.fixture = {
  backgroundTask() {
    const store = useHubLaunchStore.getState();
    store.registerTask({ appId: 'fixture', appName: '测试任务', version: '1', launchInput: {} }, 'downloading');
    store.minimizeToBackground('fixture');
  },
  actions: () => document.querySelector(`.${styles.updateCardActions}`),
  update: info => useOrbitStore.getState().setUpdateInfo({
    available: true, checked: true, currentVersion: '0.2.9', latestVersion: '0.2.10', ...info,
  }),
};
createRoot(document.getElementById('root')).render(<App />);
