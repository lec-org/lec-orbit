/**
 * 队长管理中枢（仅工作室现任队长可见）：
 * - 一级视图：平铺展开全部管理模块卡片与快捷后台入口；
 * - 二级视图：点击任一内置管理模块后，切换为「左侧纵向二级导航栏 + 右侧独立工作区」双栏布局，支持随时切模块或返回总览。
 */
import { useEffect, useState, type CSSProperties, type JSX, type ReactNode } from 'react';
import { Empty, Tag } from '@lec-space/liquidglass';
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
import { getOrbitEndpoints } from '@shared/env';
import { hasStudioRole } from '@shared/studioRole';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi, type OrbitMailServiceStatus } from '@/services/orbitServerApi';
import {
  useOrbitStore,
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
  badgeTone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  metaText?: string;
  disabled?: boolean;
}

interface AdminShortcutItem {
  id: string;
  title: string;
  desc: string;
  icon: ReactNode;
  inAppTab?: OrbitNavTab;
  externalUrl?: string;
}

const adminGroups = [
  { title: '人员与考勤', ids: ['attendance', 'weekly-reports', 'members', 'duty', 'wifi'] },
  { title: '团队运营', ids: ['events', 'reports', 'ledger', 'mail'] },
  { title: '平台与经济', ids: ['economy'] },
] satisfies { title: string; ids: CaptainAdminSection[] }[];

export function CaptainAdminPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const section = useOrbitStore((s) => s.captainAdminSection);
  const setSection = useOrbitStore((s) => s.setCaptainAdminSection);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  const [mailStatus, setMailStatus] = useState<OrbitMailServiceStatus | null>(null);
  const [mailImmersive, setMailImmersive] = useState(false);

  // 离开邮件工作区时自动退出沉浸态
  useEffect(() => {
    if (section !== 'mail') {
      setMailImmersive(false);
    }
  }, [section]);

  const endpoints = getOrbitEndpoints();
  const canManageDuty = Boolean(
    auth.authenticated &&
      auth.isStudioMember &&
      auth.profile &&
      hasStudioRole(auth.profile.organizationRoles, endpoints.ssoOrganizationId, [
        'captain',
        'lec-captain',
      ]),
  );

  useEffect(() => {
    if (!auth.authenticated || !auth.isAdmin) return;
    let active = true;
    orbitServerApi
      .getMailStatus()
      .then((data) => {
        if (active) setMailStatus(data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [auth.authenticated, auth.isAdmin, section]);

  if (!auth.authenticated || !auth.isAdmin) {
    return (
      <div className={styles.page}>
        <Empty
          title="仅工作室现任队长可访问"
          description="「队长管理」聚合了招新发信、考勤环境指纹与值日排班等高权限行政入口，普通成员与往届队长角色不包含该权限。"
        />
      </div>
    );
  }

  const mailModule: AdminModuleEntry = {
    id: 'mail',
    title: '招新发信与邮件中心',
    navLabel: '招新发信',
    subtitle: '阿里云 DirectMail · 模板预览 · 批量队列',
    description:
      '向新生发送正式 Offer 函、笔面试通知与阶段结果；支持表格粘贴批量入队、幂等防重发、实时预览与死信重投。',
    accent: '#2563eb',
    icon: <Mail size={20} />,
    navIcon: <Mail size={16} />,
    badgeText: mailStatus
      ? mailStatus.provider === 'dry-run'
        ? '预演模式'
        : '已连通'
      : '新上线',
    badgeTone: mailStatus
      ? mailStatus.provider === 'dry-run'
        ? 'warning'
        : 'success'
      : 'info',
    metaText: mailStatus
      ? `24h 已发 ${mailStatus.sentLast24Hours} 封 · 排队 ${mailStatus.counts.pending} · 死信 ${mailStatus.counts.dead}`
      : '支持 Offer / 面试 / 结果 / 通知 4 套官方模板',
  };

  const modules: AdminModuleEntry[] = [
    {
      id: 'attendance',
      title: '考勤与调时',
      navLabel: '考勤与调时',
      subtitle: '调时流水 · 打卡记录 · CSV',
      description: '调整本周打卡时长，核查成员记录并导出考勤数据。',
      accent: '#2563eb',
      icon: <Clock3 size={20} />,
      navIcon: <Clock3 size={16} />,
    },
    {
      id: 'weekly-reports',
      title: '周报审阅',
      navLabel: '周报审阅',
      subtitle: '周次 · 提交状态 · 调时明细',
      description: '查看全员周报提交情况、日报篇数和调时明细。',
      accent: '#0f766e',
      icon: <ClipboardList size={20} />,
      navIcon: <ClipboardList size={16} />,
    },
    {
      id: 'members',
      title: '成员与准入',
      navLabel: '成员与准入',
      subtitle: '正式成员 · 学号准入名单',
      description: '管理成员资料、角色与状态，维护按学号登记的准入名单。',
      accent: '#6d28d9',
      icon: <Users size={20} />,
      navIcon: <Users size={16} />,
    },
    {
      id: 'events',
      title: '团队活动',
      navLabel: '团队活动',
      subtitle: '活动时间 · 状态管理',
      description: '新建和编辑团队活动，同步到工作室动态。',
      accent: '#b45309',
      icon: <CalendarDays size={20} />,
      navIcon: <CalendarDays size={16} />,
    },
    {
      id: 'wifi',
      title: '考勤网络风控',
      navLabel: '考勤风控',
      subtitle: 'IP 白名单 · Wi-Fi 指纹 · 诊断',
      description: '配置考勤网络策略，采集工作室 Wi-Fi 指纹并诊断当前网络。',
      accent: '#0891b2',
      icon: <Wifi size={20} />,
      navIcon: <Wifi size={16} />,
      badgeText: '考勤风控',
      badgeTone: 'info',
      metaText: '多点采样合并 · 自动过滤手机热点',
    },
    {
      id: 'duty',
      title: '值日排班管理',
      navLabel: '值日排班',
      subtitle: '每周轮换小组 · 乐观锁防冲突',
      description:
        '配置工作室每周值日生分组与轮换顺序，自动按周一循环生效并同步到全员桌面工作台。',
      accent: '#7c3aed',
      icon: <CalendarClock size={20} />,
      navIcon: <CalendarClock size={16} />,
      badgeText: canManageDuty ? '可编辑' : '仅 captain 角色',
      badgeTone: canManageDuty ? 'success' : 'neutral',
      metaText: '按行分组 · 支持多设备并发版本核对',
    },
    mailModule,
    {
      id: 'reports',
      title: '反馈处理',
      navLabel: '反馈处理',
      subtitle: '反馈分页 · 图片附件 · 处理结果',
      description: '查阅成员提交的问题并记录处理结果。',
      accent: 'var(--orbit-accent)',
      icon: <MessageSquare size={20} />,
      navIcon: <MessageSquare size={16} />,
    },
    {
      id: 'ledger',
      title: '财务账本',
      navLabel: '财务账本',
      subtitle: '明细 · 收支趋势 · CSV',
      description: '登记团队收支、管理凭证和冲正流水。',
      accent: 'var(--orbit-accent)',
      icon: <Receipt size={20} />,
      navIcon: <Receipt size={16} />,
    },
    {
      id: 'economy',
      title: '乐币与经济中枢',
      navLabel: '乐币与经济中枢',
      subtitle: '应用凭证 · 争议订单 · 活动发奖',
      description: '管理工坊经济权限、处理争议订单和发放乐币。',
      accent: 'var(--orbit-accent)',
      icon: <Coins size={20} />,
      navIcon: <Coins size={16} />,
    },
  ];

  const shortcuts: AdminShortcutItem[] = [
    {
      id: 'announcements',
      title: '团队公告发布与回执',
      desc: '前往通知中心发布置顶公告、查看未读成员与一键提醒',
      icon: <Bell size={16} />,
      inAppTab: 'inbox',
    },
    {
      id: 'hub-review',
      title: '工坊应用审核队列',
      desc: '审核成员提交的小程序与小游戏构建包及云函数源码',
      icon: <Gamepad2 size={16} />,
      inAppTab: 'hub',
    },
    {
      id: 'sso-admin',
      title: 'LecSSO 身份控制台',
      desc: '管理工作室成员、招新转正与角色分配',
      icon: <KeyRound size={16} />,
      externalUrl: 'https://sso-admin.lecspace.top',
    },
    {
      id: 'devtron',
      title: 'Devtron 发布平台',
      desc: '查看校园 K3s 构建流水线、健康检查与版本回滚',
      icon: <Rocket size={16} />,
      externalUrl: 'https://devtron.lecspace.top/dashboard/',
    },
  ];

  // ── 二级导航工作区：左侧纵向二级侧栏 + 右侧主内容区（模板画板编辑态自动进入全宽沉浸模式） ──
  if (section !== null) {
    const activeMeta = modules.find((m) => m.id === section);
    const hideChromeForImmersive = section === 'mail' && mailImmersive;
    return (
      <div
        className={`${styles.splitShell} ${hideChromeForImmersive ? styles.splitShellImmersive : ''}`}
      >
        {!hideChromeForImmersive && (
          <aside className={styles.subSidebar} aria-label="队长管理二级导航">
            <button
              type="button"
              className={styles.subBackBtn}
              onClick={() => setSection(null)}
            >
              <ArrowLeft size={14} />
              <span>全部管理</span>
            </button>

            {adminGroups.map((group) => (
              <div key={group.title} className={styles.subGroup}>
                <div className={styles.subGroupTitle}>{group.title}</div>
                {group.ids.map((id) => {
                  const item = modules.find((module) => module.id === id);
                  if (!item) return null;
                  return (
                    <button key={id} type="button" aria-current={section === id ? 'page' : undefined}
                      className={`${styles.subNavItem} ${section === id ? styles.subNavItemActive : ''}`}
                      onClick={() => setSection(id)}>
                      <span className={styles.subNavItemIcon}>{item.navIcon}</span>
                      <span className={styles.subNavItemLabel}>{item.navLabel}</span>
                    </button>
                  );
                })}
              </div>
            ))}

            <div className={styles.subNavDividerLine} />

            <div className={styles.subGroup}>
              <div className={styles.subGroupTitle}>快捷入口</div>
              {shortcuts.map((item) => (
                <button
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
                </button>
              ))}
            </div>
          </aside>
        )}

        <div
          className={`${styles.subContent} ${hideChromeForImmersive ? styles.subContentImmersive : ''}`}
        >
          {/* 邮件中心自管理单行紧凑顶栏，避免多层标题套娃浪费垂直空间 */}
          {activeMeta && section !== 'mail' && (
            <header className={styles.subContentHeader}>
              <div>
                <h1 className={styles.subContentTitle}>{activeMeta.title}</h1>
                <p className={styles.subContentDesc}>{activeMeta.description}</p>
              </div>
              <Tag tone="warning" icon={<ShieldCheck size={13} />}>
                队长管理
              </Tag>
            </header>
          )}

          {section === 'mail' && <MailAdminPanel onImmersiveChange={setMailImmersive} />}
          {section !== 'mail' && section !== 'duty' && (
            <div className={styles.adminViewport} key={auth.profile?.subject}>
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
          {section === 'duty' &&
            (canManageDuty && auth.profile ? (
              <DutyScheduleCard key={auth.profile.subject} />
            ) : (
              <Empty
                title="当前账号未授予 captain 排班角色"
                description="值日排班接口要求组织角色为 captain 或 lec-captain。"
              />
            ))}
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
            <h1 className={styles.heading}>队长管理</h1>
            <Tag tone="warning" icon={<ShieldCheck size={13} />}>
              现任队长专属
            </Tag>
          </div>
          <p className={styles.subheading}>
            在 Orbit 内管理考勤、周报、成员、团队活动、值日与招新发信。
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
            <div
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
                      <Tag tone={item.badgeTone ?? 'info'}>{item.badgeText}</Tag>
                    )}
                  </div>
                  <span className={styles.hubCardSub}>{item.subtitle}</span>
                </div>
                <ArrowUpRight size={16} className={styles.hubArrow} aria-hidden="true" />
              </div>

              <p className={styles.hubCardDesc}>{item.description}</p>

              {item.metaText && <div className={styles.hubCardMeta}><span>{item.metaText}</span></div>}
            </div>
          ))}
        </div>
      </section>

      <section className={styles.section} aria-label="其他管理入口">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>其他管理快捷入口</h2>
          <span className={styles.sectionCaption}>快速跳转应用内模块或外部控制台</span>
        </div>

        <div className={styles.shortcutGrid}>
          {shortcuts.map((item) => (
            <button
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
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
