import React from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { resolveEffectivePermissions } from '../../../src/shared/permissions';
import { App } from '../../../src/app/App';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { punchApi } from '../../../src/services/punchApi';
import { orbitServerApi } from '../../../src/services/orbitServerApi';

import { overviewTransport } from '../../../src/services/overview';

// 此夹具模拟尚未部署聚合路由的服务，继续使用本地散接口数据。
overviewTransport.read = () => undefined;

// 使用本地角色、成员与业务记录驱动真实主工作台，所有操作仅修改内存。
const roster = [
  ['林清扬', 'linqingyang', '🌱'], ['唐韵梅', 'tangyunmei.christy', '🌷'],
  ['陆云', 'luyun', '☁️'], ['陈星', 'chenxing', '🌟'], ['林知夏', 'linzhixia', '🍉'],
  ['沈言', 'shenyan', '🌙'], ['林舟', 'linzhou', '⛵'], ['周遥', 'zhouyao', '🏔️'],
];
function fixtureAvatar(symbol, i) {
  const colors = ['#d7e9da', '#f7dce6', '#dfebfa', '#fcf0cd'];
  const pic = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="' +
    colors[i % colors.length] + '"/><text x="32" y="46" text-anchor="middle" font-size="37">' + symbol + '</text></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(pic);
}
const studioMembers = roster.map(([name, username, symbol], i) => ({
  id: 's' + i, name, username, avatar: fixtureAvatar(symbol, i), enrollYear: 2024 + i % 3, roles: ['member'], social: {},
}));
const members = studioMembers.map((m, i) => ({
  id: 'p' + i, memberKey: 'key' + i, username: m.username, realName: m.name, displayName: '伙伴' + i,
  avatarUrl: m.avatar, enrollYear: m.enrollYear, studentId: m.enrollYear + '0100' + i,
  role: i ? 'member' : 'admin', status: i === 7 ? 'disabled' : 'active', roleVerified: !i,
}));
const noop = async () => {};
const { config } = useOrbitStore.getState();
useOrbitStore.setState({
  ready: true, bootstrap: noop, syncStaleData: noop, refreshStudioMembers: noop, studioMembers: studioMembers.slice(0, 7),
  auth: { authenticated: true, isStudioMember: true, isAdmin: true,
    profile: { subject: 'fixture', name: members[0].realName, username: members[0].username,
      avatar: members[0].avatarUrl, organizationRoles: ['lec-studio:studio-admin'] } },
  config: { ...config, theme: 'light' }, activeTab: 'captain-admin', captainAdminSection: 'attendance',
});
window.adminChecks.theme = (theme) => useOrbitStore.setState(({ config }) => ({ config: { ...config, theme } }));
punchApi.fetchAdminMembers = async () => members;
punchApi.fetchAdminWeeklyDurations = async ({ week }) => {
  window.adminChecks.weeks.push(week);
  const items = members.map((m, i) => ({
    ...m, userId: m.id, sessionsCount: 9 - i, recordedDurationSeconds: (32 - i * 3) * 3600,
    entertainmentSeconds: i === 2 ? 1800 : 0, cardEntertainmentSeconds: 0, tradeMinutes: 0,
    manualAdjustmentSeconds: i === 0 ? 900 : 0, totalDurationSeconds: (32 - i * 3) * 3600 + (i === 0 ? 900 : 0),
    assessmentComplete: i < 4, isAssessmentRequired: true,
  }));
  return { week, items, summary: { recordedDurationSeconds: items.reduce((n, m) => n + m.recordedDurationSeconds, 0),
    entertainmentSeconds: 1800, manualAdjustmentSeconds: 900, qualifiedCount: 4, requiredCount: 8 } };
};
punchApi.fetchTeamWeeklyRanking = async () => [];
window.adminChecks.mailReads = 0;
orbitServerApi.getMailStatus = async () => {
  window.adminChecks.mailReads++;
  return null;
};
window.adminChecks.switchRole = role => {
  const { auth } = useOrbitStore.getState();
  const identity = { ...auth, isAdmin: false, permissions: undefined,
    profile: { ...auth.profile, organizationRoles: ['lec-studio:' + role] } };
  useOrbitStore.setState({
    auth: { ...identity, permissions: resolveEffectivePermissions(identity) },
    activeTab: role === 'member' ? 'products' : 'captain-admin',
    captainAdminSection: null,
  });
};
orbitServerApi.getEditableDutySchedule = async () => ({
  groups: [[roster[0][0], roster[2][0]], [roster[1][0], roster[3][0]], [roster[4][0], roster[5][0]]],
  anchor: '2026-11-30', version: '1',
});
punchApi.fetchWifiFingerprintConfig = async () => ({ enabled: false, anchors: [], minMatchCount: 2, minRssi: -82 });
punchApi.fetchAdminNetworkAllowlist = async () => ({
  items: members.map((m, i) => ({ id: m.id, displayName: m.realName, username: m.username, enabled: [1, 3, 7].includes(i), status: i === 1 ? 'test' : m.status })), readOnly: false,
});
punchApi.fetchAdminReports = async () => ({
  total: 3, page: 1, pageSize: 20,
  items: ['周报附件在预览时显示空白，请协助核查。', '共享日历里的活动时间已更新，感谢跟进。', '上周的打卡记录需要核对。'].map((description, i) => ({
    id: 'r' + i, description, images: [], reporterUsername: i === 2 ? 'retired' : members[i + 1].username, reporterDisplayName: i === 2 ? '往届成员' : members[i + 1].displayName,
    createdAt: '2026-12-04T01:18:00Z', processingStatus: i === 2 ? 'open' : 'processed',
    processedBy: i === 2 ? null : members[0].username, processedByDisplayName: i === 2 ? null : members[0].displayName,
    processedAt: i === 2 ? null : '2026-12-04T03:20:00Z',
  })),
});
punchApi.fetchAdminLedgerEntries = async () => [
  { id: 'e1', type: 'income', amountCents: 480000, category: '活动经费', counterparty: '工作室', note: '冬季活动经费', status: 'active', occurredAt: '2026-12-04T01:18:00Z' },
  { id: 'e2', type: 'expense', amountCents: 12800, category: '物资采购', counterparty: '办公室', note: '值日用品', status: 'active', occurredAt: '2026-12-03T06:20:00Z' },
];
punchApi.fetchAdminLedgerSummary = async () => ({ incomeCents: 480000, expenseCents: 12800, netCents: 467200, entryCount: 2 });
createRoot(document.getElementById('root')).render(<App />);
