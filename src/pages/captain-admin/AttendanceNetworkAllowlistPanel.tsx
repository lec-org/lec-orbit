import { OrbitPermission } from '@shared/permissions';
import { PunchMemberState } from '../../shared/business-enums';
import { invalidateAdminCache } from '@/services/queryCache';
import { MemberMention } from '@/components/MemberMention';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { GlassButton } from '@lec-space/ui/button';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { Button } from '@lec-space/ui/plain-button';
import { useState } from 'react';

import { formatMemberDisplayName, type AttendanceNetworkAllowlistItem } from '@shared/punch';
import { MemberCombobox } from '@/components/MemberCombobox';
import surfaceStyles from '@/components/AdminSurface.module.css';
import { punchApi } from '@/services/punchApi';
import { useSessionStore } from '@/stores/useOrbitStore';
import { AdminConfirm, AdminEmpty, AdminQueryState, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './AttendanceNetworkAllowlistPanel.module.css';

export function AttendanceNetworkAllowlistPanel() {
  const list = useAdminQuery(punchApi.fetchAdminNetworkAllowlist, '加载打卡白名单失败', true, { permission: OrbitPermission.PunchNetworkManage, cacheKey: ['network/allowlist'], ttlMs: 20_000 });
  const action = useAdminAction();
  const refreshNetworkStatus = useSessionStore((state) => state.refreshNetworkStatus);
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [change, setChange] = useState<{ member: AttendanceNetworkAllowlistItem; enabled: boolean } | null>(null);
  const rows = list.data?.items.filter((member) => member.enabled) ?? [];
  const candidates = list.data?.items.filter((member) => !member.enabled && member.status !== PunchMemberState.Disabled) ?? [];
  const selected = candidates.find((member) => member.id === selectedId);
  const changeName = change ? formatMemberDisplayName(change.member) : '';
  const changeHandle = change?.member.username.trim();
  const changeLabel = changeHandle && changeHandle !== changeName ? `${changeName}（@${changeHandle}）` : changeName;

  const resolveDescription = () => {
    if (!change) return '';
    if (change.enabled) {
      return `加入后，${changeLabel}无需通过 IP 和 Wi-Fi 检查即可签到、签退，打卡时长照常记录。`;
    }
    if (change.member.status === PunchMemberState.Disabled) {
      return `移出后，${changeLabel}的账号仍为停用状态。`;
    }
    return `移出后，${changeLabel}下次打卡或同步计时时，系统将按当前规则检查 IP 和 Wi-Fi。若签退时未通过检查，时长按最后一个有效计时点结算（可能来自异地签到或计时同步）。`;
  };
  const renderExemptMembers = () => {
    if (rows.length > 0) {
      return <ul className={surfaceStyles.adminDetailList} aria-label="白名单成员">
        {rows.map((member) => {
          const name = formatMemberDisplayName(member);
          const handle = member.username.trim();
          return (
            <li key={member.id} className={styles.memberRow}>
              <div className={surfaceStyles.adminToolbar}>
                <MemberMention size="regular" handle={handle} name={name} fallbackProfile={{ username: handle, displayName: name }} onSelectMember={setProfile} />
                {member.status === PunchMemberState.Test && <Tag tone="brand">测试账号</Tag>}
                {member.status === PunchMemberState.Disabled && <Tag tone="warning">已停用</Tag>}
              </div>
              {!list.data?.readOnly && (
                <Button size="sm" variant="destructive" disabled={action.busy}
                  aria-label={`将${name}${handle && handle !== name ? `（@${handle}）` : ''}移出白名单`}
                  onClick={() => setChange({ member, enabled: false })}>
                  移出
                </Button>
              )}
            </li>
          );
        })}
      </ul>;
    }
    return <AdminEmpty title="暂无白名单成员" />;
  };
  const resolveAttendanceNetworkAllowlistPanel = () => {
    if (list.data?.readOnly) {
      return <Callout tone="info">当前测试管理账号只能查看打卡白名单。</Callout>;
    }
    if (candidates.length > 0) {
      return <div className={styles.addMember}>
        <MemberCombobox
          label="添加成员"
          placeholder="搜索成员名称或用户名…"
          value={selectedId}
          options={candidates.map((member) => {
            const name = formatMemberDisplayName(member);
            const handle = member.username.trim();
            return {
              id: member.id,
              name: `${name}${member.status === PunchMemberState.Test ? ' · 测试账号' : ''}`,
              username: handle !== name ? handle : undefined,
            };
          })}
          disabled={action.busy}
          onChange={setSelectedId}
        />
        <GlassButton material="tinted" className={surfaceStyles.adminPrimary} disabled={!selected || action.busy} onClick={() => {
          if (selected) setChange({ member: selected, enabled: true });
        }}>加入白名单</GlassButton>
      </div>;
    }
    return <p className={surfaceStyles.adminHint}>没有可添加的成员。</p>;
  };
  return (
    <section className={surfaceStyles.adminSurface} aria-labelledby="attendance-allowlist-heading">
      <header className={styles.intro}>
        <h2 id="attendance-allowlist-heading">打卡白名单</h2>
        <p className={surfaceStyles.adminHint}>此名单用于异地打卡测试。名单内未停用的成员无需通过 IP 和 Wi-Fi 检查即可签到、签退，打卡时长照常记录。</p>
      </header>
      <AdminQueryState {...list}>
        {resolveAttendanceNetworkAllowlistPanel()}
        {renderExemptMembers()}
      </AdminQueryState>
      <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
      {change && <AdminConfirm
        title={change.enabled ? '加入打卡白名单' : '移出打卡白名单'}
        description={resolveDescription()}
        confirmLabel={change.enabled ? '确认加入' : '确认移出'}
        destructive={!change.enabled}
        busy={action.busy}
        onClose={() => setChange(null)}
        onConfirm={() => void action.run(async () => {
          await punchApi.updateAdminNetworkAllowlist(change.member.id, change.enabled);
          setChange(null);
          if (change.enabled) setSelectedId('');
          invalidateAdminCache('network/allowlist');
          list.reload();
          void refreshNetworkStatus();
        }, change.enabled ? '加入打卡白名单失败' : '移出打卡白名单失败', change.enabled ? '已加入打卡白名单' : '已移出打卡白名单')}
      />}
    </section>
  );
}
