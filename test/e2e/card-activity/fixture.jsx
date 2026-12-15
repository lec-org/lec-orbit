import React from 'react';
import { createRoot } from 'react-dom/client';
import { UIProvider } from '@lec-space/ui/provider';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { CardActivityList } from '../../../src/pages/punch-cards/CardActivityList';
import styles from '../../../src/pages/punch-cards/PunchCards.module.css';

const speed = { id: 'card-01', name: '加速', rarity: 'N' };
const shield = { id: 'card-04', name: '仁王盾', rarity: 'N' };
const capsule = { id: 'card-22', name: '时间胶囊', rarity: 'R' };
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
    id: 'use', at: '2026-12-15T15:08:00', kind: 'use',
    message: '已使用「加时卡」。林清扬（linqingyang.researchanddevelopment）：增加 30 分钟；周予安（zhouyuan）：铁索连环生效，增加 30 分钟。',
  },
  { id: 'gift', at: '2026-12-15T13:02:00', kind: 'gift', message: '收到了顾清（guqing）赠送的「加速」。' },
  { id: 'batch', at: '2026-12-15T10:21:00', kind: 'fuse-batch', message: '成功 2 组，失败 1 组。' },
  { id: 'fuse', at: '2026-12-14T20:15:00', kind: 'fuse', message: '融卡成功，获得「反弹」。' },
  { id: 'split', at: '2026-12-14T16:26:00', kind: 'split', message: '拆卡成功，获得「仁王盾」和「加速」。' },
  { id: 'defense', at: '2026-12-14T12:20:00', kind: 'defense', message: '已自动消耗「仁王盾」成功防御。' },
  { id: 'interaction', at: '2026-12-14T11:10:00', kind: 'interaction', message: '林清扬（linqingyang）对你使用了「加时卡」。' },
  { id: 'partial', at: '2026-12-13T17:01:00', kind: 'draw', message: '抽卡成功' },
  { id: 'legacy', at: '2026-12-12T15:22:00', message: '已使用「再来亿次」，获得 2 次额外抽卡机会。' },
  { id: 'old-reward', at: 'not-a-date', kind: 'legacy-reward', message: '已领取本周奖励。' },
];

const root = createRoot(document.getElementById('root'));
window.renderActivity = (theme, empty = false) => {
  document.documentElement.dataset.theme = theme;
  root.render(
    <UIProvider locale="zh-CN" colorScheme={theme}>
      <main className={styles.page}>
        <CardActivityList events={empty ? [] : events} />
      </main>
    </UIProvider>,
  );
};
window.renderActivity('light');
