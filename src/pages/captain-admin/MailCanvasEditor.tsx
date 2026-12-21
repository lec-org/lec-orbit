import { MailVariableKind } from '../../shared/business-enums';
import { Tag } from '@lec-space/ui/tag';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Input, Textarea } from '@lec-space/ui/input';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 沉浸式「所见即所得邮件画板编辑器」（TipTap / ProseMirror 内核，融合 Resend / Maily.to / Loops / lec-doc 体验）：
 * - 主题与正文全程使用真正的原子变量芯片节点（不露 {{key}} 源码），正文连续自然分段并支持左/中/右对齐、加粗/斜体/下划线、列表、分割线与链接；
 * - 敲 `{` 或 `/` 在光标正下方弹出变量搜索菜单，点击正文里任意变量芯片或右侧 ⚙ 均打开清爽轻弹窗配置；
 * - 右侧 272px 极简变量目录永远一眼看全，绝不在窄栏里原地展开一堆工程表单把页面撑爆。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import type { Editor } from '@tiptap/react';

import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Moon,
  Plus,
  Save,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Variable,
} from 'lucide-react';
import {
  buildMailTemplateDefinition,
  DEFAULT_DISCLAIMER,
  extractReferencedVariableKeys,
  renderTemplatePreview,
  resolveMailBannerPaint,
  type MailTemplateDefinition,
  type MailTemplateVariableDef,
  type SaveMailTemplatePayload,
} from '@shared/mailTemplates';
import { notifyToast } from '@/services/orbitToast';
import {
  BannerColorInlinePicker,
  BannerColorPopover,
} from './MailBannerColorPicker';
import {
  MailPreviewPane,
  useOrbitResolvedTheme,
  type OrbitColorScheme,
} from './MailPreviewPane';
import {
  MailBodyRichEditor,
  MailFormattingToolbar,
  MailSubjectChipEditor,
  type MailEditorHandle,
} from './MailRichEditor';
import { MailVariableDialog } from './MailVariableDialog';
import styles from './CaptainAdmin.module.css';

type CanvasTopMode = 'edit' | 'preview';
type InspectorTab = 'variables' | 'settings';

const KIND_BADGE: Record<string, string> = {
  select: '下拉',
  url: '链接',
  textarea: '多行',
  boolean: '开关',
};

interface MailCanvasEditorProps {
  creatingNew: boolean;
  editingTemplate: MailTemplateDefinition | null;
  draft: SaveMailTemplatePayload;
  saving: boolean;
  onChangeDraft: (updater: (prev: SaveMailTemplatePayload) => SaveMailTemplatePayload) => void;
  onClose: () => void;
  onSave: () => void;
  onUseForCompose?: (code: string) => void;
}

export function MailCanvasEditor({
  creatingNew,
  editingTemplate,
  draft,
  saving,
  onChangeDraft,
  onClose,
  onSave,
  onUseForCompose,
}: MailCanvasEditorProps): JSX.Element {
  const orbitTheme = useOrbitResolvedTheme();
  const [mode, setMode] = useState<CanvasTopMode>('edit');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('variables');
  const [manualPaperTheme, setManualPaperTheme] = useState<OrbitColorScheme | null>(null);

  // 默认跟随 Orbit 软件明暗主题，切换软件主题时自动同步
  useEffect(() => {
    setManualPaperTheme(null);
  }, [orbitTheme]);

  const paperTheme = manualPaperTheme ?? orbitTheme;

  const subjectEditorRef = useRef<MailEditorHandle | null>(null);
  const bodyEditorRef = useRef<MailEditorHandle | null>(null);
  const lastFocusedRef = useRef<'subject' | 'body'>('body');
  const [bodyEditor, setBodyEditor] = useState<Editor | null>(null);
  const [, setToolbarTick] = useState(0);
  const handleToolbarTick = useCallback(() => setToolbarTick((n) => n + 1), []);

  // 轻弹窗变量配置状态
  const [varDialog, setVarDialog] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    initial: MailTemplateVariableDef;
    insertAfterCreate?: boolean;
  }>({
    open: false,
    mode: 'create',
    initial: { key: '', label: '', sample: '', required: false, kind: MailVariableKind.Text },
  });

  const templateIdentity = creatingNew ? '__new__' : (editingTemplate?.code ?? '');

  const undeclaredVarKeys = useMemo(() => {
    const referenced = extractReferencedVariableKeys(draft);
    const declared = new Set(draft.variables.map((v) => v.key));
    return referenced.filter((k) => !declared.has(k));
  }, [draft]);

  const draftAsTemplate = useMemo<MailTemplateDefinition>(
    () =>
      buildMailTemplateDefinition({
        code: draft.code?.trim() || editingTemplate?.code || 'draft-preview',
        name: draft.name.trim() || '未命名模板',
        description: draft.description ?? '',
        defaultTag: draft.defaultTag?.trim() || 'lec-orbit-recruit',
        bannerTheme: draft.bannerTheme,
        bannerSubtitle: draft.bannerSubtitle || 'LEC STUDIO',
        bannerSlogan: draft.bannerSlogan || draft.name || '乐程软件工作室',
        subjectTemplate: draft.subjectTemplate || '{{candidateName}}，来自乐程软件工作室的通知',
        bodyTemplate: draft.bodyTemplate || '',
        infoRows: draft.infoRows,
        signature: draft.signature || '乐程软件工作室',
        disclaimer: draft.disclaimer || DEFAULT_DISCLAIMER,
        variables: draft.variables,
        isSystem: Boolean(editingTemplate?.isSystem),
        isCustomized: Boolean(editingTemplate?.isSystem),
      }),
    [draft, editingTemplate],
  );

  const renderedPreview = useMemo(
    () => renderTemplatePreview(draftAsTemplate, {}, { useSampleFallback: true }),
    [draftAsTemplate],
  );

  const bannerPaint = resolveMailBannerPaint(draft.bannerTheme);

  const insertVariableAtCurrentFocus = (varKey: string) => {
    if (lastFocusedRef.current === 'subject') {
      subjectEditorRef.current?.insertVariable(varKey);
    } else {
      bodyEditorRef.current?.insertVariable(varKey);
    }
  };

  // ── 变量轻弹窗处理 ──

  const openCreateVariableDialog = (insertAfterCreate = true) => {
    setVarDialog({
      open: true,
      mode: 'create',
      initial: { key: '', label: '', sample: '', required: false, kind: MailVariableKind.Text },
      insertAfterCreate,
    });
  };

  const openEditVariableDialog = (varKey: string) => {
    const found = draft.variables.find((v) => v.key === varKey);
    if (!found) {
      openCreateVariableDialog(false);
      return;
    }
    setVarDialog({
      open: true,
      mode: 'edit',
      initial: { ...found, options: found.options ? [...found.options] : undefined },
      insertAfterCreate: false,
    });
  };

  const handleSaveVariableDialog = (next: MailTemplateVariableDef, previousKey?: string) => {
    if (previousKey) {
      onChangeDraft((prev) => ({
        ...prev,
        variables: prev.variables.map((v) => (v.key === previousKey ? next : v)),
      }));
      notifyToast({ tone: 'success', title: `已更新变量「${next.label}」` });
    } else {
      onChangeDraft((prev) => ({
        ...prev,
        variables: [...prev.variables, next],
      }));
      if (varDialog.insertAfterCreate) {
        requestAnimationFrame(() => insertVariableAtCurrentFocus(next.key));
      }
      notifyToast({ tone: 'success', title: `已新增变量「${next.label}」` });
    }
  };

  const handleDeleteVariable = (key: string) => {
    onChangeDraft((prev) => ({
      ...prev,
      variables: prev.variables.filter((v) => v.key !== key),
    }));
    notifyToast({ tone: 'info', title: '已从变量目录移除' });
  };

  const moveVariable = (idx: number, dir: -1 | 1) => {
    onChangeDraft((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.variables.length) return prev;
      const next = [...prev.variables];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, variables: next };
    });
  };

  const handleSyncUndeclaredVars = () => {
    if (undeclaredVarKeys.length === 0) return;
    onChangeDraft((prev) => ({
      ...prev,
      variables: [
        ...prev.variables,
        ...undeclaredVarKeys.map<MailTemplateVariableDef>((key) => ({
          key,
          label: key,
          placeholder: `填写 ${key}`,
          sample: `示例${key}`,
          required: false,
          kind: key.toLowerCase().includes('url') ? MailVariableKind.Url : MailVariableKind.Text,
        })),
      ],
    }));
    notifyToast({ tone: 'success', title: `已自动补齐 ${undeclaredVarKeys.length} 个变量` });
  };

  const resolveMailCanvasEditor = () => {
    if (editingTemplate?.isSystem) {
      return <Tag tone="brand">系统模板</Tag>;
    }
    return <Tag tone="success">{creatingNew ? '新建草稿' : '自定义'}</Tag>;
  };
  return (
    <div className={styles.canvasStudio}>
      {/* 唯一 52px 沉浸顶栏 */}
      <header className={styles.canvasTopBar}>
        <div className={styles.canvasTopLeft}>
          <Button variant="default" size="sm" icon={<ArrowLeft size={14} />} onClick={onClose}>
            返回
          </Button>
          <Input
            type="text"
            className={styles.canvasTitleInput}
            placeholder="输入模板名称…"
            value={draft.name}
            onChange={(e) => onChangeDraft((p) => ({ ...p, name: e.target.value }))}
          />
          {resolveMailCanvasEditor()}
        </div>

        <SegmentedControl aria-label="邮件画板视图"
          value={mode}
          onValueChange={(v) => setMode(v as CanvasTopMode)}
          options={[
            { value: 'edit', label: '画板编辑' },
            { value: 'preview', label: '成稿预览' },
          ]}
        />

        <div className={styles.canvasTopRight}>
          {mode === 'edit' && (
            <Button
              type="button"
              className={styles.schemeToggleBtn}
              onClick={() => setManualPaperTheme(paperTheme === 'dark' ? 'light' : 'dark')}
              title={paperTheme === 'dark' ? '临时切换浅色信纸' : '临时切换深色信纸'} aria-label={paperTheme === 'dark' ? '临时切换浅色信纸' : '临时切换深色信纸'}
            >
              {paperTheme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </Button>
          )}
          {!creatingNew && editingTemplate && onUseForCompose && (
            <Button
              variant="default"
              size="sm"
              icon={<Send size={13} />}
              onClick={() => onUseForCompose(editingTemplate.code)}
            >
              用它发信
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={<Save size={14} />}
            aria-busy={saving} disabled={saving}
            onClick={onSave}
          >
            保存模板
          </Button>
        </div>
      </header>

      {/* 主体：成稿预览态 OR 「居中 WYSIWYG 信纸画板 + 右侧 272px 极简变量目录」（保持编辑器常驻挂载以保留 Undo/Redo 历史） */}
      {mode === 'preview' && (
        <div className={styles.canvasPreviewStage}>
          <div className={styles.canvasPreviewInner}>
            <MailPreviewPane
              title={draft.name.trim() || '模板成稿预览'}
              preview={renderedPreview}
              recipientLabel="陈同学 <student@qq.com>"
            />
          </div>
        </div>
      )}
      <div
        className={styles.canvasBodyGrid}
        style={mode === 'preview' ? { display: 'none' } : undefined}
      >
          {/* 中央：顶部吸顶排版工具栏（在信纸外）+ 100% 纯净所见即所得邮件信纸画板 */}
          <div className={styles.canvasMainCol}>
            <MailFormattingToolbar
              editor={bodyEditor}
              variables={draft.variables}
              onToggleLinkBar={() => bodyEditorRef.current?.toggleLinkBar()}
              onOpenSlashMenu={() => bodyEditorRef.current?.openSlashMenu()}
            />

            <div className={styles.canvasScrollStage}>
              <article data-theme={paperTheme}
                className={`${styles.canvasPaper} ${
                  paperTheme === 'light' ? styles.canvasPaperLight : styles.canvasPaperDark
                }`}
              >
                {/* 1. 原子芯片邮件主题栏 */}
                <div className={styles.canvasEnvelope}>
                  <div className={styles.canvasSubjectRow}>
                    <span className={styles.canvasSubjectLabel}>主题</span>
                    <MailSubjectChipEditor
                      ref={subjectEditorRef}
                      templateIdentity={templateIdentity}
                      value={draft.subjectTemplate}
                      variables={draft.variables}
                      onChange={(nextSubject) =>
                        onChangeDraft((p) => ({ ...p, subjectTemplate: nextSubject }))
                      }
                      onFocusEditor={() => {
                        lastFocusedRef.current = 'subject';
                      }}
                      onClickVariable={openEditVariableDialog}
                      onRequestCreateVariable={() => openCreateVariableDialog(true)}
                    />
                  </div>
                  <div className={styles.canvasSenderRow}>
                    <span className={styles.senderAvatar}>L</span>
                    <span className={styles.canvasSenderMeta}>
                      LEC 乐程软件工作室 &lt;offer@mail.lecspace.top&gt;
                    </span>
                  </div>
                </div>

                {/* 2. 顶部品牌横幅（原地编辑 + 右上角 5 色预设与自由取色/手写色值气泡） */}
                <div
                  className={styles.canvasBanner}
                  style={{
                    backgroundColor: bannerPaint.fallbackColor,
                    backgroundImage: bannerPaint.gradientCss,
                  }}
                >
                  <BannerColorPopover
                    value={draft.bannerTheme}
                    onChange={(nextTheme) =>
                      onChangeDraft((p) => ({ ...p, bannerTheme: nextTheme }))
                    }
                  />
                  <Input
                    type="text"
                    className={styles.canvasBannerSubInput}
                    placeholder="LEC STUDIO OFFER"
                    value={draft.bannerSubtitle}
                    onChange={(e) =>
                      onChangeDraft((p) => ({ ...p, bannerSubtitle: e.target.value }))
                    }
                  />
                  <Input
                    type="text"
                    className={styles.canvasBannerSloganInput}
                    placeholder="和有趣的人，做有挑战的事"
                    value={draft.bannerSlogan}
                    onChange={(e) =>
                      onChangeDraft((p) => ({ ...p, bannerSlogan: e.target.value }))
                    }
                  />
                </div>

                {/* 3. 连续 TipTap WYSIWYG 邮件正文画板（紧贴头封，无工具条割裂） */}
                <MailBodyRichEditor
                  ref={bodyEditorRef}
                  templateIdentity={templateIdentity}
                  value={draft.bodyTemplate}
                  legacyInfoRows={draft.infoRows}
                  variables={draft.variables}
                  onEditorReady={setBodyEditor}
                  onEditorStateTick={handleToolbarTick}
                  onChange={(nextBodyHtml) =>
                    onChangeDraft((p) => ({
                      ...p,
                      bodyTemplate: nextBodyHtml,
                      infoRows: [],
                    }))
                  }
                  onFocusEditor={() => {
                    lastFocusedRef.current = 'body';
                  }}
                  onClickVariable={openEditVariableDialog}
                  onRequestCreateVariable={() => openCreateVariableDialog(true)}
                />

                {/* 4. 落款署名 & 页脚免责声明 */}
                <div className={styles.canvasFooterSection}>
                  <Input
                    type="text"
                    className={styles.canvasSignatureInput}
                    placeholder="乐程软件工作室招新组"
                    value={draft.signature}
                    onChange={(e) => onChangeDraft((p) => ({ ...p, signature: e.target.value }))}
                  />
                  <div className={styles.canvasDisclaimerBox}>
                    <Textarea
                      className={styles.canvasDisclaimerInput}
                      rows={2}
                      placeholder={DEFAULT_DISCLAIMER}
                      value={draft.disclaimer ?? ''}
                      onChange={(e) =>
                        onChangeDraft((p) => ({ ...p, disclaimer: e.target.value }))
                      }
                    />
                    <div className={styles.canvasBrandFoot}>LEC 乐程软件工作室 · lecspace.top</div>
                  </div>
                </div>
              </article>
            </div>
          </div>

          {/* 右侧：272px 极简变量目录与模板设置（绝不原地展开 8 个大表单） */}
          <aside className={styles.canvasInspector} aria-label="模板变量目录与设置">
            <div className={styles.inspectorTabs}>
              <Button
                type="button"
                className={`${styles.inspectorTabBtn} ${
                  inspectorTab === 'variables' ? styles.inspectorTabBtnActive : ''
                }`}
                onClick={() => setInspectorTab('variables')}
              >
                <Variable size={13} />
                <span>变量 ({draft.variables.length})</span>
              </Button>
              <Button
                type="button"
                className={`${styles.inspectorTabBtn} ${
                  inspectorTab === 'settings' ? styles.inspectorTabBtnActive : ''
                }`}
                onClick={() => setInspectorTab('settings')}
              >
                <Settings2 size={13} />
                <span>模板设置</span>
              </Button>
            </div>

            {inspectorTab === 'variables' ? (
              <div className={styles.inspectorScroll}>
                {undeclaredVarKeys.length > 0 && (
                  <Button
                    type="button"
                    className={styles.syncVarsBanner}
                    onClick={handleSyncUndeclaredVars}
                  >
                    <Sparkles size={13} />
                    <span>同步 {undeclaredVarKeys.length} 个未声明变量</span>
                  </Button>
                )}

                <div className={styles.varCatalogList}>
                  {draft.variables.map((v, idx) => (
                    <div key={`${idx}-${v.key}`} className={styles.varCatalogRow}>
                      <Button
                        type="button"
                        className={styles.varCatalogMain}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertVariableAtCurrentFocus(v.key)}
                        title={`在光标处插入「${v.label}」`} aria-label={`在光标处插入「${v.label}」`}
                      >
                        <div className={styles.varCatalogTop}>
                          <span className={styles.ttVarDot} />
                          <span className={styles.varCatalogLabel}>
                            {v.label || v.key}
                            {v.required && <span className={styles.requiredMark}>*</span>}
                          </span>
                          {v.kind && KIND_BADGE[v.kind] && (
                            <span className={styles.varKindMicro}>{KIND_BADGE[v.kind]}</span>
                          )}
                        </div>
                        <span className={styles.varCatalogSample}>
                          {v.sample || `{{${v.key}}}`}
                        </span>
                      </Button>

                      <div className={styles.varCatalogActions}>
                        <Button
                          type="button"
                          className={styles.varMicroIconBtn}
                          disabled={idx === 0}
                          onClick={() => moveVariable(idx, -1)}
                          title="上移" aria-label={`上移变量「${v.label || v.key}」`}
                        >
                          <ArrowUp size={11} />
                        </Button>
                        <Button
                          type="button"
                          className={styles.varMicroIconBtn}
                          disabled={idx === draft.variables.length - 1}
                          onClick={() => moveVariable(idx, 1)}
                          title="下移" aria-label={`下移变量「${v.label || v.key}」`}
                        >
                          <ArrowDown size={11} />
                        </Button>
                        <Button
                          type="button"
                          className={styles.varMicroIconBtn}
                          onClick={() => openEditVariableDialog(v.key)}
                          title={`编辑变量「${v.label || v.key}」`} aria-label={`编辑变量「${v.label || v.key}」`}
                        >
                          <SlidersHorizontal size={12} />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                <Button
                  variant="default"
                  size="sm"
                  icon={<Plus size={13} />}
                  onClick={() => openCreateVariableDialog(true)}
                >
                  新建变量
                </Button>
              </div>
            ) : (
              <div className={styles.inspectorScroll}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>模板编码（英文 slug）</span>
                  <Input
                    placeholder="留空自动生成"
                    disabled={!creatingNew}
                    value={draft.code ?? ''}
                    onValueChange={(v) => onChangeDraft((p) => ({ ...p, code: v }))}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>场景描述</span>
                  <Textarea
                    rows={3}
                    placeholder="简短说明适用场景，方便其他队长挑选"
                    value={draft.description ?? ''}
                    onValueChange={(v) => onChangeDraft((p) => ({ ...p, description: v }))}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>阿里云统计标签</span>
                  <Input
                    placeholder="lec-orbit-recruit"
                    value={draft.defaultTag ?? ''}
                    onValueChange={(v) => onChangeDraft((p) => ({ ...p, defaultTag: v }))}
                  />
                </label>
                <div className={styles.field}>
                  <span className={styles.fieldLabel}>横幅配色与自定义取色</span>
                  <BannerColorInlinePicker
                    value={draft.bannerTheme}
                    onChange={(nextTheme) =>
                      onChangeDraft((p) => ({ ...p, bannerTheme: nextTheme }))
                    }
                  />
                </div>
              </div>
            )}
          </aside>
        </div>

      {/* 居中轻量变量配置弹窗 */}
      <MailVariableDialog
        open={varDialog.open}
        mode={varDialog.mode}
        initial={varDialog.initial}
        existingKeys={draft.variables.map((v) => v.key)}
        onClose={() => setVarDialog((p) => ({ ...p, open: false }))}
        onSave={handleSaveVariableDialog}
        onDelete={varDialog.mode === 'edit' ? handleDeleteVariable : undefined}
      />
    </div>
  );
}
