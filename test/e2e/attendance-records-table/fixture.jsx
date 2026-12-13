import React from 'react';
import { createRoot } from 'react-dom/client';
import { UIProvider } from '@lec-space/ui/provider';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { AttendanceAdminPanel } from '../../../src/pages/captain-admin/AttendanceAdminPanel';
import { punchApi } from '../../../src/services/punchApi';

import { overviewTransport } from '../../../src/services/overview';

import { useOrbitStore } from '../../../src/stores/useOrbitStore';
useOrbitStore.setState({ auth: { authenticated: true, profile: { organizationRoles: ['captain'] } } });

// 此夹具模拟尚未部署聚合路由的服务，继续使用本地散接口数据。
overviewTransport.read = () => undefined;

const members = [
  { id: 'u1', memberKey: 'mk-u1', displayName: '林清扬', realName: '林清扬', username: 'linqy', enrollYear: 2024, status: 'active', avatarUrl: null },
];

const records = [
  { id: 'r1', checkInAt: '2026-12-01T09:05:12', checkOutAt: null, durationSeconds: null, status: 'active', isMarked: false },
  { id: 'r2', checkInAt: '2026-12-01T08:12:04', checkOutAt: '2026-12-01T11:48:36', durationSeconds: 12992, status: 'completed', isMarked: false },
  { id: 'r3', checkInAt: '2026-11-30T14:00:00', checkOutAt: '2026-11-30T18:35:20', durationSeconds: 16520, status: 'completed', isMarked: true },
  { id: 'r4', checkInAt: '2026-11-29T21:40:10', checkOutAt: '2026-11-30T00:25:45', durationSeconds: 9935, status: 'completed', isMarked: false },
];

punchApi.fetchAdminMembers = async () => members;
punchApi.fetchAdminWeeklyDurations = async (week = '2026-W49') => ({
  week,
  weekKey: '2026-11-30',
  affectsAssessmentByTrade: false,
  summary: {
    memberCount: 0,
    recordedDurationSeconds: 0,
    cardEntertainmentSeconds: 0,
    entertainmentSeconds: 0,
    manualAdjustmentSeconds: 0,
    totalDurationSeconds: 0,
    qualifiedCount: 0,
    requiredCount: 0,
  },
  items: [],
});
punchApi.fetchAdminWeeklyAdjustments = async () => ({ weekKey: '2026-11-30', items: [] });
punchApi.fetchAdminAdjustmentContext = async () => ({ userId: 'u1', totalDurationSeconds: 0 });
punchApi.fetchMemberRecords = async (_memberKey, page = 1) => ({
  items: page === 1 ? records : [{ ...records[0], id: 'r5', checkInAt: '2026-10-03T02:30:00' }],
  total: 65,
  page,
  pageSize: 30,
});
punchApi.markAdminRecord = async () => {};
punchApi.deleteAdminRecord = async () => {};

createRoot(document.querySelector('#root')).render(
  <UIProvider locale="zh-CN" colorScheme="light">
    <main id="stage" style={{ width: '920px', padding: '16px', boxSizing: 'border-box' }}>
      <AttendanceAdminPanel />
    </main>
  </UIProvider>,
);
