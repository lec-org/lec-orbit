import { Tag } from '@lec-space/ui/tag';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 独立视图 2：邮件模板管理工作台。
 * - 默认视图：左侧清爽纯列表（模板名 / 场景描述 / 变量摘要）+ 右侧一体化实时成稿预览；
 * - 编辑 / 新建态：切入沉浸式「所见即所得邮件画板编辑器（MailCanvasEditor）」，释放全部屏幕空间。
 */
import { OrbitAlertDialog } from '@/components/ui';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';

import { Copy, PencilLine, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import {
  createBlankTemplateDraft,
  renderTemplatePreview,
  resolveMailBannerPaint,
  type MailTemplateDefinition,
  type SaveMailTemplatePayload,
} from '@shared/mailTemplates';
import { notifyToast } from '@/services/orbitToast';
import { MailCanvasEditor } from './MailCanvasEditor';
import { MailPreviewPane } from './MailPreviewPane';
import styles from './CaptainAdmin.module.css';

interface MailTemplatesViewProps {
  templates: MailTemplateDefinition[];
  editingCode: string | null;
  isLocalFallback: boolean;
  readOnly: boolean;
  onStartEdit: (code: string | null) => void;
  onEditorOpenChange?: (open: boolean) => void;
  onUseForCompose: (code: string) => void;
  onSaveTemplate: (
    mode: 'create' | 'update',
    code: string,
    payload: SaveMailTemplatePayload,
  ) => Promise<MailTemplateDefinition>;
  onDeleteOrResetTemplate: (code: string) => Promise<void>;
}

function toDraftFromTemplate(tpl: MailTemplateDefinition): SaveMailTemplatePayload {
  return {
    code: tpl.code,
    name: tpl.name,
    description: tpl.description,
    defaultTag: tpl.defaultTag,
    bannerTheme: tpl.bannerTheme,
    bannerSubtitle: tpl.bannerSubtitle,
    bannerSlogan: tpl.bannerSlogan,
    subjectTemplate: tpl.subjectTemplate,
    bodyTemplate: tpl.bodyTemplate,
    infoRows: tpl.infoRows.map((r) => ({ ...r })),
    signature: tpl.signature,
    disclaimer: tpl.disclaimer,
    variables: tpl.variables.map((v) => ({ ...v })),
  };
}

export function MailTemplatesView({
  templates,
  editingCode,
  isLocalFallback,
  readOnly,
  onStartEdit,
  onEditorOpenChange,
  onUseForCompose,
  onSaveTemplate,
  onDeleteOrResetTemplate,
}: MailTemplatesViewProps): JSX.Element {
  const [creatingNew, setCreatingNew] = useState(false);
  // 首帧挂载即按外部传入的 editingCode 同步初始化草稿，避免 TipTap 以空白草稿初始化后覆写原模板
  const [draft, setDraft] = useState<SaveMailTemplatePayload>(() => {
    const initial = editingCode ? templates.find((t) => t.code === editingCode) : undefined;
    return initial ? toDraftFromTemplate(initial) : createBlankTemplateDraft();
  });
  const [draftSyncVersion, setDraftSyncVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<MailTemplateDefinition | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedListCode, setSelectedListCode] = useState<string>(
    () => editingCode || templates[0]?.code || 'recruit-offer',
  );

  const lastEditingKeyRef = useRef<string | null>(
    editingCode && templates.some((t) => t.code === editingCode) ? editingCode : null,
  );

  const selectedListTemplate = useMemo(
    () => templates.find((t) => t.code === selectedListCode) ?? templates[0] ?? null,
    [templates, selectedListCode],
  );

  const selectedListPreview = useMemo(
    () =>
      selectedListTemplate
        ? renderTemplatePreview(selectedListTemplate, {}, { useSampleFallback: true })
        : null,
    [selectedListTemplate],
  );

  // 当外部传入 editingCode（如发信页点击顶部高亮模板胶囊）时，在副作用中同步画板草稿，避免 render 期 setState
  const activeEditingTemplate = useMemo(
    () => (editingCode ? templates.find((t) => t.code === editingCode) ?? null : null),
    [editingCode, templates],
  );

  useEffect(() => {
    if (editingCode && activeEditingTemplate && lastEditingKeyRef.current !== editingCode) {
      lastEditingKeyRef.current = editingCode;
      setCreatingNew(false);
      setDraft(toDraftFromTemplate(activeEditingTemplate));
      setDraftSyncVersion((v) => v + 1);
    } else if (!editingCode && !creatingNew && lastEditingKeyRef.current !== null) {
      lastEditingKeyRef.current = null;
    }
  }, [editingCode, activeEditingTemplate, creatingNew]);

const isEditorOpen = !readOnly && (creatingNew || Boolean(activeEditingTemplate));

  // 通知父容器开关沉浸模式（编辑画板打开时隐藏外层多余顶栏与二级侧栏）
  useEffect(() => {
    onEditorOpenChange?.(isEditorOpen);
    return () => {
      onEditorOpenChange?.(false);
    };
  }, [isEditorOpen, onEditorOpenChange]);

  const openCreateEditor = () => {
    lastEditingKeyRef.current = '__new__';
    setCreatingNew(true);
    onStartEdit(null);
    setDraft(createBlankTemplateDraft());
  };

  const openEditEditor = (tpl: MailTemplateDefinition) => {
    lastEditingKeyRef.current = tpl.code;
    setCreatingNew(false);
    setDraft(toDraftFromTemplate(tpl));
    onStartEdit(tpl.code);
  };

  const openDuplicateEditor = (tpl: MailTemplateDefinition) => {
    lastEditingKeyRef.current = '__new__';
    setCreatingNew(true);
    onStartEdit(null);
    const copied = toDraftFromTemplate(tpl);
    setDraft({
      ...copied,
      code: `${tpl.code.slice(0, 59)}-copy`,
      name: `${tpl.name}（副本）`,
    });
  };

  const closeEditor = () => {
    lastEditingKeyRef.current = null;
    setCreatingNew(false);
    onStartEdit(null);
  };

  const handleSave = async () => {
    if (readOnly || saveInProgress.current) return;
    const trimmedName = draft.name.trim();
    const trimmedSubject = draft.subjectTemplate.trim();
    const trimmedBody = draft.bodyTemplate.trim();
    const trimmedSubtitle = (draft.bannerSubtitle || '').trim() || 'LEC STUDIO';
    const trimmedSlogan = (draft.bannerSlogan || '').trim() || trimmedName;
    const trimmedSignature = (draft.signature || '').trim() || '乐程软件工作室';
    const targetCode = creatingNew
      ? (draft.code?.trim().toLowerCase() ?? '')
      : (activeEditingTemplate?.code ?? '');
    if (!creatingNew && !targetCode) {
      return;
    }

    if (!trimmedName || trimmedName.length > 80) {
      notifyToast({ tone: 'error', title: '模板名称须为 1 至 80 个字符' });
      return;
    }
    if (creatingNew && targetCode && !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(targetCode)) {
      notifyToast({
        tone: 'error',
        title: '模板编码格式无效',
        description: '请输入 2 至 64 个字符，只能使用小写英文字母、数字、短横线或下划线，首位须为字母或数字。',
      });
      return;
    }
    if (!trimmedSubject || trimmedSubject.length > 200) {
      notifyToast({ tone: 'error', title: '邮件主题须为 1 至 200 个字符' });
      return;
    }
    if (!trimmedBody || trimmedBody.length > 10000) {
      notifyToast({ tone: 'error', title: '邮件正文须为 1 至 10000 个字符' });
      return;
    }
    if (trimmedSubtitle.length > 80 || trimmedSlogan.length > 120 || trimmedSignature.length > 80) {
      notifyToast({ tone: 'error', title: '顶部小标和署名各不能超过 80 个字符，横幅标语不能超过 120 个字符' });
      return;
    }

    saveInProgress.current = true;
    setSaving(true);
    try {
      const saved = await onSaveTemplate(creatingNew ? 'create' : 'update', targetCode, {
        ...draft,
        code: targetCode || undefined,
        name: trimmedName,
        description: (draft.description ?? '').trim().slice(0, 240),
        defaultTag: (draft.defaultTag ?? '').trim().slice(0, 64),
        bannerSubtitle: trimmedSubtitle,
        bannerSlogan: trimmedSlogan,
        subjectTemplate: trimmedSubject,
        bodyTemplate: trimmedBody,
        signature: trimmedSignature,
        disclaimer: (draft.disclaimer ?? '').trim().slice(0, 500),
        infoRows: draft.infoRows.filter((r) => r.label.trim() && r.value.trim()).slice(0, 16),
        variables: draft.variables.filter((v) => v.key.trim()).slice(0, 30),
      });
      setSelectedListCode(saved.code);
      notifyToast({
        tone: isLocalFallback ? 'info' : 'success',
        title: isLocalFallback
          ? `模板「${saved.name}」尚未同步到云端`
          : creatingNew ? `已创建模板「${saved.name}」` : `已保存模板「${saved.name}」`,
        description: isLocalFallback ? '连接云端模板库后可同步本地草稿。' : undefined,
      });
      closeEditor();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '保存模板失败',
        description: err instanceof Error ? err.message : '请核对模板编码与字段格式',
      });
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };

  const handleConfirmDeleteOrReset = async () => {
    if (readOnly || !deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await onDeleteOrResetTemplate(deleteTarget.code);
      if (!isLocalFallback) {
        notifyToast({
          tone: 'success',
          title: deleteTarget.isSystem
            ? `已将「${deleteTarget.name}」恢复为官方默认`
            : `已删除模板「${deleteTarget.name}」`,
        });
      }
      setDeleteTarget(null);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: deleteTarget.isSystem ? '恢复默认模板失败' : '删除邮件模板失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setDeleting(false);
    }
  };

  // ── 视图 B：沉浸式所见即所得邮件画板编辑器 ──
  const draftReadyForEditing =
    creatingNew || (Boolean(activeEditingTemplate) && lastEditingKeyRef.current === editingCode);
  if (isEditorOpen && draftReadyForEditing) {
    return (
      <MailCanvasEditor
        key={`${creatingNew ? 'new' : activeEditingTemplate?.code ?? 'empty'}:${draftSyncVersion}`}
        creatingNew={creatingNew}
        editingTemplate={activeEditingTemplate}
        draft={draft}
        saving={saving}
        onChangeDraft={setDraft}
        onClose={closeEditor}
        onSave={() => void handleSave()}
        onUseForCompose={onUseForCompose}
      />
    );
  }

  // ── 视图 A：左侧模板列表与描述 + 右侧一体化实时成稿预览（Master-Detail） ──
  return (
    <div className={styles.formStack}>
      <div className={styles.templateMasterDetail}>
        {/* 左侧：纯列表展示模板名称、场景描述与变量摘要，点击切换右侧预览 */}
        <div className={styles.templateListCol}>
          <div className={styles.templateLibHeader}>
            <div>
              <h2 className={styles.sectionTitle}>邮件模板库</h2>
            </div>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              disabled={readOnly}
              onClick={openCreateEditor}
            >
              新建模板
            </Button>
          </div>

          <div className={styles.templateListStack} role="listbox" aria-label="邮件模板列表">
            {templates.map((tpl) => {
              const paint = resolveMailBannerPaint(tpl.bannerTheme);
              const isSelected = selectedListTemplate?.code === tpl.code;
              const resolveMailTemplatesView = () => {
                if (tpl.isSystem) {
                  return <Tag tone={tpl.isCustomized ? 'warning' : 'brand'}>
                    {tpl.isCustomized ? '已定制' : '官方预设'}
                  </Tag>;
                }
                return <Tag tone="success">自定义</Tag>;
              };
              return (
                <div
                  key={tpl.code}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={0}
                  className={`${styles.templateListItem} ${isSelected ? styles.templateListItemActive : ''}`}
                  onClick={() => setSelectedListCode(tpl.code)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedListCode(tpl.code);
                    }
                  }}
                >
                  <span
                    className={styles.templateListAccent}
                    style={{ background: paint.css }}
                    aria-hidden="true"
                  />
                  <div className={styles.templateListBody}>
                    <div className={styles.templateCardTitleRow}>
                      <h3 className={styles.templateCardTitle}>{tpl.name}</h3>
                      {resolveMailTemplatesView()}
                    </div>
                    <p className={styles.templateCardDesc}>
                      {tpl.description || `模板编码：${tpl.code}`}
                    </p>
                    <div className={styles.templateCardVars}>
                      {tpl.variables.slice(0, 5).map((v) => (
                        <span key={v.key} className={styles.templateVarTag}>
                          {v.label}
                          {v.required ? '*' : ''}
                        </span>
                      ))}
                      {tpl.variables.length > 5 && (
                        <span className={styles.templateVarTag}>+{tpl.variables.length - 5}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 右侧：一体化操作与成稿预览窗 */}
        {selectedListTemplate && selectedListPreview && (
          <div className={styles.templateDetailCol}>
            <div className={styles.templatePreviewActionBar}>
              <div className={styles.templatePreviewTitleGroup}>
                <strong className={styles.editorHeading}>{selectedListTemplate.name}</strong>
                <span className={styles.fieldHint}>{selectedListTemplate.code}</span>
              </div>
              <div className={styles.actionRow}>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Send size={13} />}
                  disabled={readOnly}
                  onClick={() => onUseForCompose(selectedListTemplate.code)}
                >
                  用它发信
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<PencilLine size={13} />}
                  disabled={readOnly}
                  onClick={() => openEditEditor(selectedListTemplate)}
                >
                  画板编辑
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<Copy size={13} />}
                  disabled={readOnly}
                  onClick={() => openDuplicateEditor(selectedListTemplate)}
                  title="基于此模板复制一份新模板"
                >
                  复制
                </Button>
                {(!selectedListTemplate.isSystem || selectedListTemplate.isCustomized) && (
                  <Button
                    variant="default"
                    size="sm"
                    icon={
                      selectedListTemplate.isSystem ? (
                        <RotateCcw size={13} />
                      ) : (
                        <Trash2 size={13} />
                      )
                    }
                    disabled={readOnly}
                    onClick={() => setDeleteTarget(selectedListTemplate)}
                  >
                    {selectedListTemplate.isSystem ? '恢复默认' : '删除'}
                  </Button>
                )}
              </div>
            </div>

            <MailPreviewPane
              title="示例预览"
              preview={selectedListPreview}
              recipientLabel="陈同学 <student@qq.com>"
            />
          </div>
        )}
      </div>

      <OrbitAlertDialog open={!readOnly && Boolean(deleteTarget)} busy={deleting}
        title={deleteTarget?.isSystem ? '恢复系统默认模板' : '删除自定义模板'}
        description={deleteTarget?.isSystem
          ? '确定将「' + deleteTarget.name + '」恢复为官方默认版本吗？你之前的自定义修改将被清除。'
          : '确定删除自定义模板「' + (deleteTarget?.name ?? '') + '」吗？历史已发邮件记录不受影响。'}
        confirmLabel={deleteTarget?.isSystem ? '确认恢复默认' : '确认删除'}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
        onConfirm={handleConfirmDeleteOrReset} />
    </div>
  );
}
