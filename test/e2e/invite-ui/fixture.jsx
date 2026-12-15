import React from 'react';
import { createRoot } from 'react-dom/client';
import { UIProvider } from '@lec-space/ui/provider';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { StudioInvitesCard } from '../../../src/pages/settings/StudioInvitesCard';

const invite = { id: 'test', code: 'LEC-TEST', label: 'A'.repeat(128), status: 'active',
  maxUses: 25, usedCount: 0, allowedStudentNumbers: [], expiresAt: null };
const fixture = window.fixture = { requests: [], clipboard: [], failCopy: false, failCreate: false, empty: false,
  denied: '', holdList: true, failList: false, generation: 0 };
window.orbit = { auth: {
  listStudioInvites: async () => {
    if (fixture.holdList) await new Promise(resolve => { fixture.releaseList = resolve; });
    if (fixture.denied === 'list') return null;
    if (fixture.failList) throw Error("Error invoking remote method 'orbit:auth:listStudioInvites': Error: 邀请码操作失败（HTTP 503）");
    return fixture.empty ? [] : [invite];
  },
  createStudioInvite: async input => {
    fixture.requests.push(input);
    if (fixture.denied === 'create') return null;
    if (fixture.failCreate) throw Error('邀请码请求参数无效。');
    await new Promise(resolve => { fixture.release = resolve; });
    return {...invite, id: 'second', code: 'LEC-NEW', label: input.label};
  },
  revokeStudioInvite: async id => {
    if (fixture.denied === 'revoke') return null;
    return {...invite, id, status: 'revoked'};
  },
}, system: {
  copyText: async url => {
    if (fixture.failCopy) throw Error('clipboard denied');
    fixture.clipboard.push(url);
  },
} };
Object.defineProperty(navigator, 'clipboard', { value: {
  writeText: async () => { throw Error('expected native clipboard IPC'); },
} });
const root = createRoot(document.querySelector('#root'));
fixture.unmount = () => root.unmount();
fixture.theme = theme => {
  document.documentElement.dataset.theme = theme;
  root.render(<UIProvider locale="zh-CN" colorScheme={theme}><StudioInvitesCard key={fixture.generation} /></UIProvider>);
};
fixture.remount = () => { fixture.generation++; fixture.theme(document.documentElement.dataset.theme); };
fixture.theme('light');
