import { Empty } from '@lec-space/ui/empty';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { ArrowDown, ArrowUp, Clock, Gift, LayoutGrid, Shield, Sparkles, Users, Wand2 } from 'lucide-react';
import type { CardGameEvent } from '@shared/punch';
import styles from './PunchCards.module.css';

const EVENT_TYPES = {
  draw: ['抽卡', Sparkles],
  gift: ['赠送', Gift],
  use: ['使用卡牌', Wand2],
  fuse: ['融卡', ArrowUp],
  split: ['拆卡', ArrowDown],
  'fuse-batch': ['批量融卡', LayoutGrid],
  defense: ['防御', Shield],
  interaction: ['互动', Users],
  other: ['卡牌动态', Clock],
} as const;

const eventTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function DrawDetails({ draw }: { draw: NonNullable<CardGameEvent['draw']> }) {
  const groups = new Map<string, { card: typeof draw.cards[number]; quantity: number }>();
  for (const card of draw.cards) {
    const group = groups.get(card.id);
    if (group) group.quantity += 1;
    else groups.set(card.id, { card, quantity: 1 });
  }

  return (
    <div className={styles.eventDraw}>
      {draw.count > 1 && <span>共 {draw.count} 张</span>}
      {draw.ssrPity && <Tag tone="warning">SSR 保底</Tag>}
      {draw.radianceCount > 0 && <Tag tone="brand">捕获明光 {draw.radianceCount} 次</Tag>}
      <ul aria-label="抽到的卡牌" className={styles.eventCards}>
        {Array.from(groups.values(), ({ card, quantity }) => (
          <li key={card.id}>
            <span className={`${styles.rarityChip} ${styles[`rarityChip${card.rarity}`]}`}>{card.rarity}</span>
            <span>{card.name}</span>
            {quantity > 1 && <span className={styles.qtyBadge}>×{quantity}</span>}
          </li>
        ))}
      </ul>
      {draw.fromCatalog && <span className={styles.eventTime}>稀有度按当前图鉴显示</span>}
    </div>
  );
}

export function CardActivityList({ events }: { events: CardGameEvent[] }) {
  return (
    <Card className={styles.eventsCard}>
      {events.length === 0 ? (
        <Empty title="暂无卡牌动态" description="抽卡、赠送或使用卡牌后，记录会出现在这里。" />
      ) : (
        <ol className={styles.eventList} aria-label="近期卡牌动态">
          {events.map((ev) => {
            const kind = ev.draw ? 'draw' : ev.kind;
            const [label, Icon] = kind && Object.hasOwn(EVENT_TYPES, kind) ? EVENT_TYPES[kind] : EVENT_TYPES.other;
            const timestamp = Date.parse(ev.at);
            const drawLabel = ev.draw?.count === 10 ? '十连抽卡' : '单抽';
            return (
              <li key={ev.id} className={styles.eventRow}>
                <span className={styles.eventIcon} aria-hidden="true"><Icon size={16} /></span>
                <div className={styles.eventMeta}>
                  <strong>{ev.draw ? drawLabel : label}</strong>
                  {Number.isFinite(timestamp) ? (
                    <time dateTime={ev.at} className={styles.eventTime}>{eventTime.format(timestamp)}</time>
                  ) : (
                    <span className={styles.eventTime}>时间未知</span>
                  )}
                </div>
                {ev.draw ? <DrawDetails draw={ev.draw} /> : <p className={styles.eventMsg}>{ev.message}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
