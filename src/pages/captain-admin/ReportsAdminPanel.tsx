import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, Message, Select, Tag, TextArea } from '@lec-space/liquidglass';
import type { AdminReportImage, AdminReportItem } from '@shared/punch';
import { punchApi, PunchApiError } from '@/services/punchApi';
import { AdminEmpty, AdminQueryState, formatAdminTime, useAdminAction, useAdminQuery } from './adminPanelShared';
import styles from './CaptainAdmin.module.css';
import surfaceStyles from '@/components/AdminSurface.module.css';

const states = [{ value: 'open', label: '待处理' }, { value: 'processed', label: '已处理' }];

export function ReportsAdminPanel() {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AdminReportItem | null>(null);
  const load = useCallback(() => punchApi.fetchAdminReports(page), [page]);
  const reports = useAdminQuery(load, '加载反馈失败');
  const data = reports.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return <div className={surfaceStyles.adminStack}>
    <AdminQueryState {...reports}>
      {data?.items.length ? <table className={styles.adminTable} aria-label="反馈与举报">
        <thead><tr><th>提交人</th><th>正文</th><th>图片</th><th>状态</th><th>处理人</th><th className={styles.adminActionsCol}>操作</th></tr></thead>
        <tbody>{data.items.map((item) => <tr key={item.id}>
          <td data-label="提交人">{item.reporterDisplayName || item.reporterUsername}<br />{formatAdminTime(item.createdAt)}</td>
          <td data-label="正文">{item.description.length > 100 ? item.description.slice(0, 100) + '…' : item.description}</td>
          <td data-label="图片"><Tag tone="neutral">{item.images.length} 张</Tag></td>
          <td data-label="状态"><Tag tone={item.processingStatus === 'processed' ? 'success' : 'warning'}>
            {item.processingStatus === 'processed' ? '已处理' : '待处理'}
          </Tag></td>
          <td data-label="处理人">{item.processedByDisplayName || item.processedBy || '—'}<br />{formatAdminTime(item.processedAt)}</td>
          <td data-label="操作"><Button size="small" onClick={() => setSelected(item)}>查看反馈</Button></td>
        </tr>)}</tbody>
      </table> : <AdminEmpty title="暂无反馈" />}
      {data && <div className={surfaceStyles.adminToolbar}>
        <Button size="small" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
        <span>第 {page} / {pages} 页，共 {data.total} 条</span>
        <Button size="small" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
      </div>}
    </AdminQueryState>
    {selected && <ReportDetails key={selected.id} item={selected} onClose={() => setSelected(null)}
      onSaved={() => { setSelected(null); reports.reload(); }} />}
  </div>;
}

function ReportDetails({ item, onClose, onSaved }: { item: AdminReportItem; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState(item.processingStatus);
  const [note, setNote] = useState(item.processingNote ?? '');
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const action = useAdminAction();
  const expired = Boolean(item.imagesPurgedAt || (item.imagesExpireAt && Date.parse(item.imagesExpireAt) <= Date.now()));
  return <Dialog open title={`反馈 · ${item.reporterDisplayName || item.reporterUsername}`} onOpenChange={(open) => { if (!open) onClose(); }}
    dismissible={!action.busy} size="large" footer={<>
      <Button disabled={action.busy} onClick={onClose}>关闭</Button>
      <Button variant="filled" loading={action.busy} onClick={() => void action.run(async () => {
        await punchApi.processAdminReport(item.id, { processingStatus: status, processingNote: note.trim() });
        onSaved();
      }, '处理反馈失败', '反馈已更新')}>保存处理结果</Button>
    </>}>
    <div className={surfaceStyles.adminStack}>
      <p className={styles.adminLongText}>{item.description}</p>
      {item.processingNote && <p className={styles.adminLongText}>上次处理备注：{item.processingNote}</p>}
      {expired ? <Message tone="info">图片已过期清理</Message> : item.images.length > 0 && <div className={surfaceStyles.phase2Images}>
        {item.images.map((image) => <ReportThumbnail key={image.id} reportId={item.id} image={image} onPreview={setPreview} />)}
      </div>}
      {preview && <div className={surfaceStyles.adminStack}>
        <img className={styles.phase2LargeImage} src={preview.url} alt={preview.name} />
        <div><Button size="small" onClick={() => setPreview(null)}>收起大图</Button></div>
      </div>}
      <label>处理状态<Select options={states} value={status} onValueChange={(value) => setStatus(value === 'processed' ? 'processed' : 'open')} /></label>
      <label>处理备注<TextArea value={note} onValueChange={setNote} rows={3} /></label>
    </div>
  </Dialog>;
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
      if (!controller.signal.aborted) setError(
        reason instanceof PunchApiError && reason.status === 404 ? '图片已过期清理' :
        reason instanceof Error ? reason.message : '图片加载失败',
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
