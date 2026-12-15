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

type ChannelKey =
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

interface AppChannelMeta {
  id: ChannelKey;
  name: string;
  subtitle: string;
  icon: ReactNode;
  accentClass: string;
  group: 'overview' | 'apps';
}

const APP_CHANNELS: readonly AppChannelMeta[] = [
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

const SOURCE_LABELS: Record<string, string> = {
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

function resolveSourceVisual(sourceApp: string): { icon: ReactNode; accentClass: string } {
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

function normalizeSourceChannel(sourceApp: string): ChannelKey {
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

const BOT_LEVEL_TONE: Record<'info' | 'success' | 'warning' | 'error', 'brand' | 'success' | 'warning' | 'danger'> = {
  info: 'brand',
  success: 'success',
  warning: 'warning',
  error: 'danger',
};

function BotMetadata({ item }: { item: OrbitNotificationItem }) {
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

function sourceTagLabel(sourceApp: string): string {
  return SOURCE_LABELS[sourceApp.trim().toLowerCase()] ?? sourceApp;
}

export function InboxPage(): JSX.Element {
  const scope = useOrbitStore((s) => `${s.authEpoch}:${s.auth.authenticated}:${s.auth.profile?.subject ?? ''}`);
  return <InboxContent key={scope} />;
}

function InboxContent(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const canManageAnnouncements = hasOrbitPermission(auth, OrbitPermission.AnnouncementManage);
  const punchNotifications = useOrbitStore((s) => s.notifications);
  const ackPunchNotification = useOrbitStore((s) => s.ackNotification);
  const orbitServerOnline = useOrbitStore((s) => s.orbitServerOnline);
  const orbitAnnouncements = useOrbitStore((s) => s.orbitAnnouncements);
  const orbitNotifications = useOrbitStore((s) => s.orbitNotifications);
  const refreshOrbitCenter = useOrbitStore((s) => s.refreshOrbitCenter);
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const refreshStudioMembers = useOrbitStore((s) => s.refreshStudioMembers);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);
  const openBlogTarget = useOrbitStore((s) => s.openBlogTarget);
  const acceptHubRoomInvite = useOrbitStore((s) => s.acceptHubRoomInvite);
  const denyHubRoomInvite = useOrbitStore((s) => s.denyHubRoomInvite);

  const [activeChannel, setActiveChannel] = useState<ChannelKey>('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);

  // 公告详情弹窗（打开后自动触发 IM 已读回执）
  const [viewingAnn, setViewingAnn] = useState<OrbitAnnouncement | null>(null);
  // 通知 / 发布更新详情弹窗（点击任意消息卡片打开）
  const [viewingNotif, setViewingNotif] = useState<(OrbitNotificationItem & { legacyPunch?: boolean }) | null>(
    null,
  );

  // IM 全员已读/未读名单弹窗（所有成员可见）
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptsData, setReceiptsData] = useState<OrbitAnnouncementReceipts | null>(null);
  const [receiptsTab, setReceiptsTab] = useState<'read' | 'unread'>('read');
  const [reminding, setReminding] = useState(false);

  // 富文本公告编辑器弹窗
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorTitle, setEditorTitle] = useState('');
  const [editorPinned, setEditorPinned] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorUploadingImg, setEditorUploadingImg] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<OrbitAnnouncement | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const [linkError, setLinkError] = useState('');
  const editorRange = useRef<Range | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void refreshOrbitCenter();
    if (studioMembers.length === 0) {
      void refreshStudioMembers();
    }
  }, [refreshOrbitCenter, refreshStudioMembers, studioMembers.length]);

  // 成员打开公告详情后自动记录已读回执（幂等 + WS 实时广播全员刷新计数）
  useEffect(() => {
    if (!viewingAnn || viewingAnn.isReadByMe) return;
    const timer = setTimeout(() => {
      void orbitServerApi
        .markAnnouncementRead(viewingAnn.id)
        .then((res) => {
          setViewingAnn((prev) =>
            prev && prev.id === viewingAnn.id
              ? { ...prev, isReadByMe: true, readCount: res.readCount, totalCount: res.totalCount }
              : prev,
          );
        })
        .catch(() => undefined);
    }, 600);
    return () => clearTimeout(timer);
  }, [viewingAnn]);

  const receiptRequest = useRef<{ announcementId: string } | null>(null);
  useEffect(() => () => { receiptRequest.current = null; }, []);

  const closeReceipts = () => {
    receiptRequest.current = null;
    setReceiptsOpen(false);
    setReceiptsData(null);
    setReceiptsLoading(false);
    setReminding(false);
  };

  const openReceiptsModal = async (annId: string) => {
    setReceiptsData(null);
    // 每次打开都创建独立标识，同一公告关闭后再打开也不会复用旧请求。
    const request = { announcementId: annId };
    receiptRequest.current = request;
    setReminding(false);
    setReceiptsOpen(true);
    setReceiptsLoading(true);
    setReceiptsTab('read');
    try {
      const data = await orbitServerApi.getAnnouncementReceipts(annId);
      if (receiptRequest.current !== request) return;
      if (data.announcementId !== annId) throw new Error('公告回执不匹配，请重新打开。');
      setReceiptsData(data);
    } catch (err) {
      if (receiptRequest.current !== request) return;
      notifyToast({
        tone: 'error',
        title: '获取已读清单失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
      closeReceipts();
    } finally {
      if (receiptRequest.current === request) setReceiptsLoading(false);
    }
  };

  const handleRemindUnread = async () => {
    const request = receiptRequest.current;
    if (!canManageAnnouncements || !receiptsData || reminding || request?.announcementId !== receiptsData.announcementId) return;
    setReminding(true);
    try {
      const res = await orbitServerApi.remindUnread(request.announcementId);
      if (receiptRequest.current !== request) return;
      notifyToast({
        tone: 'success',
        title: '提醒已发送',
        description:
          res.remindedCount > 0
            ? `已向 ${res.remindedCount} 位未读成员发送 Orbit 提醒。`
            : '全员均已阅读该公告，无需提醒。',
      });
    } catch (err) {
      if (receiptRequest.current !== request) return;
      notifyToast({
        tone: 'error',
        title: '发送提醒失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    } finally {
      if (receiptRequest.current === request) setReminding(false);
    }
  };

  const openEditor = (existing?: OrbitAnnouncement) => {
    editorRange.current = null;
    setLinkOpen(false);
    setEditingId(existing?.id ?? null);
    setEditorTitle(existing?.title ?? '');
    setEditorPinned(existing?.pinned ?? false);
    setEditorError(null);
    setEditorOpen(true);
    setTimeout(() => {
      if (editorRef.current) {
        editorRef.current.innerHTML = existing?.contentHtml ?? '<p></p>';
        editorRef.current.focus();
      }
    }, 30);
  };

  const execEditorCmd = (cmd: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
  };

  /** 工具栏接管焦点前保存编辑区选区，键盘进入弹层也能替换原来选中的文字。 */
  const rememberSelection = () => {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editorRef.current?.contains(range.commonAncestorContainer)) editorRange.current = range.cloneRange();
  };

  const insertLink = () => {
    const result = validateAnnouncementLink(linkDraft);
    if ('error' in result) { setLinkError(result.error); return; }
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection) return;
    editor.focus();
    let range = editorRange.current;
    if (!range || !editor.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    selection.removeAllRanges();
    selection.addRange(range);
    if (range.collapsed) {
      const anchor = document.createElement('a');
      anchor.href = result.href;
      anchor.textContent = result.href;
      document.execCommand('insertHTML', false, anchor.outerHTML);
    } else {
      document.execCommand('createLink', false, result.href);
    }
    rememberSelection();
    setLinkOpen(false);
  };

  const handleImageFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditorUploadingImg(true);
    setEditorError(null);
    try {
      const url = await orbitServerApi.uploadAnnouncementImage(file);
      execEditorCmd('insertImage', url);
      notifyToast({ tone: 'success', title: '图片已上传至统一 RustFS', description: url });
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : '上传插图失败');
    } finally {
      setEditorUploadingImg(false);
    }
  };

  const handleSaveAnnouncement = async () => {
    const title = editorTitle.trim();
    const html = editorRef.current?.innerHTML?.trim() ?? '';
    if (!title || !html || html === '<p></p>' || html === '<br>') {
      setEditorError('请填写公告标题与正文内容。');
      return;
    }
    setEditorSaving(true);
    setEditorError(null);
    try {
      if (editingId) {
        await orbitServerApi.updateAnnouncement(editingId, {
          title,
          contentHtml: html,
          pinned: editorPinned,
        });
        notifyToast({ tone: 'success', title: '公告已更新并实时推送' });
      } else {
        await orbitServerApi.createAnnouncement({
          title,
          contentHtml: html,
          pinned: editorPinned,
        });
        notifyToast({ tone: 'success', title: '公告已发布并推送给全员' });
      }
      setEditorOpen(false);
      await refreshOrbitCenter({ afterWrite: true });
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : '保存公告失败');
    } finally {
      setEditorSaving(false);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    await orbitServerApi.deleteAnnouncement(id);
    if (viewingAnn?.id === id) setViewingAnn(null);
    notifyToast({ tone: 'info', title: '公告已撤回删除' });
    await refreshOrbitCenter({ afterWrite: true });
  };

  const handleMarkOrbitNotifRead = async (id: string) => {
    try {
      await orbitServerApi.markNotificationRead(id);
      await refreshOrbitCenter({ afterWrite: true });
    } catch {
      // 忽略瞬时错误
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await orbitServerApi.markAllNotificationsRead();
      await refreshOrbitCenter({ afterWrite: true });
      notifyToast({ tone: 'success', title: '已全部标为已读' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '操作失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  };

  const handleApprovalDecision = async (
    notif: OrbitNotificationItem,
    decision: 'approve' | 'deny',
  ) => {
    setBusyActionId(`${notif.id}:${decision}`);
    try {
      await orbitServerApi.handleNotificationAction(notif.id, decision);
      notifyToast({
        tone: decision === 'approve' ? 'success' : 'info',
        title: decision === 'approve' ? '已同意编辑权限' : '已拒绝该申请',
        description:
          decision === 'approve'
            ? '已自动为对方授予云文档编辑权并回推通知。'
            : '已通知申请人审批结果。',
      });
      await refreshOrbitCenter({ afterWrite: true });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '审批操作失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  // 合并 Orbit Go 后端通知 + LecPunch 既有考勤通知
  const allNotifications = useMemo(() => {
    const punchMapped: Array<OrbitNotificationItem & { legacyPunch?: boolean }> =
      punchNotifications.map((p) => ({
        id: `punch:${p.id}`,
        sourceApp: 'lec-punch',
        eventType: p.type || 'punch.notice',
        title: p.title,
        body: p.body,
        payload: { legacyId: p.id },
        isRead: p.status === PunchReceiptState.Acknowledged || p.status === 'read',
        createdAt: p.createdAt,
        legacyPunch: true,
      }));
    const combined: Array<OrbitNotificationItem & { legacyPunch?: boolean }> = [
      ...orbitNotifications,
      ...punchMapped,
    ];
    combined.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return combined;
  }, [orbitNotifications, punchNotifications]);

  // 计算每个应用频道的未读角标数
  const unreadByChannel = useMemo(() => {
    const counts: Record<ChannelKey, number> = {
      ALL: 0,
      announcements: 0,
      'lec-doc': 0,
      'lec-blog': 0,
      'lec-punch': 0,
      'lec-drive': 0,
      'lec-oj': 0,
      'lec-sso': 0,
      'orbit-bot': 0,
      orbit: 0,
    };
    counts.announcements = orbitAnnouncements.filter((a) => !a.isReadByMe).length;
    for (const n of allNotifications) {
      if (n.isRead) continue;
      counts.ALL += 1;
      const key = normalizeSourceChannel(n.sourceApp);
      if (key in counts) {
        counts[key] += 1;
      }
    }
    return counts;
  }, [allNotifications, orbitAnnouncements]);

  const visibleNotifications = useMemo(() => {
    return allNotifications.filter((item) => {
      if (unreadOnly && item.isRead) return false;
      if (activeChannel !== 'ALL' && activeChannel !== 'announcements') {
        if (normalizeSourceChannel(item.sourceApp) !== activeChannel) return false;
      }
      return true;
    });
  }, [allNotifications, activeChannel, unreadOnly]);

  // 预计算发版摘要映射，避免在长列表逐行渲染中重复执行 O(N) 全表回溯
  const releaseDetailById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof parseNotificationReleaseDetail>>();
    for (const item of visibleNotifications) {
      map.set(item.id, parseNotificationReleaseDetail(item, orbitNotifications));
    }
    return map;
  }, [visibleNotifications, orbitNotifications]);

  const currentMeta =
    APP_CHANNELS.find((c) => c.id === activeChannel) ?? APP_CHANNELS[0]!;
  const overviewChannels = APP_CHANNELS.filter((c) => c.group === 'overview');
  const appChannels = APP_CHANNELS.filter((c) => c.group === 'apps');

  const renderReceipts = () => {
    if (receiptsLoading) {
      return <Skeleton variant="text" lines={4} />;
    }
    if (receiptsData) {
      const renderReceiptMembers = () => {
        if ((receiptsTab === 'read' ? receiptsData.read : receiptsData.unread).length === 0) {
          return <Empty
            title={receiptsTab === 'read' ? '暂无人阅读' : '全员均已读'}
            description={
              receiptsTab === 'read' ? '等待成员打开查阅' : '所有工作室成员均已确认该公告'
            }
          />;
        }
        return (receiptsTab === 'read' ? receiptsData.read : receiptsData.unread).map((m) => (
          <div key={m.userId} className={styles.receiptRow}>
            <Avatar src={m.avatar} alt="" fallback={(m.displayName || m.username).slice(0, 1)} size="sm" />
            <div className={styles.receiptUserInfo}>
              <span className={styles.receiptUserName}>{m.displayName || m.username}</span>
              {m.username && <span className={styles.receiptUserHandle}>@{m.username}</span>}
            </div>
            {m.readAt ? (
              <span className={styles.receiptTime}>
                {new Date(m.readAt).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            ) : (
              <Tag tone="neutral">未读</Tag>
            )}
          </div>
        ));
      };
      return <div className={styles.receiptModalBody}>
        <div className={styles.receiptStats}>
          <Statistic label="已读" value={receiptsData.readCount} suffix="人" />
          <Statistic label="未读" value={receiptsData.unreadCount} suffix="人" />
        </div>
        <Progress aria-label="公告阅读进度" value={receiptsData.readCount} max={Math.max(1, receiptsData.totalCount)}>
          <ProgressTrack><ProgressIndicator /></ProgressTrack>
        </Progress>
        <div className={styles.receiptToolbar}>
          <SegmentedControl
            value={receiptsTab}
            onValueChange={(v) => setReceiptsTab(v as 'read' | 'unread')}
            options={[
              { value: 'read', label: `已读 (${receiptsData.readCount})` },
              { value: 'unread', label: `未读 (${receiptsData.unreadCount})` },
            ]}
          />
          {canManageAnnouncements && receiptsData.unreadCount > 0 && (
            <Button
              variant="primary"
              size="sm"
              icon={<BellRing size={13} />}
              disabled={reminding}
              onClick={() => void handleRemindUnread()}
            >
              提醒未读成员
            </Button>
          )}
        </div>

        <div className={styles.receiptList}>
          {renderReceiptMembers()}
        </div>
      </div>;
    }
    return null;
  };
  const resolveInboxPage = () => {
    if (activeChannel === 'announcements') {
      const renderAnnouncements = () => {
        if (orbitAnnouncements.length === 0) {
          return <Card>
            <Empty
              title="暂无工作室公告"
              description={
                canManageAnnouncements
                  ? '点击右上角「发布公告」，可使用富文本编辑并追踪全员已读/未读回执。'
                  : '工作室发布新公告后会第一时间推送到这里。'
              }
            />
          </Card>;
        }
        return orbitAnnouncements.map((ann) => (
          <Card key={ann.id} className={styles.annCard}>
            <div className={styles.annTop} onClick={() => setViewingAnn(ann)}>
              <div className={styles.annTitleRow}>
                {ann.pinned && (
                  <Tag tone="warning">
                    <Pin size={11} style={{ marginRight: 3 }} />
                    置顶
                  </Tag>
                )}
                {!ann.isReadByMe && <Badge dot aria-label="未读" title="未读" />}
                <h3 className={styles.annTitle}>{ann.title}</h3>
              </div>
              <p className={styles.annExcerpt}>{ann.contentText}</p>
            </div>

            <div className={styles.annFooter}>
              <div className={styles.annAuthor}>
                <MemberMention
                  size="small"
                  name={ann.authorName || '工作室'}
                  avatar={ann.authorAvatar}
                  onSelectMember={setProfileSeed}
                />
                <span className={styles.dotSep}>·</span>
                <span>{new Date(ann.createdAt).toLocaleString('zh-CN')}</span>
              </div>

              <div className={styles.annFooterRight}>
                <Button variant="ghost" size="sm"
                  type="button"
                  className={styles.receiptPill}
                  onClick={() => void openReceiptsModal(ann.id)}
                  title="查看全员已读 / 未读明细"
                >
                  <Eye size={13} />
                  <span>
                    {ann.readCount}/{ann.totalCount} 已读
                  </span>
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setViewingAnn(ann)}>
                  阅读全文
                </Button>
                {canManageAnnouncements && (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Pencil size={13} />}
                      onClick={() => openEditor(ann)}
                    >
                      编辑
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      icon={<Trash2 size={13} />}
                      onClick={() => setWithdrawTarget(ann)}
                    >
                      撤回
                    </Button>
                  </>
                )}
              </div>
            </div>
          </Card>
        ));
      };
      return <div className={styles.annList}>
        {renderAnnouncements()}
      </div>;
    }
    if (visibleNotifications.length === 0) {
      return <Card>
        <Empty
          title={`「${currentMeta.name}」暂无消息`}
          description="该应用发版更新、权限申请或实时动态会第一时间推送到这里。"
        />
      </Card>;
    }
    return <div>
      <ul className={styles.list}>
        {visibleNotifications.map((item) => {
          const isDocRequest = item.eventType === NotificationKind.DocEditRequest;
          const isRoomInvite = item.eventType === NotificationKind.HubRoomInvite;
          const roomLabel = isRoomInvite
            ? (typeof item.payload?.roomName === 'string' && item.payload.roomName.trim()) ||
            (typeof item.payload?.roomId === 'string' && item.payload.roomId.trim()) ||
            ''
            : '';
          const inviterName =
            typeof item.payload?.inviterName === 'string'
              ? item.payload.inviterName
              : undefined;
          const inviterUsername =
            typeof item.payload?.inviterUsername === 'string'
              ? item.payload.inviterUsername
              : undefined;
          const inviterAvatar =
            typeof item.payload?.inviterAvatar === 'string'
              ? item.payload.inviterAvatar
              : undefined;
          const pageUrl =
            typeof item.payload?.pageUrl === 'string' ? item.payload.pageUrl : undefined;
          const blogUrl = item.sourceApp === 'lec-blog' ? parseBlogUrl(item.payload?.postUrl ?? item.payload?.blogUrl) : null;
          const authorId = typeof item.payload?.userId === 'string' ? item.payload.userId : '';
          const visual = resolveSourceVisual(item.sourceApp);
          const release =
            releaseDetailById.get(item.id) ??
            parseNotificationReleaseDetail(item, orbitNotifications);
          const displayBody = release.commitTitle || item.body;
          const requesterName =
            typeof item.payload?.requesterName === 'string'
              ? item.payload.requesterName
              : undefined;
          const requesterUsername =
            typeof item.payload?.requesterUsername === 'string'
              ? item.payload.requesterUsername
              : undefined;
          const inlineMentions: MemberMentionHint[] = [];
          if (release.proposer) {
            inlineMentions.push({
              githubLogin: release.proposer.githubLogin,
              handle: release.proposer.handle,
              name: release.proposer.name,
              avatar: release.proposer.avatar,
              roleLabel: release.proposer.roleLabel ?? '需求',
            });
          }
          for (const c of release.contributors) {
            inlineMentions.push({
              githubLogin: c.githubLogin,
              handle: c.handle,
              name: c.name,
              avatar: c.avatar,
              roleLabel: c.roleLabel,
            });
          }
          if (inlineMentions.length === 0 && (inviterName || inviterUsername)) {
            inlineMentions.push({
              handle: inviterUsername,
              name: inviterName,
              avatar: inviterAvatar,
              roleLabel: '邀请人',
            });
          }
          if (inlineMentions.length === 0 && (requesterName || requesterUsername)) {
            inlineMentions.push({
              handle: requesterUsername,
              name: requesterName,
              roleLabel: '申请人',
            });
          }

          const needsPendingAction =
            (isDocRequest || isRoomInvite) && item.actionStatus === ApprovalState.Pending;

          const openNotifDetail = () => {
            setViewingNotif(item);
            if (!item.isRead && !item.legacyPunch && !needsPendingAction) {
              void handleMarkOrbitNotifRead(item.id);
            }
          };
          return (
            <li key={item.id}>
              <OrbitContextMenu avoidNativeView>
                <ContextMenuTrigger render={<Card className={styles.item} />} tabIndex={0} aria-label={item.title}>
                  <span className={`${styles.appIcon} ${styles.appIconLg} ${styles[visual.accentClass]}`}>
                    {visual.icon}
                  </span>
                  <div className={styles.itemMain}>
                    <div
                      role="button"
                      tabIndex={0}
                      className={styles.itemClickable}
                      onClick={openNotifDetail}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          openNotifDetail();
                        }
                      }}
                    >
                      <div className={styles.itemHead}>
                        <span className={styles.itemTitle}>{item.title}</span>
                        {activeChannel === 'ALL' && (
                          <Tag size="sm" tone="brand">
                            {sourceTagLabel(item.sourceApp)}
                          </Tag>
                        )}
                        {roomLabel && <span className={styles.shaPill}>房间 {roomLabel}</span>}
                        {release.isRelease && release.shortSha && (
                          <span className={styles.shaPill}>{release.shortSha}</span>
                        )}
                        {!item.isRead && <Badge dot aria-label="未读" title="未读" />}
                        {item.actionStatus === ApprovalState.Approved && (
                          <Tag size="sm" tone="success">
                            {isRoomInvite ? '已接受' : '已同意'}
                          </Tag>
                        )}
                        {item.actionStatus === ApprovalState.Denied && (
                          <Tag size="sm" tone="danger">
                            {isRoomInvite ? '已婉拒' : '已拒绝'}
                          </Tag>
                        )}
                        {item.actionStatus === ApprovalState.Expired && (
                          <Tag size="sm" tone="neutral">
                            已过期
                          </Tag>
                        )}
                      </div>
                      <p className={styles.itemBody}>{displayBody}</p>
                    </div>
                    <BotMetadata item={item} />
                    <div className={styles.itemMetaRow}>
                      <span className={styles.itemTime}>
                        {new Date(item.createdAt).toLocaleString('zh-CN')}
                      </span>
                      {release.isRelease && release.previousShortSha && release.shortSha && (
                        <span className={styles.itemDiffHint}>
                          {release.previousShortSha} → {release.shortSha}
                        </span>
                      )}
                      {inlineMentions.length > 0 && (
                        <MemberMentionList
                          size="small"
                          maxVisible={3}
                          hints={inlineMentions}
                          onSelectMember={setProfileSeed}
                        />
                      )}
                    </div>
                    <div className={styles.itemActions}>
                      {isRoomInvite && item.actionStatus === ApprovalState.Pending && (
                        <>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Gamepad2 size={14} />}
                            aria-busy={busyActionId === `${item.id}:join`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => {
                              setBusyActionId(`${item.id}:join`);
                              void acceptHubRoomInvite(item).finally(() => setBusyActionId(null));
                            }}
                          >
                            接受并进房
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            icon={<X size={14} />}
                            aria-busy={busyActionId === `${item.id}:deny-invite`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => {
                              setBusyActionId(`${item.id}:deny-invite`);
                              void denyHubRoomInvite(item).finally(() => setBusyActionId(null));
                            }}
                          >
                            婉拒
                          </Button>
                        </>
                      )}
                      {isRoomInvite && item.actionStatus === ApprovalState.Approved && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          disabled={Boolean(busyActionId)}
                          onClick={() => {
                            setBusyActionId(`${item.id}:rejoin`);
                            void acceptHubRoomInvite(item).finally(() => setBusyActionId(null));
                          }}
                        >
                          <Gamepad2 size={13} />
                          <span>重新进房</span>
                        </Button>
                      )}
                      {isDocRequest && item.actionStatus === ApprovalState.Pending && (
                        <>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Check size={14} />}
                            aria-busy={busyActionId === `${item.id}:approve`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => void handleApprovalDecision(item, 'approve')}
                          >
                            同意编辑
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            icon={<X size={14} />}
                            aria-busy={busyActionId === `${item.id}:deny`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => void handleApprovalDecision(item, 'deny')}
                          >
                            拒绝
                          </Button>
                        </>
                      )}
                      {pageUrl && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => {
                            if (item.eventType !== NotificationKind.StudioCalendarDocumentReady) {
                              setActiveTab(OrbitNavKey.Doc);
                              return;
                            }
                            void openMeetingDocument(pageUrl).catch(() => notifyToast({ tone: 'error', title: '打开会议文档失败' }));
                          }}
                        >
                          <span>查看文档</span>
                        </Button>
                      )}
                      {blogUrl && authorId.trim() && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => openBlogTarget(authorId, blogUrl.href)}
                        >
                          <BookOpen size={13} />
                          <span>前往阅读</span>
                        </Button>
                      )}
                      {release.isRelease && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={openNotifDetail}
                        >
                          <span>查看更新</span>
                        </Button>
                      )}
                      {!item.isRead && !needsPendingAction && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => {
                            if (item.legacyPunch) {
                              const rawId = String(item.payload?.legacyId ?? '');
                              if (rawId) void ackPunchNotification(rawId);
                            } else {
                              void handleMarkOrbitNotifRead(item.id);
                            }
                          }}
                        >
                          <Check size={13} />
                          <span>标为已读</span>
                        </Button>
                      )}
                    </div>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent><ContextMenuItem onClick={openNotifDetail}>查看消息详情</ContextMenuItem></ContextMenuContent>
              </OrbitContextMenu>
            </li>
          );
        })}
      </ul>
    </div>;
  };
  return (
    <div className={styles.splitPage}>
      {/* 左侧竖向「应用 Icon + 名称」频道列表 */}
      <aside className={styles.channelRail} aria-label="通知应用频道">
        <div className={styles.railHeader}>
          <h2 className={styles.railTitle}>通知中心</h2>
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>总览</div>
          {overviewChannels.map((ch) => {
            const count = unreadByChannel[ch.id];
            return (
              <Button variant="ghost" size="sm"
                key={ch.id}
                type="button"
                className={`${styles.channelItem} ${
                  activeChannel === ch.id ? styles.channelItemActive : ''
                }`}
                onClick={() => setActiveChannel(ch.id)}
              >
                <span className={`${styles.appIcon} ${styles[ch.accentClass]}`}>{ch.icon}</span>
                <span className={styles.channelText}>
                  <span className={styles.channelName}>{ch.name}</span>
                  <span className={styles.channelSub}>{ch.subtitle}</span>
                </span>
                {count > 0 && <Badge count={count} />}
              </Button>
            );
          })}
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>接入应用</div>
          {appChannels.map((ch) => {
            const count = unreadByChannel[ch.id];
            return (
              <Button variant="ghost" size="sm"
                key={ch.id}
                type="button"
                className={`${styles.channelItem} ${
                  activeChannel === ch.id ? styles.channelItemActive : ''
                }`}
                onClick={() => setActiveChannel(ch.id)}
              >
                <span className={`${styles.appIcon} ${styles[ch.accentClass]}`}>{ch.icon}</span>
                <span className={styles.channelText}>
                  <span className={styles.channelName}>{ch.name}</span>
                  <span className={styles.channelSub}>{ch.subtitle}</span>
                </span>
                {count > 0 && <Badge count={count} />}
              </Button>
            );
          })}
        </div>
      </aside>

      {/* 右侧内容区 */}
      <section className={styles.mainPane}>
        <header className={styles.paneHeader}>
          <div className={styles.paneTitleGroup}>
            <span className={`${styles.appIcon} ${styles.appIconLg} ${styles[currentMeta.accentClass]}`}>
              {currentMeta.icon}
            </span>
            <div>
              <h1 className={styles.heading}>{currentMeta.name}</h1>
              <p className={styles.subheading}>{currentMeta.subtitle}</p>
            </div>
          </div>

          <div className={styles.headerActions} onKeyDownCapture={activateSwitchOnEnter}>
            {auth.authenticated && <SubmitReportDialog />}
            {activeChannel === 'announcements' ? (
              canManageAnnouncements && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus size={14} />}
                  onClick={() => openEditor()}
                >
                  发布公告
                </Button>
              )
            ) : (
              <>
                <GlassSwitch className={styles.unreadToggle} label="仅未读" labelSide="left" size="sm"
                  checked={unreadOnly} onCheckedChange={setUnreadOnly} />
                {orbitNotifications.some((n) => !n.isRead) && (
                  <GlassButton
                    material="tinted"
                    size="sm"
                    iconPosition="start" icon={<CheckCheck size={14} />}
                    onClick={() => void handleMarkAllRead()}
                  >
                    全部已读
                  </GlassButton>
                )}
              </>
            )}
          </div>
        </header>

        {!orbitServerOnline && (
          <Callout tone="info">
            Orbit 实时通知服务暂未连接，当前优先展示已同步的本地考勤消息。
          </Callout>
        )}

        <div className={styles.paneBody}>
          {resolveInboxPage()}
        </div>
      </section>

      {/* 通知 / 发布更新详情弹窗 */}
      {(() => {
        const detail = viewingNotif
          ? parseNotificationReleaseDetail(viewingNotif, orbitNotifications)
          : null;
        const visual = viewingNotif ? resolveSourceVisual(viewingNotif.sourceApp) : null;
        const renderNotificationDetail = () => {
          if (!detail || !viewingNotif) return null;
          if (detail.isRelease) {
            const renderReleaseCommits = () => {
              if (detail.commits.length > 0) {
                return <ul className={styles.commitList}>
                  {detail.commits.map((c, idx) => (
                    <li key={`${c.sha || idx}`} className={styles.commitItem}>
                      <div className={styles.commitHead}>
                        {c.shortSha && <span className={styles.shaPill}>{c.shortSha}</span>}
                        <span className={styles.commitMsg}>{c.message.split('\n')[0]}</span>
                        {c.url && (
                          <Button variant="ghost" size="sm"
                            type="button"
                            className={styles.commitLinkBtn}
                            onClick={() => void getOrbitClient().system.openExternal(c.url!)}
                          >
                            查看 <ArrowUpRight size={12} />
                          </Button>
                        )}
                      </div>
                      {(c.authorLogin || c.author || c.committedAt) && (
                        <div className={styles.commitSub}>
                          {(c.authorLogin || c.author) && (
                            <MemberMention
                              size="small"
                              githubLogin={c.authorLogin}
                              name={c.author}
                              avatar={c.authorAvatar}
                              onSelectMember={setProfileSeed}
                            />
                          )}
                          {c.committedAt && (
                            <span>{new Date(c.committedAt).toLocaleString('zh-CN')}</span>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>;
              }
              if (detail.commitTitle) {
                return <div className={styles.changelogBox}>
                  <div className={styles.changelogTitle}>{detail.commitTitle}</div>
                  {detail.commitBody && (
                    <pre className={styles.changelogPre}>{detail.commitBody}</pre>
                  )}
                </div>;
              }
              return <div className={styles.changelogEmpty}>
                <p>{viewingNotif.body}</p>
                <span>
                  该次历史发布未附带提交正文，点击下方「查看本次 Commit」或「对比版本 Diff」可在 GitHub 查看完整代码改动与提交说明。
                </span>
              </div>;
            };
            return <>
              <div className={styles.releaseHero}>
                <div className={styles.releaseHeroTop}>
                  <div className={styles.releaseTitle}>{viewingNotif.title}</div>
                  <Tag tone="success">
                    <Rocket size={11} style={{ marginRight: 3 }} />
                    {detail.environment}
                  </Tag>
                </div>

                {detail.shortSha && (
                  <div className={styles.versionFlowRow}>
                    {detail.previousShortSha ? (
                      <>
                        <span className={styles.shaChipMuted}>{detail.previousShortSha}</span>
                        <ArrowRight size={13} className={styles.flowArrow} />
                        <span className={styles.shaChipActive}>{detail.shortSha}</span>
                      </>
                    ) : (
                      <span className={styles.shaChipActive}>Commit {detail.shortSha}</span>
                    )}
                    {detail.buildNumber && (
                      <Tag tone="neutral">构建 #{detail.buildNumber}</Tag>
                    )}
                    {(detail.authorLogin || detail.author) && (
                      <MemberMention
                        size="small"
                        githubLogin={detail.authorLogin}
                        name={detail.author}
                        avatar={detail.authorAvatar}
                        roleLabel="主提交"
                        onSelectMember={setProfileSeed}
                      />
                    )}
                    {typeof detail.filesChanged === 'number' && detail.filesChanged > 0 && (
                      <span className={styles.diffStatText}>
                        改动 {detail.filesChanged} 个文件
                        {typeof detail.additions === 'number' && (
                          <span className={styles.diffAdd}> +{detail.additions}</span>
                        )}
                        {typeof detail.deletions === 'number' && (
                          <span className={styles.diffDel}> -{detail.deletions}</span>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {(detail.proposer || detail.contributors.length > 0) && (
                <div className={styles.detailSection}>
                  <div className={styles.detailSectionTitle}>
                    <Users size={14} /> 参与成员与贡献者
                  </div>
                  <div className={styles.contributorBox}>
                    <MemberMentionList
                      size="md"
                      maxVisible={12}
                      hints={[
                        ...(detail.proposer
                          ? [
                            {
                              githubLogin: detail.proposer.githubLogin,
                              handle: detail.proposer.handle,
                              name: detail.proposer.name,
                              avatar: detail.proposer.avatar,
                              roleLabel: detail.proposer.roleLabel ?? '需求提出',
                            },
                          ]
                          : []),
                        ...detail.contributors.map((c) => ({
                          githubLogin: c.githubLogin,
                          handle: c.handle,
                          name: c.name,
                          avatar: c.avatar,
                          roleLabel:
                            c.roleLabel ??
                            (c.commits && c.commits > 1 ? `${c.commits} 次提交` : '代码贡献'),
                        })),
                      ]}
                      onSelectMember={setProfileSeed}
                    />
                    <span className={styles.contributorHint}>
                      已按 LecSSO 绑定的 GitHub 账号自动关联工作室成员，点击可查看个人名片
                    </span>
                  </div>
                </div>
              )}

              <div className={styles.detailSection}>
                <div className={styles.detailSectionTitle}>
                  <GitCommitHorizontal size={14} /> 更新内容
                </div>
                {renderReleaseCommits()}
              </div>

              <div className={styles.detailMetaGrid}>
                <div className={styles.metaCell}>
                  <span>应用标识</span>
                  <strong>{detail.appName}</strong>
                </div>
                {detail.version && (
                  <div className={styles.metaCell}>
                    <span>镜像版本</span>
                    <strong className={styles.monoText}>{detail.version}</strong>
                  </div>
                )}
                {detail.repo && (
                  <div className={styles.metaCell}>
                    <span>代码仓库</span>
                    <strong className={styles.monoText}>{detail.repo}</strong>
                  </div>
                )}
                {detail.triggeredBy && (
                  <div className={styles.metaCell}>
                    <span>触发方式</span>
                    <strong>{detail.triggeredBy}</strong>
                  </div>
                )}
              </div>

              <div className={styles.detailActionBar}>
                {detail.inAppTab && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const tab = detail.inAppTab!;
                      setViewingNotif(null);
                      setActiveTab(tab);
                    }}
                  >
                    在 Orbit 内打开
                  </Button>
                )}
                {detail.appUrl && (
                  <Button
                    variant={detail.inAppTab ? 'secondary' : 'primary'}
                    size="sm"
                    icon={<ExternalLink size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.appUrl!)}
                  >
                    访问线上应用
                  </Button>
                )}
                {detail.compareUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<GitCompareArrows size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.compareUrl!)}
                  >
                    对比版本 Diff
                  </Button>
                )}
                {detail.commitUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<GitCommitHorizontal size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.commitUrl!)}
                  >
                    查看本次 Commit
                  </Button>
                )}
                {detail.devtronUrl && hasOrbitPermission(auth, OrbitPermission.CapsulePublish) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ArrowUpRight size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.devtronUrl!)}
                  >
                    Devtron 控制台
                  </Button>
                )}
              </div>
            </>;
          }
          return <div className={styles.changelogBox}>
            <div className={styles.changelogTitle}>{viewingNotif.title}</div>
            <BotMetadata item={viewingNotif} />
            <p className={styles.itemBody} style={{ marginTop: 6 }}>
              {viewingNotif.body}
            </p>
          </div>;
        };
        const resolveOrbitModalDialogTitle = () => {
          if (viewingNotif && detail) {
            return <span className={styles.detailTitleWrap}>
              {visual && (
                <span className={`${styles.appIcon} ${styles.appIconSm} ${styles[visual.accentClass]}`}>
                  {visual.icon}
                </span>
              )}
              <span>{detail.isRelease ? `${getKnownAppDisplayName(detail.appName)} 发布详情` : viewingNotif.title}</span>
            </span>;
          }
          return '消息详情';
        };
        return (
          <OrbitModalDialog
            open={Boolean(viewingNotif && detail)}
            onOpenChange={(open) => !open && setViewingNotif(null)}
            size="md"
            title={
              resolveOrbitModalDialogTitle()
            }
            description={
              viewingNotif
                ? `${sourceTagLabel(viewingNotif.sourceApp)} · ${new Date(viewingNotif.createdAt).toLocaleString('zh-CN')}`
                : undefined
            }
            footer={
              <div className={styles.detailFooter}>
                <Button variant="primary" size="sm" onClick={() => setViewingNotif(null)}>
                  关闭
                </Button>
              </div>
            }
          >
            {viewingNotif && detail && (
              <div className={styles.detailBody}>
                {renderNotificationDetail()}

                {viewingNotif.payload && Object.keys(viewingNotif.payload).length > 0 && (
                  <details className={styles.rawPayloadDetails}>
                    <summary>查看原始推送数据（开发者排障）</summary>
                    <pre className={styles.rawPayloadPre}>
                      {JSON.stringify(viewingNotif.payload, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </OrbitModalDialog>
        );
      })()}

      {/* 公告阅读全文弹窗 */}
      <OrbitModalDialog
        open={Boolean(viewingAnn)}
        onOpenChange={(open) => !open && setViewingAnn(null)}
        size="lg"
        title={viewingAnn?.title ?? '公告详情'}
        description={
          viewingAnn
            ? `${viewingAnn.authorName} 发布于 ${new Date(viewingAnn.createdAt).toLocaleString('zh-CN')}`
            : undefined
        }
      >
        {viewingAnn && (
          <div className={styles.annDetailWrap}>
            <div
              className={styles.richContent}
              dangerouslySetInnerHTML={{ __html: viewingAnn.contentHtml }}
            />
            <div className={styles.annDetailFooter}>
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.receiptPill}
                onClick={() => void openReceiptsModal(viewingAnn.id)}
              >
                <Eye size={13} />
                <span>
                  {viewingAnn.readCount}/{viewingAnn.totalCount} 人已读 · 点击查看明细
                </span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => setViewingAnn(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </OrbitModalDialog>

      {/* IM 风格全员已读/未读清单弹窗（所有成员可见） */}
      <OrbitModalDialog
        open={receiptsOpen}
        transitionKey={receiptsTab}
        onOpenChange={(open) => { if (!open) closeReceipts(); }}
        size="md"
        title="公告阅读回执"
        description={
          receiptsData
            ? `共 ${receiptsData.totalCount} 位工作室成员 · ${receiptsData.readCount} 人已读，${receiptsData.unreadCount} 人未读`
            : '正在加载成员阅读回执…'
        }
      >
        {renderReceipts()}
      </OrbitModalDialog>

      {/* 富文本公告编辑器弹窗 */}
      <OrbitModalDialog
        open={canManageAnnouncements && editorOpen}
        onOpenChange={setEditorOpen}
        size="lg"
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Megaphone size={16} />
            {editingId ? '编辑工作室公告' : '发布工作室公告'}
          </span>
        }
        description="支持富文本排版与配图（直传统一 RustFS），发布后实时推送给全体成员并开启已读追踪。"
      >
        <div className={styles.editorWrap}>
          <Input
            placeholder="输入公告标题（例如：第 12 周工作室例会与考核安排）"
            value={editorTitle}
            onValueChange={setEditorTitle}
            disabled={editorSaving}
          />

          <div className={styles.editorToolbar}>
            <IconButton size="sm" aria-label="小标题" title="小标题" onClick={() => execEditorCmd('formatBlock', 'h2')}>
              <Heading2 size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="加粗" title="加粗" onClick={() => execEditorCmd('bold')}>
              <Bold size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="斜体" title="斜体" onClick={() => execEditorCmd('italic')}>
              <Italic size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="下划线" title="下划线" onClick={() => execEditorCmd('underline')}>
              <Underline size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="无序列表" title="无序列表" onClick={() => execEditorCmd('insertUnorderedList')}>
              <List size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="有序列表" title="有序列表" onClick={() => execEditorCmd('insertOrderedList')}>
              <ListOrdered size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="引用块" title="引用块" onClick={() => execEditorCmd('formatBlock', 'blockquote')}>
              <Quote size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="代码块" title="代码块" onClick={() => execEditorCmd('formatBlock', 'pre')}>
              <Code size={15} />
            </IconButton>
            <OrbitGlassPopover avoidNativeView open={linkOpen} onOpenChange={(open) => {
              if (open) { rememberSelection(); setLinkDraft(''); setLinkError(''); }
              setLinkOpen(open);
            }}>
              <GlassPopoverTrigger className={styles.linkGlassTrigger} aria-label="插入链接">
                <Link2 size={15} aria-hidden="true" />
              </GlassPopoverTrigger>
              <GlassPopoverContent over="edge" side="bottom" align="start" className={styles.linkGlassContent} aria-label="插入链接">
                <form className={styles.linkForm} onSubmit={(event) => { event.preventDefault(); insertLink(); }}>
                  <Field invalid={Boolean(linkError)}>
                    <FieldLabel>链接地址</FieldLabel>
                    <Input value={linkDraft} placeholder="https://…" onValueChange={(value) => {
                      setLinkDraft(value); setLinkError('');
                    }} />
                    <FieldError>{linkError}</FieldError>
                  </Field>
                  <Button type="submit" variant="primary" size="sm">插入链接</Button>
                </form>
              </GlassPopoverContent>
            </OrbitGlassPopover>
            <Button variant="ghost" size="sm"
              type="button"
              className={styles.toolBtn}
              title="上传并插入图片"
              disabled={editorUploadingImg}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={15} />
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => void handleImageFilePicked(e)}
            />
            <label className={styles.pinSwitch}>
              <span>置顶</span>
              <Switch aria-label="置顶公告" checked={editorPinned} onCheckedChange={setEditorPinned} />
            </label>
          </div>

          <div
            ref={editorRef}
            className={`${styles.editorSurface} ${styles.richContent}`}
            onBlur={rememberSelection}
            contentEditable
            suppressContentEditableWarning
            data-placeholder="在这里撰写公告正文，支持直接格式化与插入图片…"
          />

          {editorError && <Callout tone="danger">{editorError}</Callout>}

          <div className={styles.editorFooter}>
            <Button variant="secondary" size="sm" onClick={() => setEditorOpen(false)} disabled={editorSaving}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={editorSaving}
              onClick={() => void handleSaveAnnouncement()}
            >
              {editingId ? '保存修改' : '发布并推送全员'}
            </Button>
          </div>
        </div>
      </OrbitModalDialog>

      <OrbitAlertDialog requireSlideToConfirm open={canManageAnnouncements && Boolean(withdrawTarget)} title={'撤回《' + (withdrawTarget?.title ?? '') + '》'}
        description="撤回后所有成员将不可见且无法恢复。" confirmLabel="撤回公告"
        onOpenChange={(open) => { if (!open) setWithdrawTarget(null); }}
        onConfirm={async () => { if (withdrawTarget) await handleDeleteAnnouncement(withdrawTarget.id); }} />

      {/* 工作室成员个人名片弹窗（点击任意 @成员 胶囊弹出） */}
      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
