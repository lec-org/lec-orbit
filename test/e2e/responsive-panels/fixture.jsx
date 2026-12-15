import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UIProvider } from '@lec-space/ui/provider';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { HomeWidgetDrawer } from '../../../src/pages/punch-today/HomeWidgetDrawer';
import { WifiFingerprintCard } from '../../../src/pages/settings/WifiFingerprintCard';
import { punchApi } from '../../../src/services/punchApi';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

const fixture = window.fixture = { writes: [] };
useOrbitStore.setState({ auth: { authenticated: true, permissions: ['punch:network:manage'] }, refreshNetworkStatus: async () => {} });
punchApi.fetchWifiFingerprintConfig = async () => ({ enabled: false, anchors: [], minMatchCount: 2, minRssi: -82 });
punchApi.updateWifiFingerprintConfig = async next => {
  fixture.writes.push(next);
  await new Promise(resolve => { fixture.release = resolve; });
  return next;
};
function Panels() {
  const [open, setOpen] = useState(false);
  return <main style={{ contain: 'layout style', marginTop: 38, overflow: 'hidden' }}>
    <button id="open" onClick={() => setOpen(true)}>小组件库</button>
    <HomeWidgetDrawer open={open} onClose={() => setOpen(false)} activeWidgetIds={new Set()} cols={4} />
    <WifiFingerprintCard />
  </main>;
}
createRoot(document.querySelector('#root')).render(<UIProvider><Panels /></UIProvider>);
