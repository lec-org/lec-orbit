import { Empty } from '@lec-space/ui/empty';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { ArrowDown, ArrowUp, Clock, Gift, LayoutGrid, Shield, Sparkles, Users, Wand2 } from 'lucide-react';
import { useState } from 'react';
import type { StudioMemberCard } from '@shared/ipc';
import type { CardEventPart, CardGameEvent, CardGameView, CardRarity } from '@shared/punch';
import { MemberMention } from '@/components/MemberMention';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { useOrbitStore } from '@/stores/useOrbitStore';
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

// 仅识别旧回执的目标、反弹对象、赠送者和施卡者，不在引号、HTML 或任意姓名后缀里找人。
const legacyMention = /「[^「」]*」|(^收到了? *|^|[。；]|：反弹至 *)([^（）「」；：。，\r\n]+)（([^（）\s]+)）(?=：|，|(?:对你)?使用| *赠送|$)/gu;

function legacyParts(message: string, directory: Map<string, StudioMemberCard | null>): CardEventPart[] {
  if (!directory.size || /[<>]/.test(message)) return [message];
  const parts: CardEventPart[] = [];
  let cursor = 0;
  for (const match of message.matchAll(legacyMention)) {
    const [token, prefix, displayName, username] = match;
    if (!username || directory.get(username.toLowerCase())?.name?.trim() !== displayName) continue;
    parts.push(message.slice(cursor, match.index + prefix.length), { member: { username, displayName } });
    cursor = match.index + token.length;
  }
  parts.push(message.slice(cursor));
  return parts;
}

function cardLabel(name: string, rarity: CardRarity, key: number) {
  return <span key={key} className={`${styles.rarityChip} ${styles[`rarityChip${rarity}`]}`} title={`${rarity} · ${name}`}>「{name}」</span>;
}

function timeChange(text: string, negative: boolean, key: number) {
  return <strong key={key} className={negative ? styles.eventLoss : styles.eventGain}>{text}</strong>;
}

export function CardActivityList({ events, collection }: Pick<CardGameView, 'events' | 'collection'>) {
  const members = useOrbitStore((s) => s.studioMembers);
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const directory = new Map<string, StudioMemberCard | null>();
  for (const member of members) {
    const handle = member.username?.trim().toLowerCase();
    if (handle) directory.set(handle, directory.has(handle) ? null : member);
  }
  const rarities = new Map<string, CardRarity>();
  for (const card of collection) {
    if (card.name) rarities.set(card.name, card.rarity);
  }

  function renderPart(part: CardEventPart, key: number) {
    if (typeof part === 'string') {
      // 旧文案和新回执的效果说明都可能含卡名或时长；纯文字只着色，不生成链接。
      const detail = /(「[^「」\r\n]*」|(?<=^|[：。，；])(?:增加|扣除|获得) *\d+(?:\.\d+)? *(?:分钟|小时|秒))/gu;
      return part.split(detail).map((text, i) => {
        if (i % 2 === 0) return text;
        if (text.startsWith('「')) {
          const name = text.slice(1, -1);
          const rarity = rarities.get(name);
          return rarity ? cardLabel(name, rarity, i) : text;
        }
        return /[1-9]/.test(text) ? timeChange(text, text.startsWith('扣除'), i) : text;
      });
    }
    if ('card' in part) return cardLabel(part.card.name, part.card.rarity, key);
    if ('member' in part) {
      const { username, displayName } = part.member;
      const member = directory.get(username.trim().toLowerCase());
      if (!member) return displayName && username && displayName !== username
        ? `${displayName}（${username}）` : displayName || username || '未知成员';
      // 不传 name、考勤 ID 或兜底名片，避免目录失配时跳到同名成员。
      return <MemberMention key={key} className={styles.eventMention} handle={member.username} onSelectMember={setProfile} />;
    }
    if (!part.deltaSeconds) return '时长不变';
    const negative = part.deltaSeconds < 0;
    const minutes = Math.floor(Math.abs(part.deltaSeconds) / 60);
    const seconds = Math.abs(part.deltaSeconds) % 60;
    const duration = seconds ? `${minutes ? `${minutes} 分 ` : ''}${seconds} 秒` : `${minutes} 分钟`;
    return timeChange(`${negative ? '扣除' : '增加'} ${duration}`, negative, key);
  }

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
                {ev.draw ? <DrawDetails draw={ev.draw} /> : (
                  <p className={styles.eventMsg}>
                    {(ev.parts?.length ? ev.parts : legacyParts(ev.message, directory)).map(renderPart)}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
    </Card>
  );
}
