import { MailVariableKind } from '../../shared/business-enums';
import { Select } from '@lec-space/ui/plain-select';
import { Switch } from '@lec-space/ui/plain-switch';
import { Input } from '@lec-space/ui/input';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 轻量变量配置弹窗（Loops / Intercom 范式）：
 * - 默认仅露出「变量名称」「预览示例值」「发信必填」3 个最核心属性，英文键自动生成，零工程门槛；
 * - 控件类型（含下拉选项）、提示语、折叠选填、批量列映射与英文键名收纳在「高级设置」折叠区。
 */
import { OrbitModalDialog } from '@/components/ui';
import { useEffect, useState, type JSX } from 'react';

import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import type { MailTemplateVariableDef } from '@shared/mailTemplates';
import styles from './CaptainAdmin.module.css';

interface MailVariableDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  initial: MailTemplateVariableDef;
  existingKeys: string[];
  onClose: () => void;
  onSave: (next: MailTemplateVariableDef, previousKey?: string) => void;
  onDelete?: (key: string) => void;
}

function generateAutoVarKey(label: string, existingKeys: string[]): string {
  const ascii = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const base = ascii && /^[a-z]/.test(ascii) ? ascii : 'field';
  let candidate = base;
  let seq = 1;
  const taken = new Set(existingKeys);
  while (taken.has(candidate)) {
    seq += 1;
    candidate = `${base}${seq}`;
  }
  return candidate;
}

export function MailVariableDialog({
  open,
  mode,
  initial,
  existingKeys,
  onClose,
  onSave,
  onDelete,
}: MailVariableDialogProps): JSX.Element {

  const [form, setForm] = useState<MailTemplateVariableDef>(initial);
  const [optionsRawText, setOptionsRawText] = useState<string>(() => (initial.options ?? []).join(', '));
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(mode === 'edit');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(initial);
    setOptionsRawText((initial.options ?? []).join(', '));
    setKeyManuallyEdited(mode === 'edit');
    setShowAdvanced(false);
    setError(null);
  }, [open, initial, mode]);

const handleLabelChange = (label: string) => {
    setForm((prev) => ({
      ...prev,
      label,
      key:
        mode === 'create' && !keyManuallyEdited
          ? generateAutoVarKey(label, existingKeys)
          : prev.key,
    }));
    setError(null);
  };

  const handleSubmit = () => {
    const label = form.label.trim();
    if (!label) {
      setError('请填写变量中文名称');
      return;
    }
    const resolvedKey =
      form.key.trim() || generateAutoVarKey(label, existingKeys);
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(resolvedKey)) {
      setError('变量键须为 1 至 40 个字符，只能使用英文字母、数字和下划线');
      setShowAdvanced(true);
      return;
    }
    const conflict = existingKeys.some(
      (k) => k === resolvedKey && (mode === 'create' || k !== initial.key),
    );
    if (conflict) {
      setError(`变量键 ${resolvedKey} 已存在，请换一个`);
      setShowAdvanced(true);
      return;
    }

    onSave(
      {
        ...form,
        key: resolvedKey,
        label,
        sample: form.sample,
        placeholder: form.placeholder?.trim() || undefined,
        options:
          form.kind === MailVariableKind.Select
            ? optionsRawText
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
      },
      mode === 'edit' ? initial.key : undefined,
    );
    onClose();
  };

  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={mode === 'create' ? '新建模板变量' : `配置变量：${initial.label || initial.key}`}
    >
      <div className={styles.dialogBody}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            变量名称 <span className={styles.requiredMark}>*</span>
          </span>
          <Input
            placeholder="例如：引路学长 / 报到地点"
            value={form.label}
            onValueChange={handleLabelChange}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.fieldLabel}>预览示例值（未填时自动展示该示例）</span>
          <Input
            placeholder="例如：张学长 / 明理楼 B305"
            value={form.sample}
            onValueChange={(v) => setForm((p) => ({ ...p, sample: v }))}
          />
        </label>

        <div className={styles.switchRow}>
          <div>
            <div className={styles.fieldLabel}>发信时必须填写</div>
          </div>
          <Switch
            aria-label="发信时必须填写" checked={Boolean(form.required)}
            onCheckedChange={(checked) => setForm((p) => ({ ...p, required: checked }))}
          />
        </div>

        {/* 工程属性统一收纳到高级折叠区，保持默认界面极致清爽 */}
        <Button
          type="button"
          className={styles.collapseToggle}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{showAdvanced ? '收起' : '展开'}高级设置</span>
        </Button>

        {showAdvanced && (
          <div className={styles.advancedBox}>
            <div className={styles.fieldRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>
                  英文变量键{mode === 'edit' ? '（为保留正文中的引用，创建后不可修改）' : ''}
                </span>
                <Input
                  placeholder="自动生成，如 mentor"
                  value={form.key}
                  disabled={mode === 'edit'}
                  onValueChange={(v) => {
                    if (mode === 'edit') return;
                    setKeyManuallyEdited(true);
                    setForm((p) => ({ ...p, key: v }));
                    setError(null);
                  }}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>发信页控件类型</span>
                <Select fullWidth aria-label="发信页控件类型" value={form.kind ?? MailVariableKind.Text}
                  options={[
                    { value: MailVariableKind.Text, label: '单行文本' }, { value: MailVariableKind.Textarea, label: '多行段落' },
                    { value: MailVariableKind.Select, label: '下拉选项' }, { value: MailVariableKind.Url, label: '链接 URL' },
                    { value: MailVariableKind.Boolean, label: '布尔开关' },
                  ] as const}
                  onValueChange={(kind) => {
                    if (!kind) return;
                    setForm(p => ({ ...p, kind }));
                    if (kind === MailVariableKind.Select && !optionsRawText.trim()) setOptionsRawText((form.sample || '选项一') + ', 选项二');
                  }} />
              </label>
            </div>

            {form.kind === MailVariableKind.Select && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>下拉候选项（逗号分隔）</span>
                <Input
                  placeholder="全栈开发方向, 后端方向, 算法方向, AI 工程方向"
                  value={optionsRawText}
                  onValueChange={setOptionsRawText}
                />
              </label>
            )}

            <div className={styles.fieldRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>输入框提示语（选填）</span>
                <Input
                  value={form.placeholder ?? ''}
                  onValueChange={(v) => setForm((p) => ({ ...p, placeholder: v }))}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>批量名单映射</span>
                <Select fullWidth aria-label="批量名单映射" value={form.batchColumn ?? ''}
                  options={[
                    { value: '', label: '按 CSV 表头自动匹配' },
                    { value: 'extra1', label: '无表头时也匹配第 3 列' }, { value: 'extra2', label: '无表头时也匹配第 4 列' },
                  ] as const}
                  onValueChange={column => setForm(p => ({ ...p, batchColumn: column || undefined }))} />
              </label>
            </div>

            <div className={styles.switchRow}>
              <div>
                <div className={styles.fieldLabel}>放到发信页的「更多发送设置」中</div>
              </div>
              <Switch
                aria-label="放到发信页的「更多发送设置」中" checked={Boolean(form.advanced)}
                onCheckedChange={(checked) => setForm((p) => ({ ...p, advanced: checked }))}
              />
            </div>
          </div>
        )}

        {error && <div className={styles.messageError}>{error}</div>}

        <div className={styles.dialogFooter}>
          {mode === 'edit' && onDelete && (
            <Button
              variant="default"
              icon={<Trash2 size={13} />}
              onClick={() => {
                onDelete(initial.key);
                onClose();
              }}
              style={{ marginRight: 'auto' }}
            >
              移除变量
            </Button>
          )}
          <Button variant="default" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" onClick={handleSubmit}>
            {mode === 'create' ? '创建并插入' : '保存修改'}
          </Button>
        </div>
      </div>
    </OrbitModalDialog>
  );
}
