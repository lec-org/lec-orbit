import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { OrbitUIProvider } from '../../../src/components/ui';
import { LedgerAdminPanel } from '../../../src/pages/captain-admin/LedgerAdminPanel';
import { MailBodyRichEditor, MailFormattingToolbar } from '../../../src/pages/captain-admin/MailRichEditor';
import { punchApi } from '../../../src/services/punchApi';
import { overviewTransport } from '../../../src/services/overview';

import { useOrbitStore } from '../../../src/stores/useOrbitStore';
useOrbitStore.setState({ auth: { authenticated: true, profile: { organizationRoles: ['economy-admin'] } } });

// 此夹具模拟尚未部署聚合路由的服务，确保账本总览稳定回退到本地散接口 mock。
overviewTransport.read = () => undefined;

const fixture = window.fixture = { html: '', requests: [], webgl: 0 };
const contexts = new Set();
const context = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
  const result = context.call(this, kind, ...args);
  if (kind === 'webgl2' && result) { contexts.add(result); fixture.webgl = contexts.size; }
  return result;
};
punchApi.fetchAdminLedgerEntries = async () => [];
punchApi.fetchAdminLedgerSummary = async () => ({ incomeCents: 1250, expenseCents: 2075, netCents: -825, entryCount: 2 });
punchApi.fetchAdminLedgerTrend = async ({ granularity }) => {
  fixture.requests.push(granularity);
  const periods = granularity === 'day' ? ['2026-11-30', '2026-12-01'] : ['2026-11', '2026-12'];
  return [
    { bucketKey: periods[0], incomeCents: 1250, expenseCents: 0, netCents: 1250 },
    { bucketKey: periods[1], incomeCents: 0, expenseCents: 2075, netCents: -2075 },
  ];
};
const ignore = () => {};
function Fixture() {
  const [editor, setEditor] = useState(null);
  const [html, setHtml] = useState('<p>录取通知</p>');
  return <OrbitUIProvider colorScheme="system">
    <LedgerAdminPanel />
    <MailFormattingToolbar editor={editor} variables={[]} onToggleLinkBar={ignore} onOpenSlashMenu={ignore} />
    <MailBodyRichEditor templateIdentity="fixture" value={html} variables={[]} onEditorReady={setEditor}
      onChange={value => { fixture.html = value; setHtml(value); }} onFocusEditor={ignore} onClickVariable={ignore} />
  </OrbitUIProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
