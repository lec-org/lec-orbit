import { MailVariableKind } from '../../shared/business-enums';
import { Select } from '@lec-space/ui/plain-select';
import { Table } from '@lec-space/ui/table';
import { Tag } from '@lec-space/ui/tag';
import { Switch } from '@lec-space/ui/plain-switch';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Input, Textarea } from '@lec-space/ui/input';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 独立视图 1：发信工作台（只做发信，不掺杂模板维护逻辑）。
 * 设计原则：
 * - 顶部仅一条轻量的模板选择栏（下拉/快速切换模板 + 一键跳转编辑该模板），去掉厚重的模板大卡片；
 * - 左侧仅保留「收件人（单人 / 批量一体）」与「当前模板关键信息（动态按模板变量声明渲染）」；
 * - 右侧常驻零延迟实时预览，未填字段自动以模板示例值展示，批量名单点选任意行即时切换右侧成稿。
 */
import { OrbitAlertDialog } from '@/components/ui';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';

import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Send,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  parseMailBatchRecipients,
  type ParsedBatchRecipient,
} from '@shared/mailBatchParser';
import {
  buildServerVarsForTemplate,
  isAbsoluteMailUrl,
  mergeTemplateVariableValues,
  RECIPIENT_NAME_VAR_KEYS,
  renderTemplatePreview,
  resolveMailBannerPaint,
  type MailTemplateDefinition,
  type MailTemplateVariableDef,
} from '@shared/mailTemplates';
import {
  orbitServerApi,
  type OrbitMailServiceStatus,
  type OrbitMailStatusCounts,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { MailPreviewPane } from './MailPreviewPane';
import styles from './CaptainAdmin.module.css';

type RecipientInputMode = 'single' | 'batch';

const STATUS_LABEL: Record<string, string> = {
  pending: '排队中',
  sending: '发送中',
  sent: '已发送',
  failed: '等待重试',
  dead: '已停止重试',
  cancelled: '已取消',
};

interface MailComposeViewProps {
  templates: MailTemplateDefinition[];
  selectedTemplateCode: string;
  onEditTemplate: (code: string) => void;
  onManageTemplates: () => void;
  serviceStatus: OrbitMailServiceStatus | null;
  onSentSuccess: () => void;
}

const shanghaiDateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function defaultIdempotencyKey(templateCode: string, toEmail: string): string {
  const datePart = shanghaiDateFormatter.format(new Date());
  const emailPart = toEmail.trim().toLowerCase() || 'recipient';
  return `${templateCode}:${datePart}:${emailPart}`;
}

function buildDefaultBatchKey(templateCode: string): string {
  return `${templateCode}-${shanghaiDateFormatter.format(new Date())}`;
}

export function MailComposeView({
  templates,
  selectedTemplateCode,
  onEditTemplate,
  onManageTemplates,
  serviceStatus,
  onSentSuccess,
}: MailComposeViewProps): JSX.Element {

  const activeTemplate = useMemo(
    () => templates.find((t) => t.code === selectedTemplateCode) ?? templates[0],
    [templates, selectedTemplateCode],
  );

  const [recipientMode, setRecipientMode] = useState<RecipientInputMode>('single');
  const [singleName, setSingleName] = useState('');
  const [singleEmail, setSingleEmail] = useState('');
  const [batchRawText, setBatchRawText] = useState('');
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0);
  const [customBatchKey, setCustomBatchKey] = useState<string | null>(null);
  const batchKey = customBatchKey ?? buildDefaultBatchKey(activeTemplate.code);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [subjectOverride, setSubjectOverride] = useState('');
  useEffect(() => {
    setCustomBatchKey(null);
    setIdempotencyKey('');
    setSubjectOverride('');
  }, [activeTemplate.code]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // 按模板 code 分别记住用户已填变量值，切换模板不丢草稿
  const [valuesByTemplate, setValuesByTemplate] = useState<
    Record<string, Record<string, string | boolean>>
  >({});

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [activeBatchCounts, setActiveBatchCounts] = useState<OrbitMailStatusCounts | null>(null);
  const activeBatchRef = useRef<string | null>(null);
  const batchRequestSeq = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      batchRequestSeq.current += 1;
    };
  }, []);

const currentValues = valuesByTemplate[activeTemplate.code] ?? {};

  const updateVarValue = (key: string, value: string | boolean) => {
    setValuesByTemplate((prev) => ({
      ...prev,
      [activeTemplate.code]: {
        ...(prev[activeTemplate.code] ?? {}),
        [key]: value,
      },
    }));
  };

  // 将模板变量拆分为：主表单字段 vs 折叠选填字段（收件人姓名由收件人区直接接管，避免重复填写）
  const { primaryVars, advancedVars, nameVarDef, extra1Var, extra2Var } = useMemo(() => {
    const nameDef = activeTemplate.variables.find((v) => RECIPIENT_NAME_VAR_KEYS.has(v.key)) ?? null;
    const formVars = activeTemplate.variables.filter((v) => !RECIPIENT_NAME_VAR_KEYS.has(v.key));
    return {
      nameVarDef: nameDef,
      primaryVars: formVars.filter((v) => !v.advanced),
      advancedVars: formVars.filter((v) => v.advanced),
      extra1Var: formVars.find((v) => v.batchColumn === 'extra1') ?? null,
      extra2Var: formVars.find((v) => v.batchColumn === 'extra2') ?? null,
    };
  }, [activeTemplate]);

  const requireRecipientName = Boolean(nameVarDef?.required);
  const parsedBatch = useMemo(
    () =>
      parseMailBatchRecipients(batchRawText, activeTemplate.variables, {
        requireName: requireRecipientName,
      }),
    [batchRawText, activeTemplate.variables, requireRecipientName],
  );

  const validIndexByLineNumber = useMemo(() => {
    const map = new Map<number, number>();
    parsedBatch.validRows.forEach((row, idx) => {
      map.set(row.lineNumber, idx);
    });
    return map;
  }, [parsedBatch.validRows]);

  const safeSelectedBatchRow: ParsedBatchRecipient | null = useMemo(() => {
    if (recipientMode !== 'batch' || parsedBatch.validRows.length === 0) return null;
    return (
      parsedBatch.validRows[Math.min(selectedBatchIndex, parsedBatch.validRows.length - 1)] ?? null
    );
  }, [recipientMode, parsedBatch.validRows, selectedBatchIndex]);

  const previewRecipientName =
    recipientMode === 'batch' ? (safeSelectedBatchRow?.name ?? '') : singleName;
  const previewRecipientEmail =
    recipientMode === 'batch'
      ? (safeSelectedBatchRow?.email ?? 'student@qq.com')
      : singleEmail.trim() || 'student@qq.com';

  // 预览侧与实发侧共用同一套变量合并规则（含收件人姓名与批量名单映射模式判定），消除两者分叉
  const mergedPreviewValues = useMemo(
    () =>
      mergeTemplateVariableValues(
        activeTemplate,
        currentValues,
        previewRecipientName,
        safeSelectedBatchRow ?? undefined,
      ),
    [activeTemplate, currentValues, previewRecipientName, safeSelectedBatchRow],
  );

  const livePreview = useMemo(
    () =>
      renderTemplatePreview(activeTemplate, mergedPreviewValues, {
        subjectOverride,
        useSampleFallback: true,
      }),
    [activeTemplate, mergedPreviewValues, subjectOverride],
  );

  const handleFillSample = () => {
    const sampleMap: Record<string, string | boolean> = {};
    for (const def of activeTemplate.variables) {
      if (RECIPIENT_NAME_VAR_KEYS.has(def.key)) continue;
      sampleMap[def.key] = def.kind === MailVariableKind.Boolean ? def.sample !== 'false' : def.sample;
    }
    setValuesByTemplate((prev) => ({
      ...prev,
      [activeTemplate.code]: sampleMap,
    }));
    if (recipientMode === 'single' && !singleName.trim()) {
      setSingleName(nameVarDef?.sample || '陈同学');
    }
    if (recipientMode === 'batch' && !batchRawText.trim()) {
      const col3 = extra1Var?.label ?? '方向或时间';
      const col4 = extra2Var?.label ?? '备注';
      setBatchRawText(
        `邮箱,姓名,${col3},${col4}\nstudent1@qq.com,陈同学,${extra1Var?.sample || '全栈开发方向'},${extra2Var?.sample || '请周五前加群'}\nstudent2@163.com,李同学,算法与后端方向,带笔记本电脑`,
      );
      setSelectedBatchIndex(0);
    }
    notifyToast({ tone: 'info', title: '已按当前模板填入示例数据' });
  };

  const singleEmailTrimmed = singleEmail.trim();
  const isSingleEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(singleEmailTrimmed);
  const canSubmitSend =
    recipientMode === 'single'
      ? Boolean(isSingleEmailValid && (!requireRecipientName || singleName.trim()))
      : Boolean(
          batchKey.trim() &&
            parsedBatch.validRows.length > 0 &&
            parsedBatch.validRows.length <= 1000 &&
            parsedBatch.invalidCount === 0,
        );

  const refreshActiveBatch = async (batchId: string) => {
    if (!mounted.current || activeBatchRef.current !== batchId) return;
    const sequence = ++batchRequestSeq.current;
    try {
      const res = await orbitServerApi.getMailBatch(batchId);
      if (sequence !== batchRequestSeq.current || activeBatchRef.current !== batchId) return;
      setActiveBatchCounts(res.counts);
    } catch {
      // 忽略瞬时轮询失败
    }
  };

  const handleRetryBatch = async () => {
    if (!activeBatchId) return;
    try {
      const res = await orbitServerApi.retryMailBatch(activeBatchId);
      notifyToast({ tone: 'success', title: `已将 ${res.retriedCount} 封邮件重新加入发信队列` });
      void refreshActiveBatch(activeBatchId);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '批次重试失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleConfirmSend = async () => {
    if (sending) return;
    if (recipientMode === 'batch' && parsedBatch.validRows.length > 1000) {
      notifyToast({
        tone: 'error',
        title: '超出单次批量发信上限',
        description: '单次最多支持 1000 位收件人，请分批发送。',
      });
      return;
    }
    const singleVars = buildServerVarsForTemplate(activeTemplate, currentValues, singleName);
    const batchRecipients = recipientMode === 'batch' ? parsedBatch.validRows.map((row) => ({
      toEmail: row.email,
      toName: row.name,
      subjectOverride: subjectOverride.trim() || undefined,
      vars: buildServerVarsForTemplate(activeTemplate, currentValues, row.name, row),
      lineNumber: row.lineNumber,
    })) : [];
    const recipients = recipientMode === 'single' ? [{ vars: singleVars, lineNumber: undefined }] : batchRecipients;

    const requiredMissing = new Set<string>();
    for (const { vars, lineNumber } of recipients) {
      for (const def of activeTemplate.variables) {
        if (def.kind === MailVariableKind.Boolean) continue;
        const value = vars[def.key];
        const label = lineNumber === undefined ? def.label : `${def.label}（第 ${lineNumber} 行）`;
        if (def.kind === 'url' && typeof value === 'string' && !isAbsoluteMailUrl(value)) {
          notifyToast({
            tone: 'error',
            title: `链接字段「${label}」格式无效`,
            description: '请填写以 http:// 或 https:// 开头的完整地址。',
          });
          return;
        }
        if (def.required && !value) requiredMissing.add(label);
      }
    }
    if (requiredMissing.size > 0) {
      notifyToast({
        tone: 'error',
        title: '请补全必填项',
        description: `缺少：${[...requiredMissing].join('、')}`,
      });
      return;
    }

    setSending(true);
    try {
      if (recipientMode === 'single') {
        const resolvedKey =
          idempotencyKey.trim() || defaultIdempotencyKey(activeTemplate.code, singleEmail);
        const res = await orbitServerApi.sendMail({
          idempotencyKey: resolvedKey,
          templateId: activeTemplate.code,
          toEmail: singleEmail.trim(),
          toName: singleName.trim() || undefined,
          subjectOverride: subjectOverride.trim() || undefined,
          vars: singleVars,
        });
        setConfirmOpen(false);
        notifyToast({
          tone: res.deduplicated ? 'info' : 'success',
          title: res.deduplicated ? '邮件已提交过，未重复发送' : '已加入发信队列',
          description: res.deduplicated
            ? `幂等键 ${resolvedKey} 对应的邮件状态：${STATUS_LABEL[res.message.status] ?? res.message.status}`
            : `收件人：${res.message.toEmail}`,
        });
      } else {
        const res = await orbitServerApi.sendMailBatch({
          batchKey: batchKey.trim(),
          templateId: activeTemplate.code,
          recipients: batchRecipients.map(({ lineNumber: _lineNumber, ...recipient }) => recipient),
        });
        if (!mounted.current) {
          onSentSuccess();
          return;
        }
        setConfirmOpen(false);
        activeBatchRef.current = res.batchId;
        setActiveBatchCounts(null);
        setActiveBatchId(res.batchId);
        notifyToast({
          tone: res.deduplicated > 0 && res.queued === 0 ? 'info' : 'success',
          title: `已将 ${res.queued} 封邮件加入发信队列，跳过 ${res.deduplicated} 封重复邮件`,
          description:
            res.deduplicated > 0
              ? `批次前缀 ${batchKey.trim()} 下有 ${res.deduplicated} 封邮件的幂等键与已有记录重复。`
              : `批次 ${res.batchId.slice(0, 8)} 的邮件按每分钟的发送上限处理。`,
        });
        void refreshActiveBatch(res.batchId);
      }
      onSentSuccess();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '提交邮件时出错',
        description: err instanceof Error ? err.message : '请核对收件人和必填项',
      });
    } finally {
      setSending(false);
    }
  };

  const renderVariableField = (def: MailTemplateVariableDef) => {
    if (def.kind === MailVariableKind.Boolean) {
      const checked =
        typeof currentValues[def.key] === 'boolean'
          ? (currentValues[def.key] as boolean)
          : def.sample !== 'false';
      return (
        <div key={def.key} className={styles.switchRow}>
          <div>
            <div className={styles.fieldLabel}>{def.label}</div>
            {def.placeholder && <span className={styles.fieldHint}>{def.placeholder}</span>}
          </div>
          <Switch aria-label={def.label} checked={checked} onCheckedChange={(v) => updateVarValue(def.key, v)} />
        </div>
      );
    }

    const val = typeof currentValues[def.key] === 'string' ? (currentValues[def.key] as string) : '';
    const resolveBatchHint = () => {
      if (recipientMode === 'batch' && def.batchColumn) {
        if (def.batchColumn === 'extra1') {
          return '（名单第 3 列可覆盖）';
        }
        return '（名单第 4 列可覆盖）';
      }
      return '';
    };
    const batchHint = resolveBatchHint();

    if (def.kind === 'select') {
      const options = def.options ?? [];
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <Select fullWidth aria-label={def.label} value={val}
            onValueChange={value => updateVarValue(def.key, value ?? '')}
            options={[
              { value: '', label: def.placeholder || '请选择' + def.label },
              ...options.map(option => ({ value: option, label: option })),
              ...(val && !options.includes(val) ? [{ value: val, label: val }] : []),
            ]} />
        </label>
      );
    }

    if (def.kind === 'textarea') {
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <Textarea
            rows={3}
            placeholder={def.placeholder || def.sample || `填写${def.label}`}
            value={val}
            onValueChange={(v) => updateVarValue(def.key, v)}
          />
        </label>
      );
    }

    return (
      <label key={def.key} className={styles.field}>
        <span className={styles.fieldLabel}>
          {def.label}
          {batchHint}
          {def.required && <span className={styles.requiredMark}>*</span>}
        </span>
        <Input
          placeholder={def.placeholder || def.sample || `填写${def.label}`}
          value={val}
          onValueChange={(v) => updateVarValue(def.key, v)}
        />
      </label>
    );
  };

  const handleCopyCsvHeader = async () => {
    const headerCells = [
      '邮箱',
      nameVarDef?.label || '姓名',
      ...primaryVars.map((v) => v.label),
    ];
    const csvHeader = headerCells.join(',');
    try {
      await navigator.clipboard.writeText(csvHeader);
      notifyToast({
        tone: 'success',
        title: '已复制当前模板 CSV 表头',
        description: csvHeader,
      });
    } catch {
      notifyToast({ tone: 'info', title: '表头格式', description: csvHeader });
    }
  };

  const swatchCss = resolveMailBannerPaint(activeTemplate.bannerTheme).swatch;

  const resolveDescription = () => {
    if (recipientMode === 'single') {
      return <>
        使用「{activeTemplate.name}」模板，收件人为{' '}
        <strong>{singleName.trim() ? `${singleName.trim()} (${singleEmail.trim()})` : singleEmail.trim()}</strong>，邮件主题为「{livePreview.subject}」。确认后，邮件将加入发信队列。
      </>;
    }
    return <>
      使用「{activeTemplate.name}」模板，共 <strong>{parsedBatch.validRows.length} 位收件人</strong>，批次前缀为 {batchKey.trim()}。确认后，邮件将加入发信队列，按每分钟的发送上限处理。系统会跳过重复邮箱和同一批次中幂等键重复的邮件。
    </>;
  };
  const renderPrimaryVariables = () => {
    if (primaryVars.length > 0) {
      return <div className={styles.dynamicFieldGrid}>
        {primaryVars.map((def) => (
          <div
            key={def.key}
            className={
              def.kind === MailVariableKind.Textarea || def.kind === 'boolean'
                ? styles.dynamicFieldFull
                : undefined
            }
          >
            {renderVariableField(def)}
          </div>
        ))}
      </div>;
    }
    return null;
  };
  const resolveMailComposeView = () => {
    if (recipientMode === 'single') {
      return <div className={styles.fieldRow}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            {nameVarDef?.label ?? '收件人姓名'}
            {nameVarDef?.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <Input
            placeholder={nameVarDef?.placeholder || '陈同学'}
            value={singleName}
            onValueChange={setSingleName}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            收件人邮箱 <span className={styles.requiredMark}>*</span>
          </span>
          <Input
            placeholder="student@qq.com"
            value={singleEmail}
            onValueChange={setSingleEmail}
          />
        </label>
      </div>;
    }
    return <>
      <div className={styles.field}>
        <div className={styles.fieldLabelRow}>
          <span className={styles.fieldLabel}>
            首行可填表头，系统会按变量中文名或变量键自动匹配各列，列数不限。
          </span>
          <Button
            variant="default"
            size="sm"
            icon={<Copy size={12} />}
            onClick={() => void handleCopyCsvHeader()}
          >
            复制表头模板
          </Button>
        </div>
        <Textarea
          rows={5}
          placeholder={`邮箱,姓名,${primaryVars.slice(0, 3).map((v) => v.label).join(',') || '备注'}\nstudent1@qq.com,陈同学,${primaryVars.slice(0, 3).map((v) => v.sample || '').join(',')}`}
          value={batchRawText}
          onValueChange={(v) => {
            setBatchRawText(v);
            setSelectedBatchIndex(0);
          }}
        />
      </div>

      {parsedBatch.rows.length > 0 && (
        <>
          <div className={styles.parseSummaryRow}>
            <Tag tone="success" icon={<Users size={12} />}>
              有效 {parsedBatch.validRows.length} 人
            </Tag>
            {parsedBatch.matchedColumns.length > 0 && (
              <Tag tone="brand">
                表头匹配 {parsedBatch.matchedColumns.length} 列：
                {parsedBatch.matchedColumns.map((c) => c.varLabel).join(' / ')}
              </Tag>
            )}
            {parsedBatch.duplicateCount > 0 && (
              <Tag tone="warning">重复邮箱 {parsedBatch.duplicateCount} 个</Tag>
            )}
            {parsedBatch.invalidCount > 0 && (
              <Tag tone="danger">格式有误 {parsedBatch.invalidCount} 行</Tag>
            )}
            {parsedBatch.validRows.length > 1000 && (
              <Tag tone="danger">
                超出单批上限（{parsedBatch.validRows.length}/1000），请分批发送
              </Tag>
            )}
            <span className={styles.fieldHint}>点击任意有效行即可在右侧切换预览</span>
          </div>

          <div className={styles.tableScroll}>
            <Table className={styles.dataTable}>
              <thead>
                <tr>
                  <th>行</th>
                  <th>姓名</th>
                  <th>邮箱</th>
                  {parsedBatch.matchedColumns.length > 0
                    ? parsedBatch.matchedColumns.slice(0, 3).map((col) => (
                      <th key={col.varKey}>{col.varLabel}</th>
                    ))
                    : extra1Var && <th>{extra1Var.label}</th>}
                  <th>校验</th>
                </tr>
              </thead>
              <tbody>
                {parsedBatch.rows.map((row) => {
                  const isValid = !row.error && !row.isDuplicate;
                  const validIdx = isValid
                    ? (validIndexByLineNumber.get(row.lineNumber) ?? -1)
                    : -1;
                  const selected =
                    isValid &&
                    safeSelectedBatchRow?.lineNumber === row.lineNumber;
                  const renderRecipientValidity = () => {
                    if (isValid) {
                      return <Tag tone={selected ? 'brand' : 'success'}>
                        {selected ? '预览中' : '就绪'}
                      </Tag>;
                    }
                    if (row.isDuplicate) {
                      return <Tag tone="warning">{row.error || '重复邮箱'}</Tag>;
                    }
                    return <Tag tone="danger">{row.error}</Tag>;
                  };
                  const resolveTrClassName = () => {
                    if (selected) {
                      return styles.rowSelected;
                    }
                    if (isValid) {
                      return styles.rowClickable;
                    }
                    if (row.isDuplicate) {
                      return styles.rowDuplicate;
                    }
                    return styles.rowError;
                  };
                  return (
                    <tr
                      key={`${row.lineNumber}-${row.email}-${row.name}`}
                      className={
                        resolveTrClassName()
                      }
                      onClick={() => {
                        if (isValid && validIdx >= 0) {
                          setSelectedBatchIndex(validIdx);
                        }
                      }}
                    >
                      <td>{row.lineNumber}</td>
                      <td>{row.name || '—'}</td>
                      <td>{row.email || '—'}</td>
                      {parsedBatch.matchedColumns.length > 0
                        ? parsedBatch.matchedColumns.slice(0, 3).map((col) => (
                          <td key={col.varKey}>
                            {row.mappedVars[col.varKey] || '沿用默认'}
                          </td>
                        ))
                        : extra1Var && <td>{row.extra1 || '沿用默认'}</td>}
                      <td>
                        {renderRecipientValidity()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </>
      )}
    </>;
  };
  return (
    <>
      {/* 顶部当前模板高亮展示条：不做下拉选择，点击高亮模板名直接跳转编辑该模板 */}
      <div className={styles.composeTemplateBar}>
        <div className={styles.composeTemplateLeft}>
          <span className={styles.templateSelectLabel}>当前模板</span>
          <Button
            type="button"
            className={styles.templateHighlightBadge}
            onClick={() => onEditTemplate(activeTemplate.code)}
            title="点击前往编辑该模板" aria-label="点击前往编辑该模板"
          >
            <span className={styles.templateSwatchDot} style={{ background: swatchCss }} />
            <span>{activeTemplate.name}</span>
            <ArrowUpRight size={13} className={styles.templateHighlightArrow} />
          </Button>
          {activeTemplate.description && (
            <span className={styles.composeTemplateDesc}>{activeTemplate.description}</span>
          )}
        </div>

        <div className={styles.actionRow}>
          <Button
            variant="default"
            size="sm"
            icon={<Sparkles size={13} />}
            onClick={handleFillSample}
          >
            填入示例
          </Button>
          <Button
            variant="default"
            size="sm"
            icon={<FileCode2 size={13} />}
            onClick={onManageTemplates}
          >
            切换模板
          </Button>
        </div>
      </div>

      {/* 左右双栏：左填收件人与模板关键信息 / 右常驻实时预览 */}
      <div className={styles.composeGrid}>
        <div className={styles.formStack}>
          <Card
            title="收件人"
            action={
              <SegmentedControl aria-label="收件人录入方式"
                value={recipientMode}
                onValueChange={(v) => setRecipientMode(v as RecipientInputMode)}
                options={[
                  { value: 'single', label: '单个收件人' },
                  { value: 'batch', label: '批量粘贴名单' },
                ]}
              />
            }
          >
            <div className={styles.formStack}>
              {resolveMailComposeView()}
            </div>
          </Card>

          <Card title="填写关键信息">
            <div className={styles.formStack}>
              {renderPrimaryVariables()}

              {/* 低频选填项与幂等配置统一折叠 */}
              <Button
                type="button"
                className={styles.collapseToggle}
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>
                  {showAdvanced ? '收起' : '展开'}更多发送设置
                  {advancedVars.length > 0 ? `（含 ${advancedVars.length} 个模板变量）` : ''}
                </span>
              </Button>

              {showAdvanced && (
                <div className={styles.advancedBox}>
                  {advancedVars.map((def) => renderVariableField(def))}

                  <div className={styles.fieldRow}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>自定义邮件标题（留空按模板生成）</span>
                      <Input
                        placeholder={livePreview.subject}
                        value={subjectOverride}
                        onValueChange={setSubjectOverride}
                      />
                    </label>
                    {recipientMode === 'single' ? (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>防重发幂等键（选填）</span>
                        <Input
                          placeholder={defaultIdempotencyKey(activeTemplate.code, singleEmail)}
                          value={idempotencyKey}
                          onValueChange={setIdempotencyKey}
                        />
                      </label>
                    ) : (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>批次幂等前缀（防重发）</span>
                        <Input
                          placeholder="recruit-2026-fall-offer"
                          value={batchKey}
                          onValueChange={setCustomBatchKey}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              <div className={styles.actionRow}>
                <Button
                  variant="primary"
                  icon={<Send size={14} />}
                  disabled={!canSubmitSend}
                  onClick={() => setConfirmOpen(true)}
                >
                  {recipientMode === 'single'
                    ? '加入发信队列'
                    : `批量加入发信队列（${parsedBatch.validRows.length} 人）`}
                </Button>
                {recipientMode === 'batch' && parsedBatch.invalidCount > 0 && (
                  <span className={styles.fieldHint}>
                    名单中有 {parsedBatch.invalidCount} 行格式有误，请修改后再发送
                  </span>
                )}
              </div>
            </div>
          </Card>

          {activeBatchId && activeBatchCounts && (
            <Card
              title={`最近批次投递进度 · ${activeBatchId.slice(0, 8)}`}
              action={
                <div className={styles.actionRow}>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => void refreshActiveBatch(activeBatchId)}
                  >
                    刷新进度
                  </Button>
                  {activeBatchCounts.failed + activeBatchCounts.dead > 0 && (
                    <Button variant="primary" size="sm" onClick={() => void handleRetryBatch()}>
                      重试失败项
                    </Button>
                  )}
                </div>
              }
            >
              <div className={styles.parseSummaryRow}>
                <Tag tone="neutral">总计 {activeBatchCounts.total}</Tag>
                <Tag tone="brand">
                  排队/发送中 {activeBatchCounts.pending + activeBatchCounts.sending}
                </Tag>
                <Tag tone="success">已发送 {activeBatchCounts.sent}</Tag>
                <Tag tone="warning">待重试 {activeBatchCounts.failed}</Tag>
                <Tag tone="danger">已停止重试 {activeBatchCounts.dead}</Tag>
              </div>
            </Card>
          )}
        </div>

        <MailPreviewPane
          title="实时邮件预览"
          preview={livePreview}
          fromName={serviceStatus?.fromName}
          fromAddress={serviceStatus?.fromAddress}
          recipientLabel={
            previewRecipientName
              ? `${previewRecipientName} <${previewRecipientEmail}>`
              : previewRecipientEmail
          }
        />
      </div>

      {/* 发前二次确认弹窗 */}
      <OrbitAlertDialog open={confirmOpen} busy={sending}
        onOpenChange={open => { if (!sending) setConfirmOpen(open); }}
        title={recipientMode === 'single' ? '确认发送官方邮件' : '确认批量发送'}
        description={resolveDescription()}
        confirmLabel="确认加入发信队列" confirmVariant="primary" onConfirm={handleConfirmSend} />
    </>
  );
}
