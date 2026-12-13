import { OrbitPermission } from '@shared/permissions';
import { TeamEventState } from '../../shared/business-enums';
import { invalidateAdminCache } from '@/services/queryCache';
import { GlassButton } from '@lec-space/ui/button';
import { Tag } from '@lec-space/ui/tag';
import { Select } from '@lec-space/ui/plain-select';
import { Callout } from '@lec-space/ui/callout';
import { Input, Textarea } from '@lec-space/ui/input';
import { OrbitModalDialog } from '@/components/ui';
import { Button } from '@lec-space/ui/plain-button';
import { useState } from 'react';

import type { AdminTeamEventItem } from '@shared/punch';
import { punchApi } from '@/services/punchApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { AdminEmpty, AdminQueryState, formatAdminTime, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const eventLabels = { planned: '计划中', done: '已结束', cancelled: '已取消' };
const eventTones = { planned: 'brand', done: 'success', cancelled: 'neutral' } as const;
const statuses = Object.entries(eventLabels).map(([value, label]) => ({ value, label }));

export function TeamEventsAdminPanel() {
  const [status, setStatus] = useState('all');
  const [editor, setEditor] = useState<AdminTeamEventItem | 'new' | null>(null);
  const events = useAdminQuery(punchApi.fetchAdminTeamEvents, '加载团队活动失败', true, { permission: OrbitPermission.PunchMemberManage, cacheKey: ['events'] });
  const action = useAdminAction();
  const refreshPunchData = useOrbitStore((state) => state.refreshPunchData);
  const visible = events.data?.filter((event) => status === 'all' || event.status === status) ?? [];

  return (
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminToolbar}>
        <Select aria-label="按活动状态筛选" value={status} onValueChange={(value) => { if (value !== null) setStatus(value); }}
          options={[{ value: 'all', label: '全部状态' }, ...statuses]} />
        <GlassButton material="tinted" className={surfaceStyles.adminPrimary} size="sm" onClick={() => setEditor('new')}>新建活动</GlassButton>
      </div>
      <AdminQueryState {...events}>
        {events.data?.length === 200 && <Callout tone="info">接口最多返回按活动时间排序的最近 200 场活动。</Callout>}
        {visible.length ? (
          <ul className={surfaceStyles.adminDetailList}>
            {visible.map((event) => (
              <li className={styles.adminEvent} key={event.id}>
                <div>
                  <div className={surfaceStyles.adminToolbar}>
                    <strong>{event.title}</strong>
                    <Tag tone={eventTones[event.status]}>{eventLabels[event.status]}</Tag>
                    <time dateTime={event.eventAt}>{formatAdminTime(event.eventAt)}</time>
                  </div>
                  {event.description && <p className={styles.adminLongText}>{event.description}</p>}
                </div>
                <Button className={styles.rowAction} size="sm" onClick={() => setEditor(event)}>编辑活动</Button>
              </li>
            ))}
          </ul>
        ) : <AdminEmpty title="没有符合条件的团队活动" />}
      </AdminQueryState>
      {editor && (
        <TeamEventEditor event={editor === 'new' ? undefined : editor} busy={action.busy}
          onClose={() => setEditor(null)}
          onSave={(input) => void action.run(async () => {
            if (editor === 'new') {
              await punchApi.createAdminTeamEvent(input);
            } else {
              await punchApi.updateAdminTeamEvent(editor.id, { ...input, description: input.description ?? null });
            }
            setEditor(null);
            invalidateAdminCache('events');
            events.reload();
            void refreshPunchData({ afterWrite: true });
          }, '保存团队活动失败', '团队活动已保存')} />
      )}
    </div>
  );
}

function TeamEventEditor({ event, busy, onClose, onSave }: {
  event?: AdminTeamEventItem;
  busy: boolean;
  onClose: () => void;
  onSave: (input: { title: string; eventAt: string; status: AdminTeamEventItem['status']; description?: string }) => void;
}) {
  const [title, setTitle] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [status, setStatus] = useState(event?.status ?? TeamEventState.Planned);
  const [eventAt, setEventAt] = useState(() => {
    if (!event) return '';
    const date = new Date(event.eventAt);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [initialEventAt] = useState(eventAt);
  const date = new Date(eventAt);
  const valid = title.trim().length > 0 && Number.isFinite(date.getTime());

  return (
    <OrbitModalDialog open title={event ? '编辑活动' : '新建活动'} dismissible={!busy}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footer={<>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" form="captain-event-form" variant="primary" aria-busy={busy} disabled={!valid || busy}>保存活动</Button>
      </>}
    >
      <form id="captain-event-form" className={surfaceStyles.adminStack} onSubmit={(submit) => {
        submit.preventDefault();
        if (valid) onSave({
          title: title.trim(),
          eventAt: event && eventAt === initialEventAt ? event.eventAt : date.toISOString(),
          status,
          description: description.trim() || undefined,
        });
      }}>
        <label>标题<Input required value={title} onValueChange={setTitle} maxLength={120} disabled={busy} /></label>
        <div className={surfaceStyles.adminFields}>
          <label>活动时间<Input required type="datetime-local" value={eventAt} onValueChange={setEventAt} disabled={busy} /></label>
          <label>状态<Select options={statuses} value={status} onValueChange={(value) => setStatus(value as typeof status)} disabled={busy} /></label>
        </div>
        <label>描述<Textarea rows={4} value={description} onValueChange={setDescription} maxLength={1000} disabled={busy} /></label>
      </form>
    </OrbitModalDialog>
  );
}
