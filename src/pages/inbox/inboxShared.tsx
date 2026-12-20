import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';

import { PunchReceiptState } from '../../shared/business-enums';

import { openMeetingDocument } from '@/services/meetingDocument';

import { ApprovalState, NotificationKind, OrbitNavKey } from '../../shared/business-enums';

import { GlassButton } from '@lec-space/ui/button';

/** 统一通知与公告中心：左侧「应用图标 + 名称」竖向频道列表，右侧实时消息流 / 审批卡片 / 富文本公告与 IM 全员已读回执。 */
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';

import { SubmitReportDialog } from '@/components/SubmitReportDialog';

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type JSX, type ReactNode } from 'react';

import { Avatar } from '@lec-space/ui/avatar';

import { Badge } from '@lec-space/ui/plain-badge';

import { Button, IconButton } from '@lec-space/ui/plain-button';

import { Card } from '@lec-space/ui/plain-card';

import { Empty } from '@lec-space/ui/empty';

import { Input } from '@lec-space/ui/input';

import { Callout } from '@lec-space/ui/callout';

import { SegmentedControl } from '@lec-space/ui/segmented-control';

import { activateSwitchOnEnter } from '@/components/ui/switchKeyboard';

import { GlassSwitch } from '@lec-space/ui/switch';

import { Switch } from '@lec-space/ui/plain-switch';

import { Tag } from '@lec-space/ui/tag';

import { BookOpen, Check, Clock3, Trash2 } from '@lec-space/icons';

import {
  ArrowRight,
  ArrowUpRight,
  BellRing,
  Bold,
  CheckCheck,
  Code,
  Code2,
  ExternalLink,
  Eye,
  FileText,
  Gamepad2,
  GitCommitHorizontal,
  GitCompareArrows,
  Globe,
  HardDrive,
  Heading2,
  ImagePlus,
  Inbox,
  Italic,
  Link2,
  List,
  ListOrdered,
  Megaphone,
  Pencil,
  Pin,
  Plus,
  Quote,
  Rocket,
  Rss,
  ShieldCheck,
  Underline,
  Users,
  Bot,
  X,
} from 'lucide-react';

import { parseBotPayload } from '@/services/botPayload';

import { parseBlogUrl } from '@shared/blogUrl';

import { MemberMention, MemberMentionList, type MemberMentionHint } from '@/components/MemberMention';

import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';

import { getOrbitClient } from '@/services/orbitClient';

import {
  orbitServerApi,
  type OrbitAnnouncement,
  type OrbitAnnouncementReceipts,
  type OrbitNotificationItem,
} from '@/services/orbitServerApi';

import { notifyToast } from '@/services/orbitToast';

import { useOrbitStore } from '@/stores/useOrbitStore';

import { getKnownAppDisplayName, parseNotificationReleaseDetail } from './releaseMeta';

import { OrbitAlertDialog, OrbitContextMenu, OrbitGlassPopover } from '@/components/ui';

import { ContextMenuTrigger, ContextMenuItem, ContextMenuContent } from '@lec-space/ui/context-menu';

import { GlassPopoverTrigger, GlassPopoverContent } from '@lec-space/ui/popover';

import { Progress, ProgressTrack, ProgressIndicator } from '@lec-space/ui/progress';

import { Statistic } from '@lec-space/ui/statistic';

import { Skeleton } from '@lec-space/ui/skeleton';

import { Field, FieldLabel, FieldError } from '@lec-space/ui/field';

import { validateAnnouncementLink } from './announcementLink';

import { APP_CHANNELS, type AppChannelMeta, type ChannelKey } from './inboxChannels';

import styles from './Inbox.module.css';



export const SOURCE_LABELS: Record<string, string> = {
  'orbit-bot': '推送 Bot',
  'lec-doc': '乐程云文档',
  'lec-blog': '成员博客',
  'lec-punch': '考勤打卡',
  'lecpunch-api': '考勤打卡 API',
  'lecpunch-web': '考勤打卡前端',
  'lec-drive': '云盘素材',
  'lec-oj': '在线判题',
  'lec-oj-judge': '判题评测机',
  'lec-sso': '统一身份',
  'lec-website': '乐程官网',
  'lec-orbit-server': 'Orbit 服务端',
  orbit: 'Orbit 伴程',
  'lec-orbit': 'Orbit 伴程',
};

export function resolveSourceVisual(sourceApp: string): { icon: ReactNode; accentClass: string } {
  const s = sourceApp.trim().toLowerCase();
  if (s === 'lec-website' || s.includes('website')) {
    return { icon: <Globe size={14} />, accentClass: 'iconWebsite' };
  }
  const chMeta = APP_CHANNELS.find((c) => c.id === normalizeSourceChannel(sourceApp));
  return {
    icon: chMeta?.icon ?? <Inbox size={13} />,
    accentClass: chMeta?.accentClass ?? 'iconAll',
  };
}

export function normalizeSourceChannel(sourceApp: string): ChannelKey {
  const s = sourceApp.trim().toLowerCase();
  if (s === 'orbit-bot') return s;
  if (s === 'lec-doc' || s.startsWith('lec-doc-') || s.startsWith('lecdoc')) return 'lec-doc';
  if (s === 'lec-blog') return 'lec-blog';
  if (s === 'lec-punch' || s.startsWith('lec-punch-') || s.startsWith('lecpunch')) return 'lec-punch';
  if (s === 'lec-drive' || s.startsWith('lec-drive-') || s.startsWith('lecdrive')) return 'lec-drive';
  if (s === 'lec-oj' || s.startsWith('lec-oj-') || s.startsWith('lecoj')) return 'lec-oj';
  if (s === 'lec-sso' || s.startsWith('lec-sso-') || s.startsWith('lecsso')) return 'lec-sso';
  if (s === 'orbit' || s.startsWith('lec-orbit')) return 'orbit';
  return 'orbit';
}

export const BOT_LEVEL_TONE: Record<'info' | 'success' | 'warning' | 'error', 'brand' | 'success' | 'warning' | 'danger'> = {
  info: 'brand',
  success: 'success',
  warning: 'warning',
  error: 'danger',
};

export function BotMetadata({ item }: { item: OrbitNotificationItem }) {
  if (item.sourceApp !== 'orbit-bot') return null;
  const { botName, level, url } = parseBotPayload(item.payload);
  return (
    <div className={styles.botMeta}>
      {botName && <Tag className={styles.botName} size="sm">{botName}</Tag>}
      <Tag size="sm" tone={BOT_LEVEL_TONE[level]}>{level}</Tag>
      {url && <Button size="sm" onClick={() => void getOrbitClient().system.openExternal(url)}>打开链接</Button>}
    </div>
  );
}

export function sourceTagLabel(sourceApp: string): string {
  return SOURCE_LABELS[sourceApp.trim().toLowerCase()] ?? sourceApp;
}
