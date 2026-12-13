import { CaptainPanelKey, OrbitNavKey } from '../../shared/business-enums';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import { Empty } from '@lec-space/ui/empty';
/**
 * 管理中心：
 * - 一级视图：平铺展开全部管理模块卡片与快捷后台入口；
 * - 二级视图：点击任一内置管理模块后，切换为「左侧纵向二级导航栏 + 右侧独立工作区」双栏布局，支持随时切模块或返回总览。
 */
import { useEffect, useState, type CSSProperties, type JSX, type ReactNode } from 'react';

import { Bell, ExternalLink } from '@lec-space/icons';
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  CalendarDays,
  Coins,
  MessageSquare,
  Receipt,
  ClipboardList,
  Clock3,
  Gamepad2,
  KeyRound,
  Mail,
  Rocket,
  ShieldCheck,
  Users,
  Wifi,
} from 'lucide-react';
import { ADMIN_PANEL_PERMISSIONS, canAccessAdminWorkspace, hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { getOrbitClient } from '@/services/orbitClient';
import { useMailStatus } from './useMailStatus';
import {
  selectAccountScope, useOrbitStore,
  type CaptainAdminSection,
  type OrbitNavTab,
} from '@/stores/useOrbitStore';
import { DutyScheduleCard } from '@/pages/settings/DutyScheduleCard';
import { AttendanceAdminPanel } from './AttendanceAdminPanel';
import { MembersAdminPanel } from './MembersAdminPanel';
import { NetworkPolicyAdminPanel } from './NetworkPolicyAdminPanel';
import { TeamEventsAdminPanel } from './TeamEventsAdminPanel';
import { WeeklyReportsAdminPanel } from './WeeklyReportsAdminPanel';
import { ReportsAdminPanel } from './ReportsAdminPanel';
import { LedgerAdminPanel } from './LedgerAdminPanel';
import { EconomyAdminPanel } from './EconomyAdminPanel';
import { MailAdminPanel } from './MailAdminPanel';
import styles from './CaptainAdmin.module.css';

interface AdminModuleEntry {
  id: CaptainAdminSection;
  title: string;
  navLabel: string;
  subtitle: string;
  description: string;
  accent: string;
  icon: ReactNode;
  navIcon: ReactNode;
  badgeText?: string;
  badgeTone?: 'brand' | 'success' | 'warning' | 'danger' | 'neutral';
  metaText?: string;
  disabled?: boolean;
}

interface AdminShortcutItem {
  permission: OrbitPermission;
  id: string;
  title: string;
  desc: string;
  icon: ReactNode;
  inAppTab?: OrbitNavTab;
  externalUrl?: string;
}

const adminGroups = [
  { title: '人员与考勤', ids: [CaptainPanelKey.Attendance, CaptainPanelKey.WeeklyReports, CaptainPanelKey.Members, CaptainPanelKey.Duty, CaptainPanelKey.Wifi] },
  { title: '团队运营', ids: [CaptainPanelKey.Events, CaptainPanelKey.Reports, CaptainPanelKey.Ledger, CaptainPanelKey.Mail] },
  { title: '平台与经济', ids: [CaptainPanelKey.Economy] },
] satisfies { title: string; ids: CaptainAdminSection[] }[];

export function CaptainAdminPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const requested = useOrbitStore((s) => s.captainAdminSection);
  const allowed = (key: CaptainAdminSection) => hasOrbitPermission(auth, ADMIN_PANEL_PERMISSIONS[key]);
  // 同一帧拦截无权深链，避免子面板在重置导航之前就发出请求。
  const section = requested && allowed(requested) ? requested : null;
  const setSection = useOrbitStore((s) => s.setCaptainAdminSection);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  const scope = useOrbitStore(selectAccountScope);
  const { status: mailStatus, read: readMailStatus } = useMailStatus();
  const [mailImmersive, setMailImmersive] = useState(false);

  // 离开邮件工作区时自动退出沉浸态
  useEffect(() => {
    if (section !== CaptainPanelKey.Mail) {
      setMailImmersive(false);
    }
  }, [section]);

  useEffect(() => {
    if (!auth.permissionsPending && requested !== section) setSection(null);
  }, [auth.permissionsPending, requested, section, setSection]);

  const canReadMail = allowed(CaptainPanelKey.Mail);
  useEffect(() => {
    if (section === null && canReadMail) void readMailStatus().catch(() => undefined);
  }, [section, canReadMail, readMailStatus]);

  if (!auth.authenticated || !canAccessAdminWorkspace(auth)) {
    return <div className={styles.page}><Empty title="暂无管理权限" /></div>;
  }

  const resolveBadgeTone = () => {
    if (mailStatus) {
      if (mailStatus.provider === 'dry-run') {
        return 'warning';
      }
      return 'success';
    }
    return 'brand';
  };
  const resolveBadgeText = () => {
    if (mailStatus) {
      if (mailStatus.provider === 'dry-run') {
        return '预演模式';
      }
      return '已连通';
    }
    return '新上线';
  };
  const mailModule: AdminModuleEntry = {
    id: CaptainPanelKey.Mail,
    title: '招新发信与邮件中心',
    navLabel: '招新发信',
    subtitle: '阿里云 DirectMail · 模板预览 · 批量队列',
    description:
      '向新生发送正式 Offer 函、笔面试通知与阶段结果；支持表格粘贴批量入队、幂等防重发、实时预览与死信重投。',
    accent: 'var(--lg-brand)',
    icon: <Mail size={20} />,
    navIcon: <Mail size={16} />,
    badgeText: resolveBadgeText(),
    badgeTone: resolveBadgeTone(),
    metaText: mailStatus
      ? `24h 已发 ${mailStatus.sentLast24Hours} 封 · 排队 ${mailStatus.counts.pending} · 死信 ${mailStatus.counts.dead}`
      : '支持 Offer / 面试 / 结果 / 通知 4 套官方模板',
  };

  const allModules: AdminModuleEntry[] = [
    {
      id: CaptainPanelKey.Attendance,
      title: '考勤与调时',
      navLabel: '考勤与调时',
      subtitle: '调时流水 · 打卡记录 · CSV',
      description: '调整本周打卡时长，核查成员记录并导出考勤数据。',
      accent: 'var(--lg-brand)',
      icon: <Clock3 size={20} />,
      navIcon: <Clock3 size={16} />,
    },
    {
      id: CaptainPanelKey.WeeklyReports,
      title: '周报审阅',
      navLabel: '周报审阅',
      subtitle: '周次 · 提交状态 · 调时明细',
      description: '查看全员周报提交情况、日报篇数和调时明细。',
      accent: 'var(--lg-success)',
      icon: <ClipboardList size={20} />,
      navIcon: <ClipboardList size={16} />,
    },
    {
      id: CaptainPanelKey.Members,
      title: '成员与准入',
      navLabel: '成员与准入',
      subtitle: '正式成员 · 学号准入名单',
      description: '管理成员资料、角色与状态，维护按学号登记的准入名单。',
      accent: 'var(--lg-brand)',
      icon: <Users size={20} />,
      navIcon: <Users size={16} />,
    },
    {
      id: CaptainPanelKey.Events,
      title: '团队活动',
      navLabel: '团队活动',
      subtitle: '活动时间 · 状态管理',
      description: '新建和编辑团队活动，同步到工作室动态。',
      accent: 'var(--lg-warning)',
      icon: <CalendarDays size={20} />,
      navIcon: <CalendarDays size={16} />,
    },
    {
      id: CaptainPanelKey.Wifi,
      title: '网络策略',
      navLabel: '网络策略',
      subtitle: '打卡白名单 · IP 策略 · Wi-Fi 指纹',
      description: '管理异地打卡测试白名单，配置 IP 和 Wi-Fi 检查规则，诊断当前网络。',
      accent: 'var(--lg-brand)',
      icon: <Wifi size={20} />,
      navIcon: <Wifi size={16} />,
      badgeText: '考勤风控',
      badgeTone: 'brand',
      metaText: '多点采样合并 · 自动过滤手机热点',
    },
    {
      id: CaptainPanelKey.Duty,
      title: '值日排班管理',
      navLabel: '值日排班',
      subtitle: '每周轮换小组 · 乐观锁防冲突',
      description:
        '配置工作室每周值日生分组与轮换顺序，自动按周一循环生效并同步到全员桌面工作台。',
      accent: 'var(--lg-brand)',
      icon: <CalendarClock size={20} />,
      navIcon: <CalendarClock size={16} />,
      badgeText: '可编辑',
      badgeTone: 'success',
      metaText: '按行分组 · 支持多设备并发版本核对',
    },
    mailModule,
    {
      id: CaptainPanelKey.Reports,
      title: '反馈处理',
      navLabel: '反馈处理',
      subtitle: '反馈分页 · 图片附件 · 处理结果',
      description: '查阅成员提交的问题并记录处理结果。',
      accent: 'var(--orbit-accent)',
      icon: <MessageSquare size={20} />,
      navIcon: <MessageSquare size={16} />,
    },
    {
      id: CaptainPanelKey.Ledger,
      title: '队内账本',
      navLabel: '队内账本',
      subtitle: '明细 · 收支趋势 · CSV',
      description: '登记团队收支、管理凭证和冲正流水。',
      accent: 'var(--orbit-accent)',
      icon: <Receipt size={20} />,
      navIcon: <Receipt size={16} />,
    },
    {
      id: CaptainPanelKey.Economy,
      title: '乐币管理',
      navLabel: '乐币管理',
      subtitle: '应用凭证 · 争议订单 · 活动发奖',
      description: '管理工坊经济权限、处理争议订单和发放乐币。',
      accent: 'var(--orbit-accent)',
      icon: <Coins size={20} />,
      navIcon: <Coins size={16} />,
    },
  ];

  const modules = allModules.filter(item => allowed(item.id));
  const groups = adminGroups.map(group => ({ ...group, ids: group.ids.filter(allowed) }))
    .filter(group => group.ids.length > 0);
  const allShortcuts: AdminShortcutItem[] = [
    {
      id: 'announcements',
      permission: OrbitPermission.AnnouncementManage,
      title: '团队公告发布与回执',
      desc: '前往通知中心发布置顶公告、查看未读成员与一键提醒',
      icon: <Bell size={16} />,
      inAppTab: OrbitNavKey.Inbox,
    },
    {
      id: 'hub-review',
      permission: OrbitPermission.MiniappReview,
      title: '工坊应用审核队列',
      desc: '审核成员提交的小程序与小游戏构建包及云函数源码',
      icon: <Gamepad2 size={16} />,
      inAppTab: OrbitNavKey.Hub,
    },
    {
      id: 'sso-admin',
      permission: OrbitPermission.PunchMemberManage,
      title: 'LecSSO 身份控制台',
      desc: '管理工作室成员、招新转正与角色分配',
      icon: <KeyRound size={16} />,
      externalUrl: 'https://sso-admin.lecspace.top',
    },
    {
      id: 'devtron',
      permission: OrbitPermission.CapsulePublish,
      title: 'Devtron 发布平台',
      desc: '查看校园 K3s 构建流水线、健康检查与版本回滚',
      icon: <Rocket size={16} />,
      externalUrl: 'https://devtron.lecspace.top/dashboard/',
    },
  ];

  const shortcuts = allShortcuts.filter(item => hasOrbitPermission(auth, item.permission));

  // ── 二级导航工作区：左侧纵向二级侧栏 + 右侧主内容区（模板画板编辑态自动进入全宽沉浸模式） ──
  if (section !== null) {
    const activeMeta = modules.find((m) => m.id === section);
    const hideChromeForImmersive = section === CaptainPanelKey.Mail && mailImmersive;
    return (
      <div
        className={`${styles.splitShell} ${hideChromeForImmersive ? styles.splitShellImmersive : ''}`}
      >
        {!hideChromeForImmersive && (
          <aside className={styles.subSidebar} aria-label="管理中心二级导航">
            <Button
              type="button"
              className={styles.subBackBtn}
              onClick={() => setSection(null)}
            >
              <ArrowLeft size={14} />
              <span>全部管理</span>
            </Button>

            {groups.map((group) => (
              <div key={group.title} className={styles.subGroup}>
                <div className={styles.subGroupTitle}>{group.title}</div>
                {group.ids.map((id) => {
                  const item = modules.find((module) => module.id === id);
                  if (!item) return null;
                  return (
                    <Button key={id} type="button" aria-current={section === id ? 'page' : undefined}
                      className={`${styles.subNavItem} ${section === id ? styles.subNavItemActive : ''}`}
                      onClick={() => setSection(id)}>
                      <span className={styles.subNavItemIcon}>{item.navIcon}</span>
                      <span className={styles.subNavItemLabel}>{item.navLabel}</span>
                    </Button>
                  );
                })}
              </div>
            ))}

            {shortcuts.length > 0 && <>
              <div className={styles.subNavDividerLine} />

              <div className={styles.subGroup}>
                <div className={styles.subGroupTitle}>快捷入口</div>
                {shortcuts.map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    className={styles.subNavItem}
                    onClick={() => {
                      if (item.inAppTab) {
                        setActiveTab(item.inAppTab);
                      } else if (item.externalUrl) {
                        void getOrbitClient().system.openExternal(item.externalUrl);
                      }
                    }}
                  >
                    <span className={styles.subNavItemIcon}>{item.icon}</span>
                    <span className={styles.subNavItemLabel}>{item.title}</span>
                    {item.externalUrl && <ExternalLink size={12} className={styles.hubArrow} />}
                  </Button>
                ))}
              </div>
            </>}
          </aside>
        )}

        <div
          className={`${styles.subContent} ${hideChromeForImmersive ? styles.subContentImmersive : ''}`}
        >
          {/* 邮件中心自管理单行紧凑顶栏，避免多层标题套娃浪费垂直空间 */}
          {activeMeta && section !== CaptainPanelKey.Mail && (
            <header className={styles.subContentHeader}>
              <div>
                <h1 className={styles.subContentTitle}>{activeMeta.title}</h1>
                <p className={styles.subContentDesc}>{activeMeta.description}</p>
              </div>
              <Tag tone="warning" icon={<ShieldCheck size={13} />}>
                管理中心
              </Tag>
            </header>
          )}

          {section === CaptainPanelKey.Mail && <MailAdminPanel key={scope} onImmersiveChange={setMailImmersive} />}
          {section !== CaptainPanelKey.Mail && section !== 'duty' && (
            <div className={styles.adminViewport} key={scope}>
              {section === 'attendance' && <AttendanceAdminPanel />}
              {section === 'weekly-reports' && <WeeklyReportsAdminPanel />}
              {section === 'members' && <MembersAdminPanel />}
              {section === 'events' && <TeamEventsAdminPanel />}
              {section === 'wifi' && <NetworkPolicyAdminPanel />}
              {section === 'reports' && <ReportsAdminPanel />}
              {section === 'ledger' && <LedgerAdminPanel />}
              {section === 'economy' && <EconomyAdminPanel />}
            </div>
          )}
          {section === CaptainPanelKey.Duty && <DutyScheduleCard key={scope} />}
        </div>
      </div>
    );
  }

  // ── 一级平铺入口总览 ──
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <div className={styles.headingRow}>
            <h1 className={styles.heading}>管理中心</h1>
            <Tag tone="warning" icon={<ShieldCheck size={13} />}>
              已授权
            </Tag>
          </div>
          <p className={styles.subheading}>
            选择要管理的工作区。
          </p>
        </div>
      </header>

      <section className={styles.section} aria-label="核心管理模块">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>内置管理工作区</h2>
          <span className={styles.sectionCaption}>点击卡片展开对应二级导航</span>
        </div>

        <div className={styles.hubGrid}>
          {modules.map((item) => (
            <Card interactive
              key={item.id}
              role="button"
              tabIndex={0}
              className={styles.hubCard}
              style={{ '--card-accent': item.accent } as CSSProperties}
              onClick={() => setSection(item.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSection(item.id);
                }
              }}
            >
              <div className={styles.hubCardTop}>
                <span className={styles.iconTile}>{item.icon}</span>
                <div className={styles.hubCardTitleWrap}>
                  <div className={styles.hubCardTitleRow}>
                    <h3 className={styles.hubCardTitle}>{item.title}</h3>
                    {item.badgeText && (
                      <Tag tone={item.badgeTone ?? 'brand'}>{item.badgeText}</Tag>
                    )}
                  </div>
                  <span className={styles.hubCardSub}>{item.subtitle}</span>
                </div>
                <ArrowUpRight size={16} className={styles.hubArrow} aria-hidden="true" />
              </div>

              <p className={styles.hubCardDesc}>{item.description}</p>

              {item.metaText && <div className={styles.hubCardMeta}><span>{item.metaText}</span></div>}
            </Card>
          ))}
        </div>
      </section>

      {shortcuts.length > 0 && <section className={styles.section} aria-label="其他管理入口">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>其他管理快捷入口</h2>
          <span className={styles.sectionCaption}>快速跳转应用内模块或外部控制台</span>
        </div>

        <div className={styles.shortcutGrid}>
          {shortcuts.map((item) => (
            <Button
              key={item.id}
              type="button"
              className={styles.shortcutCard}
              onClick={() => {
                if (item.inAppTab) {
                  setActiveTab(item.inAppTab);
                } else if (item.externalUrl) {
                  void getOrbitClient().system.openExternal(item.externalUrl);
                }
              }}
            >
              <span className={styles.shortcutIcon}>{item.icon}</span>
              <div className={styles.shortcutInfo}>
                <span className={styles.shortcutTitle}>{item.title}</span>
                <span className={styles.shortcutDesc}>{item.desc}</span>
              </div>
              {item.externalUrl ? (
                <ExternalLink size={14} className={styles.hubArrow} />
              ) : (
                <ArrowUpRight size={14} className={styles.hubArrow} />
              )}
            </Button>
          ))}
        </div>
      </section>}
    </div>
  );
}
