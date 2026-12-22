import { OrbitPermission } from '@shared/permissions';
import { invalidateAdminCache } from '@/services/queryCache';
import { MemberMention, resolveStudioMemberByHint } from '@/components/MemberMention';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { useSessionStore } from '@/stores/useOrbitStore';
import { Table } from '@lec-space/ui/table';
import { Textarea } from '@lec-space/ui/input';
import { Tag } from '@lec-space/ui/tag';
import { Select } from '@lec-space/ui/plain-select';
import { Callout } from '@lec-space/ui/callout';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { useCallback, useEffect, useState } from 'react';

import type { AdminReportImage, AdminReportItem } from '@shared/punch';
import { punchApi, PunchApiError } from '@/services/punchApi';
import { AdminEmpty, AdminQueryState, formatAdminTime, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const states = [{ value: 'open', label: '待处理' }, { value: 'processed', label: '已处理' }];

export function ReportsAdminPanel() {
  const [profile, setProfile] = useState<MemberProfileSeed | null>(null);
  const studioMembers = useSessionStore((state) => state.studioMembers);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AdminReportItem | null>(null);
  const load = useCallback(() => punchApi.fetchAdminReports(page), [page]);
  const reports = useAdminQuery(load, '加载反馈失败', true, { permission: OrbitPermission.PunchReportManage, cacheKey: ['reports', page] });
  const data = reports.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  function identity(handle?: string | null, name?: string | null) {
    return resolveStudioMemberByHint({ handle, name }, studioMembers)
      ? <MemberMention size="regular" handle={handle} name={name} onSelectMember={setProfile} />
      : name || handle || '—';
  }
  function displayName(handle?: string | null, name?: string | null) {
    return resolveStudioMemberByHint({ handle, name }, studioMembers)?.name || name || handle || '—';
  }

  const resolveReportsAdminPanel = () => {
    if (data?.items.length) {
      return <Table className={styles.adminTable} aria-label="反馈与举报">
        <thead><tr><th>提交人</th><th>正文</th><th>图片</th><th>状态</th><th>处理人</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{data.items.map((item) => <tr key={item.id}>
          <td data-label="提交人">{identity(item.reporterUsername, item.reporterDisplayName)}<small className={styles.reportTime}>{formatAdminTime(item.createdAt)}</small></td>
          <td data-label="正文">{item.description.length > 100 ? item.description.slice(0, 100) + '…' : item.description}</td>
          <td data-label="图片"><Tag tone="neutral">{item.images.length} 张</Tag></td>
          <td data-label="状态"><Tag tone={item.processingStatus === 'processed' ? 'success' : 'warning'}>
            {item.processingStatus === 'processed' ? '已处理' : '待处理'}
          </Tag></td>
          <td data-label="处理人">{identity(item.processedBy, item.processedByDisplayName)}{item.processedAt && <small className={styles.reportTime}>{formatAdminTime(item.processedAt)}</small>}</td>
          <td data-label="操作"><Button className={styles.rowAction} size="sm" onClick={() => setSelected(item)}>查看反馈</Button></td>
        </tr>)}</tbody>
      </Table>;
    }
    return <AdminEmpty title="暂无反馈" />;
  };
  return <div className={surfaceStyles.adminStack}>
    <AdminQueryState {...reports}>
      {resolveReportsAdminPanel()}
      {data && <div className={surfaceStyles.adminToolbar}>
        <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
        <span>第 {page} / {pages} 页，共 {data.total} 条</span>
        <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
    </AdminQueryState>
    <MemberProfileDialog seed={profile} onClose={() => setProfile(null)} />
    {selected && <ReportDetails reporterName={displayName(selected.reporterUsername, selected.reporterDisplayName)}
      processorName={displayName(selected.processedBy, selected.processedByDisplayName)} key={selected.id} item={selected} onClose={() => setSelected(null)}
      onSaved={() => { invalidateAdminCache('reports'); setSelected(null); reports.reload(); }} />}
  </div>;
}

function ReportDetails({ item, reporterName, processorName, onClose, onSaved }: { reporterName: string; processorName: string; item: AdminReportItem; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState(item.processingStatus);
  const [note, setNote] = useState(item.processingNote ?? '');
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const action = useAdminAction();
  const expired = Boolean(item.imagesPurgedAt || (item.imagesExpireAt && Date.parse(item.imagesExpireAt) <= Date.now()));
  return <OrbitModalDialog open title={`反馈 · ${reporterName}`} onOpenChange={(open) => { if (!open) onClose(); }}
    dismissible={!action.busy} size="lg" footer={<>
      <Button disabled={action.busy} onClick={onClose}>关闭</Button>
      <Button variant="primary" aria-busy={action.busy} disabled={action.busy} onClick={() => void action.run(async () => {
        await punchApi.processAdminReport(item.id, { processingStatus: status, processingNote: note.trim() });
        onSaved();
      }, '处理反馈失败', '反馈已更新')}>保存处理结果</Button>
    </>}>
    <div className={surfaceStyles.adminStack}>
      <div className={surfaceStyles.adminHint}>提交人 {reporterName} · {formatAdminTime(item.createdAt)}</div>
      <p className={styles.adminLongText}>{item.description}</p>
      {item.processedAt && <div className={surfaceStyles.adminHint}>处理人 {processorName} · {formatAdminTime(item.processedAt)}</div>}
      {item.processingNote && <p className={styles.adminLongText}>上次处理备注：{item.processingNote}</p>}
      {expired ? <Callout tone="info">过期图片已清理</Callout> : item.images.length > 0 && <div className={surfaceStyles.phase2Images}>
        {item.images.map((image) => <ReportThumbnail key={image.id} reportId={item.id} image={image} onPreview={setPreview} />)}
      </div>}
      {preview && <div className={surfaceStyles.adminStack}>
        <img className={styles.phase2LargeImage} src={preview.url} alt={preview.name} />
        <div><Button size="sm" onClick={() => setPreview(null)}>收起大图</Button></div>
      </div>}
      <label>处理状态<Select disabled={action.busy} options={states} value={status} onValueChange={(value) => setStatus(value === 'processed' ? 'processed' : 'open')} /></label>
      <label>处理备注<Textarea disabled={action.busy} value={note} onValueChange={setNote} rows={3} /></label>
    </div>
  </OrbitModalDialog>;
}

function ReportThumbnail({ reportId, image, onPreview }: {
  reportId: string; image: AdminReportImage; onPreview: (value: { url: string; name: string }) => void;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const loadImage = useCallback(async (signal: AbortSignal) => {
    return URL.createObjectURL(await punchApi.fetchAdminReportImageBlob(reportId, image.id, signal));
  }, [reportId, image.id]);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    void loadImage(controller.signal).then((next) => {
      if (controller.signal.aborted) URL.revokeObjectURL(next);
      else { objectUrl = next; setUrl(next); }
    }, (reason: unknown) => {
      const resolveReportThumbnail = () => {
        if (reason instanceof PunchApiError && reason.status === 404) {
          return '过期图片已清理';
        }
        if (reason instanceof Error) {
          return reason.message;
        }
        return '图片加载失败';
      };
      if (!controller.signal.aborted) setError(
        resolveReportThumbnail(),
      );
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [loadImage]);
  if (error) return <span className={surfaceStyles.adminHint}>{error}</span>;
  if (!url) return <span className={surfaceStyles.adminHint}>加载图片…</span>;
  return <Button className={surfaceStyles.phase2Thumbnail} aria-label={`预览 ${image.filename}`}
    onClick={() => onPreview({ url, name: image.filename })}><img src={url} alt={image.filename} /></Button>;
}
