import { canManageStudioInvites, OrbitPermission } from '@shared/permissions';
import { ManagedMemberState } from '../../shared/business-enums';
import { NetworkEligibility, PunchRole } from '../../shared/business-enums';
import { invalidateAdminCache } from '@/services/queryCache';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { StudioInvitesCard } from '@/pages/settings/StudioInvitesCard';
import { GlassButton } from '@lec-space/ui/button';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Table } from '@lec-space/ui/table';
import { Tag } from '@lec-space/ui/tag';
import { Select } from '@lec-space/ui/plain-select';
import { Input, Textarea } from '@lec-space/ui/input';
import { Button } from '@lec-space/ui/plain-button';
import { Avatar } from '@lec-space/ui/avatar';
import { OrbitModalDialog } from '@/components/ui';
import { useState } from 'react';

import { formatMemberDisplayName, type AdminMemberItem, type AdminUpdateMemberInput, type MemberEligibilityEntry } from '@shared/punch';
import { resolveStudioMemberByHint } from '@shared/memberMatch';
import { punchApi } from '@/services/punchApi';
import { useSessionStore } from '@/stores/useOrbitStore';
import { AdminConfirm, AdminEmpty, AdminQueryState, formatAdminTime, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const sections = [
  { value: 'members', label: '正式成员' },
  { value: 'eligibility', label: '准入名单' },
];
const memberRoles = [
  { value: 'member', label: '成员' },
  { value: 'admin', label: '管理员' },
];
const memberStatuses = [
  { value: 'active', label: '正常' },
  { value: 'disabled', label: '已停用' },
];
const eligibilityStatuses = [
  { value: 'allowed', label: '允许' },
  { value: 'blocked', label: '禁用' },
];

export function MembersAdminPanel() {
  const [section, setSection] = useState('members');
  const auth = useSessionStore(s => s.auth);
  return (
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminToolbar}><GlassTabs aria-label="成员管理区" options={sections} value={section} onValueChange={setSection} /></div>
      {auth.profile && canManageStudioInvites(auth) && <StudioInvitesCard key={auth.profile.subject} />}
      {section === 'members' ? <FormalMembers /> : <EligibilityEntries />}
    </div>
  );
}

function FormalMembers() {
  const members = useAdminQuery(punchApi.fetchAdminMembers, '加载成员列表失败', true, { permission: OrbitPermission.PunchMemberManage, cacheKey: ['members'], ttlMs: 60_000 });
  const studioMembers = useSessionStore((s) => s.studioMembers);
  const [search, setSearch] = useState('');
  const [grade, setGrade] = useState('all');
  const [status, setStatus] = useState('all');
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const [editor, setEditor] = useState<AdminMemberItem | null>(null);
  const [removing, setRemoving] = useState<AdminMemberItem | null>(null);
  const action = useAdminAction();
  const rows = members.data ?? [];
  const grades = [...new Set(rows.map((member) => member.enrollYear))].sort((a, b) => b - a);
  const term = search.trim().toLowerCase();
  const visible = rows.filter((member) => (
    (grade === 'all' || String(member.enrollYear) === grade)
      && (status === 'all' || member.status === status)
      && [member.displayName, member.username, member.realName, member.studentId].some((value) => value?.toLowerCase().includes(term))
  ));

  const resolveFormalMembers = () => {
    if (visible.length) {
      return <Table className={styles.adminTable} aria-label="正式成员">
        <thead><tr><th>成员</th><th>学号</th><th>年级</th><th>角色</th><th>状态</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{visible.map((member) => {
          const sso = resolveStudioMemberByHint({ handle: member.username, name: member.realName || member.displayName }, studioMembers);
          const name = sso?.name || formatMemberDisplayName(member);
          const avatar = sso?.avatar || member.avatarBase64 || member.avatarUrl || undefined;
          return (
            <tr key={member.id}>
              <td data-label="成员"><button type="button" className={styles.memberIdentity} onClick={() => setProfile({
                id: sso?.id, username: sso?.username || member.username, displayName: name, realName: sso?.name || member.realName || undefined,
                avatar, studioMember: sso,
              })}>
                <Avatar size="sm" src={avatar} alt="" fallback={member.avatarEmoji || name.slice(0, 1)} />
                {name}
              </button></td>
              <td data-label="学号">{member.studentId || '—'}</td>
              <td data-label="年级">{member.enrollYear || '—'}</td>
              <td data-label="角色"><Tag tone={member.role === PunchRole.Admin ? 'brand' : 'neutral'}>{member.role === PunchRole.Admin ? '管理员' : '成员'}</Tag></td>
              <td data-label="状态"><Tag tone={member.status === ManagedMemberState.Active ? 'success' : 'neutral'}>{member.status === ManagedMemberState.Active ? '正常' : '已停用'}</Tag></td>
              <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
                <Button className={styles.rowAction} size="sm" onClick={() => setEditor(member)}>编辑</Button>
                <Button className={styles.rowDanger} size="sm" variant="destructive" disabled={member.roleVerified} title={member.roleVerified ? '不能删除当前登录账号' : undefined}
                  onClick={() => setRemoving(member)}>删除</Button>
              </div></td>
            </tr>
          );
        })}</tbody>
      </Table>;
    }
    return <AdminEmpty title="没有符合条件的正式成员" />;
  };
  return (
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminToolbar}>
        <Input type="search" aria-label="搜索正式成员" value={search} onValueChange={setSearch} placeholder="搜索成员姓名或学号" />
        <Select aria-label="筛选入学年级" value={grade} onValueChange={(value) => { if (value !== null) setGrade(value); }}
          options={[{ value: 'all', label: '全部年级' }, ...grades.map((year) => ({ value: String(year), label: year ? `${year} 级` : '未填写' }))]} />
        <Select aria-label="筛选成员状态" value={status} onValueChange={(value) => { if (value !== null) setStatus(value); }}
          options={[{ value: 'all', label: '全部状态' }, ...memberStatuses]} />
      </div>
      <AdminQueryState {...members}>
        {resolveFormalMembers()}
      </AdminQueryState>
      <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
      {editor && <MemberEditor member={editor} busy={action.busy} onClose={() => setEditor(null)}
        onSave={(input) => void action.run(async () => {
          await punchApi.updateAdminMember(editor.id, input);
          invalidateAdminCache('members');
          invalidateAdminCache('attendance/durations');
          invalidateAdminCache('network/allowlist');
          setEditor(null);
          setGrade('all');
          members.reload();
        }, '更新成员失败', '成员资料已保存')} />}
      {removing && <AdminConfirm requireSlideToConfirm title="删除正式成员"
        description={`确认删除「${removing.displayName || removing.username}」的正式成员账号？此操作无法撤销。`}
        confirmLabel="确认删除" busy={action.busy} onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing.roleVerified) return;
          return action.run(async () => {
            await punchApi.deleteAdminMember(removing.id);
            invalidateAdminCache('members');
            invalidateAdminCache('attendance/durations');
            invalidateAdminCache('network/allowlist');
            setGrade('all');
            members.reload();
          }, '删除正式成员失败', '正式成员已删除', true);
        }} />}
    </div>
  );
}

function MemberEditor({ member, busy, onClose, onSave }: {
  member: AdminMemberItem;
  busy: boolean;
  onClose: () => void;
  onSave: (input: AdminUpdateMemberInput) => void;
}) {
  const [displayName, setDisplayName] = useState(member.displayName);
  const [realName, setRealName] = useState(member.realName ?? '');
  const [studentId, setStudentId] = useState(member.studentId ?? '');
  const [year, setYear] = useState(member.enrollYear ? String(member.enrollYear) : '');
  const [role, setRole] = useState(member.role);
  const [status, setStatus] = useState(member.status);
  const isSelf = Boolean(member.roleVerified);
  const validDisplayName = displayName.trim().length > 0;
  const enrollYear = Number(year);
  const changedYear = enrollYear !== (member.enrollYear || 0);
  const validYear = !changedYear || (Number.isInteger(enrollYear) && enrollYear >= 2000 && enrollYear <= new Date().getFullYear() + 1);
  const patch: AdminUpdateMemberInput = {};
  if (displayName.trim() !== member.displayName) patch.displayName = displayName.trim();
  if (realName.trim() !== (member.realName ?? '')) patch.realName = realName.trim() || null;
  if (studentId.trim() !== (member.studentId ?? '')) patch.studentId = studentId.trim() || null;
  if (changedYear) patch.enrollYear = enrollYear;
  if (!isSelf && role !== member.role) patch.role = role;
  if (!isSelf && status !== member.status) patch.status = status;
  const canSave = validDisplayName && validYear && Object.keys(patch).length > 0;

  return (
    <OrbitModalDialog open title={`编辑成员 · ${member.username}`} dismissible={!busy}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" form="captain-member-form" variant="primary" aria-busy={busy} disabled={!canSave || busy}>保存成员</Button>
      </>}
    >
      <form id="captain-member-form" className={surfaceStyles.adminFields} onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(patch);
      }}>
        <label>昵称<Input required maxLength={32} value={displayName} onValueChange={setDisplayName} disabled={busy} aria-invalid={!validDisplayName} />
          {!validDisplayName && <span className={surfaceStyles.adminHint}>昵称不能为空。</span>}
        </label>
        <label>真实姓名<Input maxLength={64} value={realName} onValueChange={setRealName} disabled={busy} /></label>
        <label>学号<Input maxLength={32} value={studentId} onValueChange={setStudentId} disabled={busy} /></label>
        <label>入学年级<Input type="number" step={1} value={year} onValueChange={setYear} disabled={busy} aria-invalid={!validYear} />
          {!validYear && <span className={surfaceStyles.adminHint}>请输入 2000 至 {new Date().getFullYear() + 1} 的整数年份。</span>}
        </label>
        <label>角色<Select options={memberRoles} value={role} onValueChange={(value) => setRole(value === 'admin' ? PunchRole.Admin : PunchRole.Member)} disabled={busy || isSelf} />
          {isSelf && <span className={surfaceStyles.adminHint}>不能修改当前登录账号的角色。</span>}
        </label>
        <label>状态<Select options={memberStatuses} value={status} onValueChange={(value) => setStatus(value === 'disabled' ? ManagedMemberState.Disabled : ManagedMemberState.Active)} disabled={busy || isSelf} />
          {isSelf && <span className={surfaceStyles.adminHint}>不能停用当前登录账号。</span>}
        </label>
      </form>
    </OrbitModalDialog>
  );
}

function EligibilityEntries() {
  const entries = useAdminQuery(punchApi.fetchEligibilityEntries, '加载准入名单失败', true, { permission: OrbitPermission.PunchMemberManage, cacheKey: ['eligibility'], ttlMs: 60_000 });
  const [editor, setEditor] = useState<MemberEligibilityEntry | 'new' | null>(null);
  const [removing, setRemoving] = useState<MemberEligibilityEntry | null>(null);
  const action = useAdminAction();

  const resolveEligibilityEntries = () => {
    if (entries.data?.length) {
      return <Table className={styles.adminTable} aria-label="准入名单">
        <thead><tr><th>学号</th><th>真实姓名</th><th>状态</th><th>备注</th><th>更新时间</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{entries.data.map((entry) => (
          <tr key={entry.id}>
            <td data-label="学号">{entry.studentId}</td>
            <td data-label="真实姓名">{entry.realName}</td>
            <td data-label="状态"><Tag tone={entry.status === NetworkEligibility.Allowed ? 'success' : 'warning'}>{entry.status === NetworkEligibility.Allowed ? '允许' : '禁用'}</Tag></td>
            <td data-label="备注">{entry.note || '—'}</td>
            <td data-label="更新时间">{formatAdminTime(entry.updatedAt)}</td>
            <td data-label="操作"><div className={surfaceStyles.adminToolbar}>
              <Button className={styles.rowAction} size="sm" disabled={action.busy} onClick={() => setEditor(entry)}>编辑</Button>
              <Button className={styles.rowAction} size="sm" disabled={action.busy} onClick={() => void action.run(async () => {
                await punchApi.updateEligibilityEntry(entry.id, { status: entry.status === NetworkEligibility.Allowed ? NetworkEligibility.Blocked : NetworkEligibility.Allowed });
                invalidateAdminCache('eligibility');
                entries.reload();
              }, '更新准入状态失败', '准入状态已更新')}>{entry.status === NetworkEligibility.Allowed ? '禁用' : '允许'}</Button>
              <Button className={styles.rowDanger} size="sm" disabled={action.busy} variant="destructive" onClick={() => setRemoving(entry)}>删除</Button>
            </div></td>
          </tr>
        ))}</tbody>
      </Table>;
    }
    return <AdminEmpty title="暂无准入名单" />;
  };
  return (
    <div className={surfaceStyles.adminStack}>
      <div><GlassButton material="tinted" className={surfaceStyles.adminPrimary} size="sm" disabled={action.busy} onClick={() => setEditor('new')}>新增准入记录</GlassButton></div>
      <AdminQueryState {...entries}>
        {resolveEligibilityEntries()}
      </AdminQueryState>
      {editor && <EligibilityEditor entry={editor === 'new' ? undefined : editor} busy={action.busy}
        onClose={() => setEditor(null)}
        onSave={({ studentId, realName, status, note }) => void action.run(async () => {
          if (editor === 'new') await punchApi.createEligibilityEntry({ studentId, realName, status, note: note || undefined });
          else await punchApi.updateEligibilityEntry(editor.id, { realName, status, note: note || null });
          setEditor(null);
          invalidateAdminCache('eligibility');
          entries.reload();
        }, '保存准入记录失败', '准入记录已保存')} />}
      {removing && <AdminConfirm requireSlideToConfirm title="删除准入记录"
        description={`确认从准入名单删除「${removing.realName}（${removing.studentId}）」？`}
        confirmLabel="确认删除" busy={action.busy} onClose={() => setRemoving(null)}
        onConfirm={() => action.run(async () => {
          await punchApi.deleteEligibilityEntry(removing.id);
          invalidateAdminCache('eligibility');
          entries.reload();
        }, '删除准入记录失败', '准入记录已删除', true)} />}
    </div>
  );
}

function EligibilityEditor({ entry, busy, onClose, onSave }: {
  entry?: MemberEligibilityEntry;
  busy: boolean;
  onClose: () => void;
  onSave: (input: { studentId: string; realName: string; status: MemberEligibilityEntry['status']; note: string }) => void;
}) {
  const [studentId, setStudentId] = useState(entry?.studentId ?? '');
  const [realName, setRealName] = useState(entry?.realName ?? '');
  const [status, setStatus] = useState(entry?.status ?? NetworkEligibility.Allowed);
  const [note, setNote] = useState(entry?.note ?? '');
  const valid = Boolean(studentId.trim() && realName.trim());

  return (
    <OrbitModalDialog open title={entry ? '编辑准入记录' : '新增准入记录'} dismissible={!busy}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" form="captain-eligibility-form" variant="primary" aria-busy={busy} disabled={!valid || busy}>保存记录</Button>
      </>}
    >
      <form id="captain-eligibility-form" className={surfaceStyles.adminStack} onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave({ studentId: studentId.trim(), realName: realName.trim(), status, note: note.trim() });
      }}>
        <div className={surfaceStyles.adminFields}>
          <label>学号<Input required value={studentId} onValueChange={setStudentId} maxLength={32} disabled={Boolean(entry) || busy} /></label>
          <label>真实姓名<Input required value={realName} onValueChange={setRealName} maxLength={48} disabled={busy} /></label>
        </div>
        <label>准入状态<Select options={eligibilityStatuses} value={status} onValueChange={(value) => setStatus(value === 'blocked' ? NetworkEligibility.Blocked : NetworkEligibility.Allowed)} disabled={busy} /></label>
        <label>备注<Textarea rows={3} value={note} onValueChange={setNote} maxLength={200} disabled={busy} /></label>
      </form>
    </OrbitModalDialog>
  );
}
