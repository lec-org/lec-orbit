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


export function useInboxContentPart1() {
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
  const [viewingAnn, setViewingAnn] = useState<OrbitAnnouncement | null>(null);
  const [viewingNotif, setViewingNotif] = useState<(OrbitNotificationItem & { legacyPunch?: boolean }) | null>(
    null,
  );
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptsData, setReceiptsData] = useState<OrbitAnnouncementReceipts | null>(null);
  const [receiptsTab, setReceiptsTab] = useState<'read' | 'unread'>('read');
  const [reminding, setReminding] = useState(false);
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
  return { auth, canManageAnnouncements, punchNotifications, ackPunchNotification, orbitServerOnline, orbitAnnouncements, orbitNotifications, refreshOrbitCenter, studioMembers, refreshStudioMembers, setActiveTab, openBlogTarget, acceptHubRoomInvite, denyHubRoomInvite, activeChannel, setActiveChannel, unreadOnly, setUnreadOnly, busyActionId, setBusyActionId, profileSeed, setProfileSeed, viewingAnn, setViewingAnn, viewingNotif, setViewingNotif, receiptsOpen, setReceiptsOpen, receiptsLoading, setReceiptsLoading, receiptsData, setReceiptsData, receiptsTab, setReceiptsTab, reminding, setReminding, editorOpen, setEditorOpen, editingId, setEditingId, editorTitle, setEditorTitle, editorPinned, setEditorPinned, editorSaving, setEditorSaving, editorUploadingImg, setEditorUploadingImg, editorError, setEditorError, editorRef, withdrawTarget, setWithdrawTarget, linkOpen, setLinkOpen, linkDraft, setLinkDraft, linkError, setLinkError, editorRange, fileInputRef, receiptRequest, closeReceipts, openReceiptsModal, handleRemindUnread, openEditor, execEditorCmd, rememberSelection, insertLink, handleImageFilePicked, handleSaveAnnouncement, handleDeleteAnnouncement, handleMarkOrbitNotifRead, handleMarkAllRead, handleApprovalDecision, allNotifications, unreadByChannel, visibleNotifications, releaseDetailById, currentMeta, overviewChannels, appChannels, renderReceipts };
}
