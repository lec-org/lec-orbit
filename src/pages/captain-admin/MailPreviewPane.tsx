import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 一体化邮件客户端实时预览窗（供「模板管理」「模板编辑器」「发信工作台」共用）：
 * - 顶部单行融合：标题/操作按钮 + 单一三态视图切换（桌面 / 手机 / 纯文本）+ 浅/深色邮箱模拟开关；
 * - 模拟真实邮件客户端信封头（品牌发件头像 + 标题 + 收发件人），下方提供充裕高度的完整成稿画布。
 */
import { useEffect, useMemo, useState, type JSX, type ReactNode } from 'react';
import { Monitor, Moon, Smartphone, Sun, FileText } from 'lucide-react';
import type { LiveRenderedMail } from '@shared/mailTemplates';
import { useSessionStore } from '@/stores/useOrbitStore';
import styles from './CaptainAdmin.module.css';

type PreviewMode = 'desktop' | 'mobile' | 'text';
export type OrbitColorScheme = 'dark' | 'light';

/** 与 App.tsx 同源解析 Orbit 软件当前明暗主题（支持 system 自动跟随系统）。 */
export function useOrbitResolvedTheme(): OrbitColorScheme {
  const themeSetting = useSessionStore((s) => s.config.theme);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined;
    if (!mq) return;
    setSystemDark(mq.matches);
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  if (themeSetting === 'light' || themeSetting === 'dark') {
    return themeSetting;
  }
  return systemDark ? 'dark' : 'light';
}

interface MailPreviewPaneProps {
  title?: string;
  subtitle?: string;
  headerActions?: ReactNode;
  preview: LiveRenderedMail;
  fromName?: string;
  fromAddress?: string;
  recipientLabel: string;
}

/**
 * 在预览 iframe 中注入严格 CSP（阻断脚本与外链跳转），并按需模拟深色模式邮箱客户端，
 * 仅作用于本地预览，不影响实际发出的标准邮件 HTML。
 */
function applyPreviewColorScheme(html: string, scheme: OrbitColorScheme): string {
  const securityHead = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;" />
  <style>a { pointer-events: none; cursor: default; }</style>`;
  const darkOverride =
    scheme === 'dark'
      ? `<style>
    html, body { background: #14171f !important; color: #e5e7eb !important; }
    table[role="presentation"] { background: #14171f !important; }
    td, p, div { color: #d8dee9 !important; }
    strong { color: #f8fafc !important; }
    a { color: #60a5fa !important; }
    a[style*="background:#1677ff"] { color: #ffffff !important; }
    td[style*="border-top"] { border-top-color: rgba(148,163,184,0.22) !important; color: #8b95a5 !important; }
    td[style*="border-top"] div { color: #8b95a5 !important; }
    td[bgcolor] div { color: #ffffff !important; }
  </style>`
      : '';
  const injected = `${securityHead}${darkOverride}`;
  return html.includes('</head>') ? html.replace('</head>', `${injected}</head>`) : `${injected}${html}`;
}

export function MailPreviewPane({
  title = '实时邮件预览',
  subtitle,
  headerActions,
  preview,
  fromName = 'LEC 乐程软件工作室',
  fromAddress = 'offer@mail.lecspace.top',
  recipientLabel,
}: MailPreviewPaneProps): JSX.Element {
  const orbitTheme = useOrbitResolvedTheme();
  const [mode, setMode] = useState<PreviewMode>('desktop');
  const [schemeOverride, setSchemeOverride] = useState<{
    base: OrbitColorScheme;
    value: OrbitColorScheme;
  } | null>(null);

  // 仅当用户手动点击切明暗且软件基色未变时生效，默认永远 100% 跟随 Orbit 主题色
  const colorScheme: OrbitColorScheme =
    schemeOverride && schemeOverride.base === orbitTheme ? schemeOverride.value : orbitTheme;

  const srcDoc = useMemo(
    () => applyPreviewColorScheme(preview.htmlBody, colorScheme),
    [preview.htmlBody, colorScheme],
  );

  const resolveMailPreviewPane = () => {
    if (mode === 'text') {
      return <pre className={styles.previewPlainText}>{preview.textBody}</pre>;
    }
    return <div
      data-theme={colorScheme} className={`${styles.previewCanvasFrame} ${
              mode === 'mobile' ? styles.previewCanvasMobile : ''
        } ${colorScheme === 'light' ? styles.previewCanvasLight : styles.previewCanvasDark}`}
    >
      <iframe
        title="邮件实时渲染预览"
        className={styles.previewCanvasIframe}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
      />
    </div>;
  };
  return (
    <div className={styles.previewShell}>
      {/* 顶栏：左侧标题/操作 + 右侧紧凑单行视图切换 */}
      <div className={styles.previewHeader}>
        <div className={styles.previewHeaderLeft}>
          <div className={styles.previewTitleRow}>
            <span className={styles.previewTitle}>{title}</span>
            {preview.usingPlaceholders && <span className={styles.previewSamplePill}>示例数据</span>}
          </div>
          {subtitle && <span className={styles.previewSubtitle}>{subtitle}</span>}
        </div>

        <div className={styles.previewControls}>
          {headerActions}
          <SegmentedControl aria-label="预览视图模式" size="sm" value={mode} onValueChange={setMode}
            options={[
              { value: 'desktop', label: '桌面', icon: <Monitor size={13} /> },
              { value: 'mobile', label: '手机', icon: <Smartphone size={13} /> },
              { value: 'text', label: '文本', icon: <FileText size={13} /> },
            ]} />

          {mode !== 'text' && (
            <Button
              type="button"
              className={styles.schemeToggleBtn}
              onClick={() =>
                setSchemeOverride({
                  base: orbitTheme,
                  value: colorScheme === 'dark' ? 'light' : 'dark',
                })
              }
              title={colorScheme === 'dark' ? '切换浅色邮箱预览' : '切换深色邮箱预览'} aria-label={colorScheme === 'dark' ? '切换浅色邮箱预览' : '切换深色邮箱预览'}
            >
              {colorScheme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </Button>
          )}
        </div>
      </div>

      {/* 模拟真实邮件客户端信封头 */}
      <div className={styles.previewEnvelope}>
        <div className={styles.previewEnvelopeSubject}>{preview.subject}</div>
        <div className={styles.previewEnvelopeSender}>
          <span className={styles.senderAvatar} aria-hidden="true">
            L
          </span>
          <div className={styles.senderInfo}>
            <div className={styles.senderLine}>
              <strong className={styles.senderName}>{fromName}</strong>
              <span className={styles.senderAddr}>&lt;{fromAddress}&gt;</span>
            </div>
            <div className={styles.recipientLine}>发至 {recipientLabel}</div>
          </div>
        </div>
      </div>

      {/* 邮件正文画布 */}
      <div
        className={`${styles.previewBodyStage} ${
          mode === 'mobile' ? styles.previewBodyStageMobile : ''
        }`}
      >
        {resolveMailPreviewPane()}
      </div>
    </div>
  );
}
