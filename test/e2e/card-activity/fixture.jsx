import React from 'react';
import { createRoot } from 'react-dom/client';
import { UIProvider } from '@lec-space/ui/provider';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { CardActivityList } from '../../../src/pages/punch-cards/CardActivityList';
import styles from '../../../src/pages/punch-cards/PunchCards.module.css';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';

const speed = { id: 'card-01', name: '加速', rarity: 'N' };
const shield = { id: 'card-04', name: '仁王盾', rarity: 'N' };
const capsule = { id: 'card-22', name: '时间胶囊', rarity: 'R' };
const steal = { id: 'card-06', name: '顺手牵羊', rarity: 'R' };
const reflect = { id: 'card-15', name: '反弹', rarity: 'SR' };
const invincible = { id: 'card-20', name: '无懈可击', rarity: 'SSR' };
const collection = [
  speed, shield, capsule, reflect,
  { id: 'card-02', name: '减时长', rarity: 'N' },
  { id: 'card-03', name: '我赌你的枪里没有子弹', rarity: 'R' },
  { id: 'card-05', name: '加时卡', rarity: 'R' },
  { id: 'card-24', name: '再来亿次', rarity: 'SR' },
  { id: invincible.id, rarity: invincible.rarity, unlocked: false },
];

const gu = { displayName: '顾清', username: 'guqing' };
const anotherGu = { ...gu, username: 'another.gu' };
const zhou = { displayName: '周予安', username: 'zhouyuan' };
const lin = { displayName: '林清扬', username: 'linqingyang.researchanddevelopment' };
const longName = { displayName: '长名字'.repeat(30), username: 'profile.long' };
const members = [anotherGu, gu, zhou, lin, longName].map(({ displayName, username }, i) => ({
  id: `sso-${i}`, name: displayName, username, roles: ['member'], social: {}, enrollYear: 2025,
  avatar: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${['#475569', '#468998', '#8e6ba8', '#b26848', '#677ab5'][i]}"/><circle cx="12" cy="9" r="4" fill="white"/><circle cx="12" cy="23" r="8" fill="white"/></svg>`)}`,
}));
window.setActivityDirectory = ready => useOrbitStore.setState({ studioMembers: ready ? members : [] });
// 同名成员始终在榜且排在首位，随后再加入 @guqing 本人的考勤记录。
window.setActivityAttendance = includeGu => {
  const other = { ...anotherGu, userId: 'punch-other', realName: '顾清' };
  const self = { ...gu, userId: 'punch-gu', realName: '顾清' };
  const count = includeGu ? 2 : 1;
  useOrbitStore.setState({
    teamActive: [
      { ...other, checkedInAt: '2026-12-15T15:00:00', durationSeconds: 2100 },
      { ...self, checkedInAt: '2026-12-15T15:23:00', durationSeconds: 720 },
    ].slice(0, count),
    teamRanking: [
      { ...other, rank: 1, totalDurationSeconds: 18000 },
      { ...self, rank: 2, totalDurationSeconds: 9000 },
    ].slice(0, count),
  });
};

const events = [
  {
    id: 'single', at: '2026-12-15T17:22:00', kind: 'draw', message: '抽卡获得 R「时间胶囊」',
    draw: { count: 1, cards: [capsule], ssrPity: false, radianceCount: 0 },
  },
  {
    id: 'ten', at: '2026-12-15T16:48:00', kind: 'draw', message: '十连抽卡成功',
    draw: {
      count: 10, ssrPity: true, radianceCount: 1, fromCatalog: true,
      cards: [
        { id: 'card-19', name: '五谷丰登', rarity: 'SSR' }, speed,
        { id: 'card-12', name: '天使卡', rarity: 'SR' }, shield, speed,
        { id: 'card-20', name: '无懈可击', rarity: 'SSR' }, capsule, speed, shield,
        { id: 'card-02', name: '减时长', rarity: 'N' },
      ],
    },
  },
  {
    id: 'structured', at: '2026-12-15T15:21:00', kind: 'use', message: '旧客户端的回退信息',
    parts: ['已使用', { card: steal }, '；', { member: gu }, '：', { deltaSeconds: -1800 }, '；', { member: zhou }, '：', { deltaSeconds: 1800 }],
  },
  {
    id: 'use', at: '2026-12-15T15:08:00', kind: 'use',
    message: '已使用「加时卡」。林清扬（linqingyang.researchanddevelopment）：增加 30 分钟；周予安（zhouyuan）：铁索连环生效，增加 30 分钟。',
  },
  { id: 'gift', at: '2026-12-15T13:02:00', kind: 'gift', message: '收到了顾清（guqing）赠送的「加速」。' },
  { id: 'batch', at: '2026-12-15T10:21:00', kind: 'fuse-batch', message: '成功 2 组，失败 1 组。' },
  { id: 'fuse', at: '2026-12-14T20:15:00', kind: 'fuse', message: '融卡成功，获得「反弹」。' },
  { id: 'split', at: '2026-12-14T16:26:00', kind: 'split', message: '拆卡成功，获得「仁王盾」和「加速」。' },
  {
    id: 'defense', at: '2026-12-14T12:20:00', kind: 'defense', message: '防御成功',
    parts: [{ member: lin }, '使用', { card: steal }, '；已自动消耗', { card: invincible }, '成功防御'],
  },
  { id: 'interaction', at: '2026-12-14T11:10:00', kind: 'interaction', message: '顾清（guqing）对你使用了「加时卡」。' },
  { id: 'partial', at: '2026-12-13T17:01:00', kind: 'draw', message: '抽卡成功' },
  { id: 'legacy', at: '2026-12-12T15:22:00', message: '已使用「再来亿次」，获得 2 次额外抽卡机会。' },
  { id: 'old-reward', at: 'not-a-date', kind: 'legacy-reward', message: '已领取本周奖励。' },
];

const edgeCases = [
  { message: '已使用「减时长」。顾清（guqing）：扣除 30 分钟', parts: [] },
  { message: '已使用「我赌你的枪里没有子弹」。周予安（zhouyuan）：自身判定幸运，获得 30 分钟加成；周予安（zhouyuan）：增加 30 分钟' },
  { message: '已使用「减时长」。顾清（guqing）：反弹至 周予安（zhouyuan），扣除 30 分钟' },
  { message: '已使用「减时长加强版」。冒牌顾清（guqing）：扣除 3 分钟；顾清（zhouyuan）：未增加 5 分钟；顾清（gone）：增加 0 分钟' },
  { message: '「顾清（guqing）」；公测名额 30 个，是否扣除 30 分钟？' },
  { message: '<img src=x onerror="alert(1)">顾清（guqing）：<b>原文</b>' },
  {
    message: '顾清（guqing）：扣除 3 分钟',
    parts: ['顾清（guqing）：<b>文字</b>；', { member: { id: 'sso-0', displayName: '顾清', username: 'gone' } },
      '；', { member: { displayName: '顾清（guqing）', username: 'unlisted' } }, '；', { member: { displayName: '顾清', username: '' } }],
  },
  {
    message: '时长调整',
    parts: [{ member: longName }, '使用', { card: { id: 'future', name: 'LONG'.repeat(22), rarity: 'SSR' } },
      '；', { deltaSeconds: 61 }, '；', { deltaSeconds: -25 }, '；', { deltaSeconds: 0 }],
  },
  { message: `未识别成员（${'old.handle'.repeat(26)}）：防御成功` },
].map((event, i) => ({ ...event, id: `edge-${i}`, at: '2026-12-15T16:48:00', kind: 'use' }));

const root = createRoot(document.getElementById('root'));
window.renderActivity = (theme, view = 'events') => {
  document.documentElement.dataset.theme = theme;
  root.render(
    <UIProvider locale="zh-CN" colorScheme={theme}>
      <main className={styles.page}>
        <CardActivityList events={{ events, edgeCases, empty: [] }[view]} collection={collection} />
      </main>
    </UIProvider>,
  );
};
window.renderActivity('light');
