import { MailVariableKind } from '../../shared/business-enums';
/**
 * TipTap 通用邮件块级组件（类似 lec-doc / Resend 自由块组件）：
 * 1. `mailInfoRow`（「关键信息行」组件）：【标签】+ 原子变量芯片（或固定文案），支持拖拽放到正文任意位置，绑定变量为空时发信自动隐藏；
 * 2. `mailButton`（「行动按钮」组件）：支持左/中/右对齐、绑定链接变量或固定 URL、拖拽排序，无合法链接时发信自动隐藏。
 */
import { mergeAttributes, Node } from '@tiptap/core';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ChevronDown,
  GripVertical,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { MailVariableBridge } from './mailVariableExtension';
import styles from './CaptainAdmin.module.css';

// ── 1. 通用「关键信息行」块级组件（mailInfoRow） ──

const NOOP_SUBSCRIBE = () => () => {};
const NOOP_VERSION = () => 0;

function createInfoRowNodeView(bridge: MailVariableBridge) {
  return function MailInfoRowBlockView({
    node,
    updateAttributes,
    deleteNode,
    selected,
  }: NodeViewProps) {
    useSyncExternalStore(
      bridge.subscribe ?? NOOP_SUBSCRIBE,
      bridge.getVersion ?? NOOP_VERSION,
    );
    const label = String(node.attrs.label ?? '');
    const varKey = String(node.attrs.varKey ?? '');
    const staticText = String(node.attrs.staticText ?? '');
    const [pickerOpen, setPickerOpen] = useState(false);
    const slotRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (!pickerOpen) return;
      const handlePointerDown = (event: PointerEvent) => {
        if (slotRef.current && !slotRef.current.contains(event.target as globalThis.Node)) {
          setPickerOpen(false);
        }
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setPickerOpen(false);
        }
      };
      document.addEventListener('pointerdown', handlePointerDown, true);
      document.addEventListener('keydown', handleKeyDown, true);
      return () => {
        document.removeEventListener('pointerdown', handlePointerDown, true);
        document.removeEventListener('keydown', handleKeyDown, true);
      };
    }, [pickerOpen]);

    const variables = bridge.variablesRef.current;
    const boundVar = varKey ? variables.find((v) => v.key === varKey) : null;

    return (
      <NodeViewWrapper
        as="div"
        className={`${styles.ttBlockCard} ${selected ? styles.ttBlockCardSelected : ''} ${
          pickerOpen ? styles.ttBlockCardPopoverOpen : ''
        }`}
      >
        <span
          className={styles.ttDragHandle}
          data-drag-handle=""
          contentEditable={false}
          title="拖动调整位置"
        >
          <GripVertical size={13} />
        </span>

        <span className={styles.ttInfoBracket} contentEditable={false}>
          【
        </span>
        <input
          type="text"
          className={styles.ttInfoLabelInput}
          placeholder="标签名"
          value={label}
          onChange={(e) => updateAttributes({ label: e.target.value })}
        />
        <span className={styles.ttInfoBracket} contentEditable={false}>
          】
        </span>

        {/* 值区：绑定变量时渲染原子变量芯片，切「固定文字」时可直接输入 */}
        <div ref={slotRef} className={styles.ttInfoValueSlot} contentEditable={false}>
          {varKey ? (
            <div className={styles.ttInfoChipGroup}>
              <button
                type="button"
                className={styles.ttVarChip}
                onClick={() => setPickerOpen((o) => !o)}
                title="更换绑定的变量或改用固定文字。发信时，变量留空会自动隐藏整行。"
              >
                <span className={styles.ttVarDot} />
                <span>{boundVar?.label ?? varKey}</span>
                <ChevronDown size={11} style={{ opacity: 0.7 }} />
              </button>
              {boundVar?.sample && (
                <span className={styles.ttInfoSamplePreview}>{boundVar.sample}</span>
              )}
              <button
                type="button"
                className={styles.ttBlockMicroBtn}
                onClick={() => bridge.onClickVariableRef.current(varKey)}
                title="配置该变量属性"
              >
                <SlidersHorizontal size={11} />
              </button>
            </div>
          ) : (
            <div className={styles.ttInfoStaticGroup}>
              <input
                type="text"
                className={styles.ttInfoStaticInput}
                placeholder="输入固定文字或绑定变量"
                value={staticText}
                onChange={(e) => updateAttributes({ staticText: e.target.value })}
              />
              <button
                type="button"
                className={styles.ttBindVarTrigger}
                onClick={() => setPickerOpen((o) => !o)}
              >
                绑定变量
              </button>
            </div>
          )}

          {pickerOpen && (
            <div className={styles.ttBlockPopover}>
              <div className={styles.ttSlashHeader}>
                <span>选择要绑定的变量</span>
                <span className={styles.ttSlashKbd}>空值自动隐藏</span>
              </div>
              <div className={styles.ttSlashList}>
                {variables.map((v) => (
                  <button
                    key={v.key}
                    type="button"
                    className={`${styles.ttSlashItem} ${
                      v.key === varKey ? styles.ttSlashItemActive : ''
                    }`}
                    onClick={() => {
                      updateAttributes({
                        varKey: v.key,
                        staticText: '',
                        label: label.trim() && label !== '关键项' ? label : v.label,
                      });
                      setPickerOpen(false);
                    }}
                  >
                    <span className={styles.ttSlashItemMain}>
                      <span className={styles.ttVarDot} />
                      <span>{v.label}</span>
                    </span>
                    <span className={styles.ttSlashItemSample}>{v.sample || v.key}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.ttSlashCreateBtn}
                onClick={() => {
                  updateAttributes({ varKey: '', staticText: staticText || '' });
                  setPickerOpen(false);
                }}
              >
                改用固定文字
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className={styles.ttBlockDeleteBtn}
          contentEditable={false}
          onClick={() => deleteNode()}
          title="删除该信息行"
        >
          <Trash2 size={12} />
        </button>
      </NodeViewWrapper>
    );
  };
}

export function createMailInfoRowExtension(bridge: MailVariableBridge) {
  return Node.create({
    name: 'mailInfoRow',
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,

    addAttributes() {
      return {
        label: {
          default: '关键项',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-label') ?? '关键项',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-label': String(attrs.label ?? ''),
          }),
        },
        varKey: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-var') ?? '',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-var': String(attrs.varKey ?? ''),
          }),
        },
        staticText: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-text') ?? '',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-text': String(attrs.staticText ?? ''),
          }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-mail-block="info-row"]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes({ 'data-mail-block': 'info-row' }, HTMLAttributes),
      ];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createInfoRowNodeView(bridge));
    },
  });
}

// ── 2. 通用「行动按钮」块级组件（mailButton） ──

function createButtonNodeView(bridge: MailVariableBridge) {
  return function MailButtonBlockView({
    node,
    updateAttributes,
    deleteNode,
    selected,
  }: NodeViewProps) {
    useSyncExternalStore(
      bridge.subscribe ?? NOOP_SUBSCRIBE,
      bridge.getVersion ?? NOOP_VERSION,
    );
    const label = String(node.attrs.label ?? '点击查看');
    const urlVar = String(node.attrs.urlVar ?? '');
    const href = String(node.attrs.href ?? '');
    const align = (String(node.attrs.align ?? 'left') as 'left' | 'center' | 'right');
    const [editing, setEditing] = useState(false);

    const variables = bridge.variablesRef.current;
    const urlVars = variables.filter((v) => v.kind === MailVariableKind.Url);
    const boundVar = urlVar ? variables.find((v) => v.key === urlVar) : null;

    const resolveCreateButtonNodeView = () => {
      if (boundVar) {
        return `链接：${boundVar.label}`;
      }
      if (href) {
        return href;
      }
      return '未设置链接';
    };
    const resolveJustifyContent = () => {
      if (align === 'center') {
        return 'center';
      }
      if (align === 'right') {
        return 'flex-end';
      }
      return 'flex-start';
    };
    return (
      <NodeViewWrapper
        as="div"
        className={`${styles.ttButtonBlock} ${selected || editing ? styles.ttBlockCardSelected : ''}`}
      >
        <div className={styles.ttButtonBlockMain}>
          <span
            className={styles.ttDragHandle}
            data-drag-handle=""
            contentEditable={false}
            title="拖动调整位置"
          >
            <GripVertical size={13} />
          </span>

          <div
            className={styles.ttButtonPreviewStage}
            style={{
              justifyContent: resolveJustifyContent(),
            }}
          >
            <button
              type="button"
              className={styles.ttCtaButton}
              contentEditable={false}
              onClick={() => setEditing((v) => !v)}
              title="点击编辑按钮文案、链接与对齐方式"
            >
              {label || '点击查看'}
            </button>
          </div>

          <div className={styles.ttButtonBlockMeta} contentEditable={false}>
            <span className={styles.ttInfoSamplePreview}>
              {resolveCreateButtonNodeView()}
            </span>
            <button
              type="button"
              className={styles.ttBlockMicroBtn}
              onClick={() => setEditing((v) => !v)}
              title="配置按钮"
            >
              <SlidersHorizontal size={11} />
            </button>
            <button
              type="button"
              className={styles.ttBlockDeleteBtn}
              onClick={() => deleteNode()}
              title="删除按钮"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>

        {editing && (
          <div className={styles.ttButtonConfigBar} contentEditable={false}>
            <input
              type="text"
              className={styles.ttLinkInput}
              placeholder="按钮文案（如：确认接受录用）"
              value={label}
              onChange={(e) => updateAttributes({ label: e.target.value })}
            />
            <select
              className={styles.miniSelect}
              value={urlVar}
              onChange={(e) => updateAttributes({ urlVar: e.target.value })}
            >
              <option value="">使用固定链接</option>
              {(urlVars.length > 0 ? urlVars : variables).map((v) => (
                <option key={v.key} value={v.key}>
                  绑定变量：{v.label}
                </option>
              ))}
            </select>
            {!urlVar && (
              <input
                type="text"
                className={styles.ttLinkInput}
                placeholder="https://sso.lecspace.top"
                value={href}
                onChange={(e) => updateAttributes({ href: e.target.value })}
              />
            )}
            <div className={styles.ttToolGroup}>
              <button
                type="button"
                className={`${styles.ttToolBtn} ${align === 'left' ? styles.ttToolBtnActive : ''}`}
                onClick={() => updateAttributes({ align: 'left' })}
                title="左对齐"
              >
                <AlignLeft size={12} />
              </button>
              <button
                type="button"
                className={`${styles.ttToolBtn} ${align === 'center' ? styles.ttToolBtnActive : ''}`}
                onClick={() => updateAttributes({ align: 'center' })}
                title="居中对齐"
              >
                <AlignCenter size={12} />
              </button>
              <button
                type="button"
                className={`${styles.ttToolBtn} ${align === 'right' ? styles.ttToolBtnActive : ''}`}
                onClick={() => updateAttributes({ align: 'right' })}
                title="右对齐"
              >
                <AlignRight size={12} />
              </button>
            </div>
          </div>
        )}
      </NodeViewWrapper>
    );
  };
}

export function createMailButtonExtension(bridge: MailVariableBridge) {
  return Node.create({
    name: 'mailButton',
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,

    addAttributes() {
      return {
        label: {
          default: '确认接受录用',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-label') ?? '确认接受录用',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-label': String(attrs.label ?? ''),
          }),
        },
        urlVar: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-url-var') ?? '',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-url-var': String(attrs.urlVar ?? ''),
          }),
        },
        href: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-href') ?? '',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-href': String(attrs.href ?? ''),
          }),
        },
        align: {
          default: 'left',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-align') ?? 'left',
          renderHTML: (attrs: Record<string, unknown>) => ({
            'data-align': String(attrs.align ?? 'left'),
          }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-mail-block="button"]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes({ 'data-mail-block': 'button' }, HTMLAttributes)];
    },

    addNodeView() {
      return ReactNodeViewRenderer(createButtonNodeView(bridge));
    },
  });
}
