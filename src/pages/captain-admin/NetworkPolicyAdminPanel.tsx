import { OrbitPermission } from '@shared/permissions';
import { invalidateAdminCache } from '@/services/queryCache';
import { GlassButton } from '@lec-space/ui/button';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Field, FieldLabel, FieldError } from '@lec-space/ui/field';
import { Tag } from '@lec-space/ui/tag';
import { Input, Textarea } from '@lec-space/ui/input';
import { Switch } from '@lec-space/ui/plain-switch';
import { Callout } from '@lec-space/ui/callout';
import { Button } from '@lec-space/ui/plain-button';
import { useState } from 'react';

import { z } from 'zod';
import type { NetworkPolicyAdminConfig } from '@shared/punch';
import { WifiFingerprintCard } from '@/pages/settings/WifiFingerprintCard';
import { punchApi } from '@/services/punchApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { AttendanceNetworkAllowlistPanel } from './AttendanceNetworkAllowlistPanel';
import { AdminConfirm, AdminQueryState, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const sections = [
  { value: 'wifi', label: 'Wi-Fi 环境指纹' },
  { value: 'policy', label: 'IP 白名单策略' },
  { value: 'allowlist', label: '打卡白名单' },
  { value: 'diagnostics', label: '网络诊断' },
];
const ipSchema = z.string().ip();
const cidrSchema = z.string().cidr();

export function NetworkPolicyAdminPanel() {
  const [section, setSection] = useState('wifi');
  return (
    <div className={surfaceStyles.adminStack}>
      <div className={styles.networkSections}><GlassTabs aria-label="网络管理区" options={sections} value={section} onValueChange={setSection} /></div>
      {section === 'wifi' && <WifiFingerprintCard />}
      {section === 'policy' && <NetworkPolicySettings />}
      {section === 'allowlist' && <AttendanceNetworkAllowlistPanel />}
      {section === 'diagnostics' && <NetworkDiagnostics />}
    </div>
  );
}

function NetworkPolicySettings() {
  const policy = useAdminQuery(punchApi.fetchAdminNetworkPolicy, '加载 IP 白名单策略失败', true, { permission: OrbitPermission.PunchNetworkManage, cacheKey: ['network/policy'], ttlMs: 20_000 });
  return (
    <AdminQueryState {...policy}>
      {policy.data && <NetworkPolicyForm initial={policy.data} />}
    </AdminQueryState>
  );
}

function NetworkPolicyForm({ initial }: { initial: NetworkPolicyAdminConfig }) {
  const [saved, setSaved] = useState(initial);
  const [allowAnyNetwork, setAllowAnyNetwork] = useState(initial.allowAnyNetwork);
  const [ips, setIps] = useState(initial.allowedPublicIps.join('\n'));
  const [cidrs, setCidrs] = useState(initial.allowedCidrs.join('\n'));
  const [trustProxy, setTrustProxy] = useState(initial.trustProxy);
  const [hops, setHops] = useState(String(initial.trustedProxyHops));
  const [confirmClear, setConfirmClear] = useState(false);
  const refreshNetworkStatus = useOrbitStore((state) => state.refreshNetworkStatus);
  const action = useAdminAction();
  const allowedPublicIps = [...new Set(ips.split(/[\s,，]+/).filter(Boolean))];
  const allowedCidrs = [...new Set(cidrs.split(/[\s,，]+/).filter(Boolean))];
  const invalidIp = allowedPublicIps.find((value) => !ipSchema.safeParse(value).success);
  const invalidCidr = allowedCidrs.find((value) => !cidrSchema.safeParse(value).success);
  const trustedProxyHops = Number(hops);
  const validHops = Number.isInteger(trustedProxyHops) && trustedProxyHops >= 1 && trustedProxyHops <= 10;
  const needsWhitelist = !allowAnyNetwork && !allowedPublicIps.length && !allowedCidrs.length;
  const canSave = !invalidIp && !invalidCidr && validHops && !needsWhitelist;
  const clearing = (saved.allowedPublicIps.length > 0 && !allowedPublicIps.length)
    || (saved.allowedCidrs.length > 0 && !allowedCidrs.length);

  const save = (confirmingClear = false) => action.run(async () => {
    const updated = await punchApi.updateAdminNetworkPolicy({ allowAnyNetwork, allowedPublicIps, allowedCidrs, trustProxy, trustedProxyHops });
    invalidateAdminCache('network/policy');
    setSaved(updated);
    setIps(updated.allowedPublicIps.join('\n'));
    setCidrs(updated.allowedCidrs.join('\n'));
    void refreshNetworkStatus();
  }, '保存网络策略失败', 'IP 白名单策略已保存', confirmingClear);

  return (
    <div className={surfaceStyles.adminStack}>
      <form className={surfaceStyles.adminSurface} onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        if (clearing) setConfirmClear(true);
        else void save();
      }}>
        <label className={surfaceStyles.adminSwitch}>
          <Switch checked={allowAnyNetwork} onCheckedChange={setAllowAnyNetwork} disabled={action.busy} />允许在任意网络打卡
        </label>
        <div className={surfaceStyles.adminFields}>
          <Field invalid={Boolean(invalidIp)}><FieldLabel>允许的 IP 地址</FieldLabel><Textarea rows={4} value={ips} onValueChange={setIps} disabled={action.busy}
            placeholder="每行一个 IP，或用逗号分隔" aria-invalid={Boolean(invalidIp)} />
            {invalidIp && <FieldError>无效的 IP 地址：{invalidIp}</FieldError>}
          </Field>
          <Field invalid={Boolean(invalidCidr)}><FieldLabel>允许的 CIDR 网段</FieldLabel><Textarea rows={4} value={cidrs} onValueChange={setCidrs} disabled={action.busy}
            placeholder="每行一个 CIDR，或用逗号分隔" aria-invalid={Boolean(invalidCidr)} />
            {invalidCidr && <FieldError>无效的 CIDR 网段：{invalidCidr}</FieldError>}
          </Field>
        </div>
        {needsWhitelist && <Callout tone="info">关闭任意网络打卡时，至少需要保留一条 IP 地址或 CIDR 网段。</Callout>}
        <label className={surfaceStyles.adminSwitch}>
          <Switch checked={trustProxy} onCheckedChange={setTrustProxy} disabled={action.busy} />信任反向代理转发的客户端 IP
        </label>
        <label>可信代理跳数<Input type="number" min={1} max={10} step={1} required value={hops}
          onValueChange={setHops} disabled={action.busy} aria-invalid={!validHops} />
          {!validHops && <span className={surfaceStyles.adminHint}>请输入 1 至 10 的整数。</span>}
        </label>
        <div><GlassButton material="tinted" className={surfaceStyles.adminPrimary} type="submit" aria-busy={action.busy} disabled={!canSave || action.busy}>保存网络策略</GlassButton></div>
      </form>
      {confirmClear && <AdminConfirm requireSlideToConfirm title="清空白名单"
        description="保存后，已清空列表中的地址将不再参与打卡网络校验。确认保存此次变更？"
        confirmLabel="确认清空并保存" busy={action.busy} onClose={() => setConfirmClear(false)}
        onConfirm={() => { if (canSave) return save(true); }} />}
    </div>
  );
}

function NetworkDiagnostics() {
  const debug = useAdminQuery(punchApi.fetchAdminNetworkDebug, '加载网络诊断失败', true, { permission: OrbitPermission.PunchNetworkManage, cacheKey: ['network/debug'] });
  const action = useAdminAction();
  const refreshNetworkStatus = useOrbitStore((state) => state.refreshNetworkStatus);
  const current = debug.data;
  const alreadyAllowed = current?.policy.allowedPublicIps.includes(current.clientIp);
  const validIp = ipSchema.safeParse(current?.clientIp).success;

  return (
    <div className={surfaceStyles.adminStack}>
      <div><Button size="sm" disabled={debug.loading || action.busy} onClick={debug.reload}>刷新诊断</Button></div>
      <AdminQueryState {...debug}>
        {current && (
          <div className={surfaceStyles.adminSurface}>
            <dl className={styles.adminDetails}>
              <dt>检测到的客户端 IP</dt><dd>{current.clientIp || '—'}</dd>
              <dt>X-Forwarded-For</dt><dd>{Array.isArray(current.xForwardedFor) ? current.xForwardedFor.join(', ') : current.xForwardedFor || '—'}</dd>
              <dt>连接远端地址</dt><dd>{current.remoteAddress || '—'}</dd>
            </dl>
            <h2>当前生效策略</h2>
            <dl className={styles.adminDetails}>
              <dt>任意网络</dt><dd><Tag tone={current.policy.allowAnyNetwork ? 'brand' : 'neutral'}>{current.policy.allowAnyNetwork ? '允许' : '受限'}</Tag></dd>
              <dt>IP 白名单</dt><dd>{current.policy.allowedPublicIps.join(', ') || '—'}</dd>
              <dt>CIDR 白名单</dt><dd>{current.policy.allowedCidrs.join(', ') || '—'}</dd>
              <dt>信任代理</dt><dd>{current.policy.trustProxy ? '已开启' : '未开启'}</dd>
              <dt>可信代理跳数</dt><dd>{current.policy.trustedProxyHops}</dd>
            </dl>
            <div><Button variant="primary" aria-busy={action.busy} disabled={!validIp || alreadyAllowed || action.busy} onClick={() => {
              void action.run(async () => {
                const latest = await punchApi.fetchAdminNetworkDebug();
                if (!ipSchema.safeParse(latest.clientIp).success || latest.clientIp !== current.clientIp) {
                  debug.reload();
                  throw new Error('检测到的客户端 IP 已变化，请确认刷新后的地址再添加。');
                }
                const { allowAnyNetwork, allowedPublicIps, allowedCidrs, trustProxy, trustedProxyHops } = latest.policy;
                if (!allowedPublicIps.includes(latest.clientIp)) {
                  await punchApi.updateAdminNetworkPolicy({
                    allowAnyNetwork, allowedPublicIps: [...allowedPublicIps, latest.clientIp], allowedCidrs, trustProxy, trustedProxyHops,
                  });
                  invalidateAdminCache('network/policy');
                  void refreshNetworkStatus();
                }
                debug.reload();
              }, '添加白名单失败', '当前 IP 已加入白名单');
            }}>{alreadyAllowed ? '当前 IP 已在白名单中' : '将当前 IP 加入白名单'}</Button></div>
          </div>
        )}
      </AdminQueryState>
    </div>
  );
}
