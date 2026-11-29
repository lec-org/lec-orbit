import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, TextArea } from '@lec-space/liquidglass';
import { validateFeedbackImages } from '@shared/punchAdminPhase2';
import { punchApi } from '@/services/punchApi';
import { notifyToast } from '@/services/orbitToast';
import { useAdminAction } from '@/pages/captain-admin/adminPanelShared';
import styles from '@/pages/captain-admin/CaptainAdmin.module.css';

export function SubmitReportDialog() {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="small" onClick={() => setOpen(true)}>问题反馈</Button>
    {open && <ReportForm onClose={() => setOpen(false)} />}
  </>;
}

function ReportForm({ onClose }: { onClose: () => void }) {
  const [description, setDescription] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const requestKey = useRef<string | undefined>(undefined);
  const action = useAdminAction();
  useEffect(() => {
    const urls = images.map((image) => URL.createObjectURL(image));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [images]);
  return <Dialog open title="问题反馈" dismissible={!action.busy} onOpenChange={(open) => { if (!open) onClose(); }}
    footer={<>
      <Button disabled={action.busy} onClick={onClose}>取消</Button>
      <Button variant="filled" disabled={!description.trim()} loading={action.busy} onClick={() => void action.run(async () => {
        requestKey.current ??= crypto.randomUUID();
        await punchApi.submitPunchReport({ description, images, requestKey: requestKey.current });
        onClose();
      }, '提交反馈失败', '反馈已送达队长')}>提交反馈</Button>
    </>}>
    <div className={styles.adminStack}>
      <label>反馈正文<TextArea rows={5} maxLength={2000} disabled={action.busy} value={description}
        onValueChange={(value) => { requestKey.current = undefined; setDescription(value); }} /></label>
      <label>添加图片（最多 3 张，每张不超过 3 MB）
        <input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={action.busy || images.length >= 3}
          onChange={(event) => {
            const next = [...images, ...Array.from(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            const error = validateFeedbackImages(next);
            if (error) { notifyToast({ tone: 'error', title: error }); return; }
            requestKey.current = undefined;
            setImages(next);
          }} />
      </label>
      <div className={styles.phase2Images}>{previews.map((url, index) => <div key={url}>
        <img className={styles.phase2ThumbnailImage} src={url} alt={images[index]?.name || '反馈图片'} />
        <Button size="small" disabled={action.busy} onClick={() => {
          requestKey.current = undefined;
          setImages(images.filter((_, i) => i !== index));
        }}>移除</Button>
      </div>)}</div>
    </div>
  </Dialog>;
}
