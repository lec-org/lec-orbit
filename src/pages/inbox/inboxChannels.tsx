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
import styles from './Inbox.module.css';


export type ChannelKey =
  | 'ALL'
  | 'announcements'
  | 'lec-doc'
  | 'lec-blog'
  | 'lec-punch'
  | 'lec-drive'
  | 'lec-oj'
  | 'lec-sso'
  | 'orbit-bot'
  | 'orbit';

export interface AppChannelMeta {
  id: ChannelKey;
  name: string;
  subtitle: string;
  icon: ReactNode;
  accentClass: string;
  group: 'overview' | 'apps';
}

export const APP_CHANNELS: readonly AppChannelMeta[] = [
  {
    id: 'ALL',
    name: '全部消息',
    subtitle: '聚合所有应用动态',
    icon: <Inbox size={15} />,
    accentClass: 'iconAll',
    group: 'overview',
  },
  {
    id: 'announcements',
    name: '工作室公告',
    subtitle: '工作室发布 · 已读回执',
    icon: <Megaphone size={15} />,
    accentClass: 'iconAnn',
    group: 'overview',
  },
  {
    id: 'orbit-bot', name: '推送 Bot', subtitle: '个人 Bot · 桌宠推送',
    icon: <Bot size={15} />, accentClass: 'iconBot', group: 'apps',
  },
  {
    id: 'lec-doc',
    name: '乐程云文档',
    subtitle: 'LecDoc · 权限审批',
    icon: <BookOpen size={15} />,
    accentClass: 'iconDoc',
    group: 'apps',
  },
  {
    id: 'lec-punch',
    name: '考勤打卡',
    subtitle: 'LecPunch · 考核提醒',
    icon: <Clock3 size={15} />,
    accentClass: 'iconPunch',
    group: 'apps',
  },
  {
    id: 'lec-blog',
    name: '成员博客',
    subtitle: '博客文章更新',
    icon: <Rss size={15} />,
    accentClass: 'iconBlog',
    group: 'apps',
  },
  {
    id: 'lec-drive',
    name: '云盘素材',
    subtitle: 'LecDrive · 资源更新',
    icon: <HardDrive size={15} />,
    accentClass: 'iconDrive',
    group: 'apps',
  },
  {
    id: 'lec-oj',
    name: '在线判题',
    subtitle: 'LecOJ · 题库与竞赛',
    icon: <Code2 size={15} />,
    accentClass: 'iconOj',
    group: 'apps',
  },
  {
    id: 'lec-sso',
    name: '统一身份',
    subtitle: 'LecSSO · 安全提醒',
    icon: <ShieldCheck size={15} />,
    accentClass: 'iconSso',
    group: 'apps',
  },
  {
    id: 'orbit',
    name: 'Orbit 伴程',
    subtitle: '客户端更新与提醒',
    icon: <img src="./icon.png" alt="" style={{ width: '100%', height: '100%', display: 'block' }} />,
    accentClass: 'iconOrbit',
    group: 'apps',
  },
];

