/**
 * Orbit 工坊「托管云函数工作台」弹窗（按作品归属和管理权限展示）：
 * - 源码审查：查看某版本随包提交的 functions/ 源码、路由、超时/流式声明与 .wasm 产物；
 * - 加密 Secrets：作者自助配置 AES-256-GCM 静态加密环境变量，保存后永不回显明文；
 * - 调用日志：实时查看最近 50 次调用状态码、耗时与 console 输出，便于线上排错。
 */
import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import { Empty } from '@lec-space/ui/empty';
import { CopyButton } from '@lec-space/ui/copy-button';
import { Skeleton } from '@lec-space/ui/skeleton';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { Input } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Tag } from '@lec-space/ui/tag';
import {
  Binary,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { formatBytesCompact } from '@shared/miniapp';
import {
  orbitServerApi,
  type MiniAppFnLogEntry,
  type MiniAppSecretSummary,
  type MiniAppVersionFunctionsSource,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';
import styles from './MiniAppFunctionsDialog.module.css';

export type FunctionsDialogTab = 'source' | 'secrets' | 'logs';

export interface MiniAppFunctionsDialogTarget {
  appId: string;
  appName: string;
  /** 仅作者和拥有管理权限的成员可读写密钥、读取日志。 */
  canManage: boolean;
  versionId?: string;
  versionLabel?: string;
  initialTab?: FunctionsDialogTab;
}

interface MiniAppFunctionsDialogProps {
  target: MiniAppFunctionsDialogTarget | null;
  onClose: () => void;
}

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,47}$/;

const SourceHighlight = lazy(() => import('./MiniAppSourceHighlight').catch(() => ({
  default: ({ source }: { source: string }) => source,
})));

function sourceLanguage(path: string) {
  if (/\.ts$/i.test(path)) return 'ts';
  if (/\.m?js$/i.test(path)) return 'js';
  if (/\.json$/i.test(path)) return 'json';
  return null;
}

function sourceLineNumbers(source: string) {
  // 整栏只用一个文本节点；极端密集的空行不再生成比源码大数倍的行号串。
  const breaks = /\r\n?|\n/g;
  let numbers = '1';
  for (let line = 2; breaks.test(source); line++) {
    if (line > 50_000) return null;
    numbers += `\n${line}`;
  }
  return numbers;
}

const SourcePreview = memo(function SourcePreview({ path, source }: { path: string; source: string }) {
  const numbers = sourceLineNumbers(source);
  const language = source.length <= 64 * 1024 ? sourceLanguage(path) : null;
  return (
    <div className={styles.codeScroll} role="region" aria-label={`functions/${path} 源码`} tabIndex={0}>
      {numbers && <span className={styles.lineNumbers} aria-hidden="true">{numbers}</span>}
      <pre className={styles.codePre}><code>{language && source ? (
        <Suspense fallback={source}>
          <SourceHighlight source={source} language={language} />
        </Suspense>
      ) : source}</code></pre>
    </div>
  );
});

function formatTimeCompact(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function MiniAppFunctionsDialog(props: MiniAppFunctionsDialogProps): JSX.Element {
  const { target } = props;
  const scope = useOrbitStore(selectAccountScope);
  // 将当前账号作用域拼入 key，确保切号/登出时强制重挂载弹窗并丢弃上一账号在途请求与状态
  const key = target
    ? JSON.stringify([scope, target.appId, target.versionId, target.canManage])
    : `${scope}:closed`;
  return <FunctionsDialogContent key={key} {...props} />;
}

function FunctionsDialogContent({
  target,
  onClose,
}: MiniAppFunctionsDialogProps): JSX.Element {
  const [activeTab, setActiveTab] = useState<FunctionsDialogTab>('source');

  // 源码审查状态
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceData, setSourceData] = useState<MiniAppVersionFunctionsSource | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');

  // Secrets 状态
  const [secretsLoading, setSecretsLoading] = useState(false);
  const [secretsError, setSecretsError] = useState<string | null>(null);
  const [secrets, setSecrets] = useState<MiniAppSecretSummary[]>([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretSaving, setSecretSaving] = useState(false);
  const [confirmSecret, setConfirmSecret] = useState<string | null>(null);
  const [deletingSecret, setDeletingSecret] = useState<string | null>(null);

  // 调用日志状态
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logs, setLogs] = useState<MiniAppFnLogEntry[]>([]);

  const activeRef = useRef(true);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const requests = useRef({ source: 0, secrets: 0, logs: 0 });
  const loadSource = useCallback(async (appId: string, versionId?: string) => {
    if (!versionId) {
      setSourceData(null);
      setSourceError(null);
      return;
    }
    const request = ++requests.current.source;
    setSourceLoading(true);
    setSourceError(null);
    try {
      const data = await orbitServerApi.getMiniAppFunctionsSource(appId, versionId);
      if (!activeRef.current || request !== requests.current.source) return;
      setSourceData(data);
      setSelectedFilePath((prev) =>
        data.files.some((f) => f.path === prev) ? prev : (data.files[0]?.path ?? ''),
      );
    } catch (err) {
      if (!activeRef.current || request !== requests.current.source) return;
      setSourceError(err instanceof Error ? err.message : '加载云函数源码失败');
    } finally {
      if (activeRef.current && request === requests.current.source) setSourceLoading(false);
    }
  }, []);

  const loadSecrets = useCallback(async (appId: string) => {
    const request = ++requests.current.secrets;
    setSecretsLoading(true);
    setSecretsError(null);
    try {
      const items = await orbitServerApi.listMiniAppSecrets(appId);
      if (!activeRef.current || request !== requests.current.secrets) return;
      setSecrets(items);
    } catch (err) {
      if (!activeRef.current || request !== requests.current.secrets) return;
      setSecretsError(err instanceof Error ? err.message : '加载加密环境变量失败');
    } finally {
      if (activeRef.current && request === requests.current.secrets) setSecretsLoading(false);
    }
  }, []);

  const loadLogs = useCallback(async (appId: string) => {
    const request = ++requests.current.logs;
    setLogsLoading(true);
    setLogsError(null);
    try {
      const items = await orbitServerApi.listMiniAppFnLogs(appId, 50);
      if (!activeRef.current || request !== requests.current.logs) return;
      setLogs(items);
    } catch (err) {
      if (!activeRef.current || request !== requests.current.logs) return;
      setLogsError(err instanceof Error ? err.message : '加载云函数调用日志失败');
    } finally {
      if (activeRef.current && request === requests.current.logs) setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!target) return;
    const nextTab = target.initialTab ?? (target.versionId ? 'source' : 'secrets');
    setActiveTab(nextTab);
    setSecretName('');
    setSecretValue('');
    setConfirmSecret(null);
    setSourceData(null);
    setSelectedFilePath('');
    void loadSource(target.appId, target.versionId);
    if (target.canManage) {
      void loadSecrets(target.appId);
      void loadLogs(target.appId);
    }
    return () => {
      requests.current.source++;
      requests.current.secrets++;
      requests.current.logs++;
    };
  }, [target, loadSource, loadSecrets, loadLogs]);

  const handleSaveSecret = async (e: FormEvent) => {
    e.preventDefault();
    if (!target?.canManage) return;
    const cleanName = secretName.trim().toUpperCase();
    if (!SECRET_NAME_RE.test(cleanName)) {
      notifyToast({
        tone: 'error',
        title: '变量名格式不正确',
        description: '需以大写字母开头，由 2~48 位大写字母、数字或下划线组成（如 DEEPSEEK_API_KEY）',
      });
      return;
    }
    if (!secretValue.trim()) {
      notifyToast({ tone: 'error', title: '请输入密钥值' });
      return;
    }
    setSecretSaving(true);
    try {
      await orbitServerApi.upsertMiniAppSecret(target.appId, cleanName, secretValue.trim());
      if (!activeRef.current) return;
      setSecretName('');
      setSecretValue('');
      await loadSecrets(target.appId);
      if (!activeRef.current) return;
      notifyToast({
        tone: 'success',
        title: `已加密保存 ${cleanName}`,
      });
    } catch (err) {
      if (!activeRef.current) return;
      notifyToast({
        tone: 'error',
        title: '保存密钥失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      if (activeRef.current) setSecretSaving(false);
    }
  };

  const handleDeleteSecret = async (name: string) => {
    if (!target?.canManage) return;
    setDeletingSecret(name);
    try {
      await orbitServerApi.deleteMiniAppSecret(target.appId, name);
      if (!activeRef.current) return;
      await loadSecrets(target.appId);
      if (!activeRef.current) return;
      notifyToast({ tone: 'info', title: `已删除密钥 ${name}` });
    } catch (err) {
      if (!activeRef.current) return;
      notifyToast({
        tone: 'error',
        title: '删除密钥失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
      throw err;
    } finally {
      if (activeRef.current) setDeletingSecret(null);
    }
  };

  const handleRefreshCurrent = () => {
    if (!target) return;
    if (activeTab === 'source') void loadSource(target.appId, target.versionId);
    else if (!target.canManage) return;
    else if (activeTab === 'secrets') void loadSecrets(target.appId);
    else void loadLogs(target.appId);
  };

  const selectedFile = sourceData?.files.find((f) => f.path === selectedFilePath) ?? null;

  const renderFunctionLogs = () => {
    if (logsLoading) {
      return <Skeleton variant="text" lines={3} />;
    }
    if (logs.length === 0) {
      return <Empty
        title="暂无云函数调用记录"
        description="记录最近 200 次通过 window.orbitSDK.cloud.call / stream 发起的调用，包括耗时、状态和 console 输出。"
      />;
    }
    return <div className={styles.logList}>
      {logs.map((entry) => (
        <div key={entry.requestId} className={styles.logItem}>
          <div className={styles.logHead}>
            <div className={styles.logLeft}>
              <Tag tone={entry.status >= 200 && entry.status < 400 ? 'success' : 'warning'}>
                HTTP {entry.status}
              </Tag>
              <span className={styles.logFn}>{entry.fnName}</span>
              <Tag tone="neutral">{entry.durationMs} ms</Tag>
            </div>
            <CopyButton value={() => JSON.stringify(entry, null, 2)} aria-label="复制调用日志" />
            <span className={styles.logMeta}>
              {formatTimeCompact(entry.createdAt)} · 用户 {entry.userId.slice(0, 10)}
            </span>
          </div>

          {entry.error && <p className={styles.logError}>错误：{entry.error}</p>}

          {entry.logs.length > 0 && (
            <div className={styles.consoleBox}>
              {entry.logs.map((line, idx) => (
                <div
                  key={`${entry.requestId}-${idx}`}
                  className={`${styles.consoleLine} ${
                              (function resolveDivClassName() {
                      if (line.level === 'warn') {
                        return styles.consoleWarn;
                      }
                      if (line.level === 'error') {
                        return styles.consoleError;
                      }
                      return '';
                    })()
                    }`}
                >
                  [{line.level}] {line.text}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>;
  };
  const renderFunctionSecrets = () => {
    if (secretsLoading) {
      return <Skeleton variant="text" lines={3} />;
    }
    if (secrets.length === 0) {
      return <Empty
        title="尚未配置加密环境变量"
      />;
    }
    return <div className={styles.secretList}>
      {secrets.map((sec) => (
        <div key={sec.name} className={styles.secretItem}>
          <div className={styles.secretInfo}>
            <span className={styles.secretName}>{sec.name}</span>
            <span className={styles.secretMeta}>
              最近更新：{sec.updatedBy} · {formatTimeCompact(sec.updatedAt)}
            </span>
          </div>
          <CopyButton value={sec.name} aria-label="复制密钥变量名" />
          <Button
            variant="destructive"
            size="sm"
            icon={<Trash2 size={13} />}
            disabled={deletingSecret === sec.name}
            onClick={() => setConfirmSecret(sec.name)}
          >
            删除
          </Button>
        </div>
      ))}
    </div>;
  };
  const resolveMiniAppFunctionsDialog = () => {
    if (sourceLoading) {
      return <Skeleton variant="text" lines={3} />;
    }
    if (!sourceData || !sourceData.hasFunctions) {
      return <Empty
        title="该版本未包含托管云函数"
        description="若需使用 Orbit FaaS，请在构建包根目录新增 functions/ 目录并在 orbit.manifest.json 中声明 cloud.functions 权限与 functions.routes。"
      />;
    }
    const renderSelectedFile = () => {
      if (selectedFile) {
        return <>
          <div className={styles.codeHeader}>
            <span title={`functions/${selectedFile.path}`}>functions/{selectedFile.path}</span>
            <span>{formatBytesCompact(selectedFile.sizeBytes)}</span>
          </div>
          {selectedFile.isBinary ? (
            <div className={styles.binaryNotice}>
              <Binary size={24} />
              <strong>WebAssembly 二进制模块（.wasm）</strong>
              <span>
                模块大小为 {formatBytesCompact(selectedFile.sizeBytes)}。运行环境为 V8 Isolate 沙箱，内存上限为 64 MB，不能访问文件系统或内网。
              </span>
            </div>
          ) : (
            <SourcePreview key={selectedFile.path} path={selectedFile.path} source={selectedFile.source ?? ''} />
          )}
        </>;
      }
      return <div className={styles.loadingText}>请选择左侧文件查看源码</div>;
    };
    return <>
      <div className={styles.metaRow}>
        <span className={styles.metaStrong}>已声明路由：</span>
        {sourceData.routes.map((route) => (
          <Tag key={route} tone="brand">
            {route}
          </Tag>
        ))}
        <span>
          超时：{sourceData.timeoutMs ?? 5000}ms · 流式 SSE：
          {sourceData.allowStreaming ? '已启用' : '关闭'}
        </span>
      </div>

      <div className={styles.sourceSplit}>
        <div className={styles.fileList}>
          {sourceData.files.map((file) => (
            <Button variant="ghost" size="sm"
              key={file.path}
              type="button"
              aria-pressed={selectedFilePath === file.path}
              className={`${styles.fileBtn} ${selectedFilePath === file.path ? styles.fileBtnActive : ''}`}
              onClick={() => setSelectedFilePath(file.path)}
            >
              <span className={styles.filePath}>{file.path}</span>
              <span className={styles.fileSize}>
                {file.isBinary ? 'WASM 二进制 · ' : ''}
                {formatBytesCompact(file.sizeBytes)}
              </span>
            </Button>
          ))}
        </div>

        <div className={styles.codePane}>
          {renderSelectedFile()}
        </div>
      </div>
    </>;
  };
  const resolveOrbitModalDialogTitle = () => {
    if (target) {
      return `托管云函数 · 《${target.appName}》${target.versionLabel ? ` v${target.versionLabel}` : ''}`;
    }
    return '托管云函数';
  };
  return (
    <>
    <OrbitModalDialog
      open={target !== null}
      transitionKey={activeTab}
      className={activeTab === 'source' ? styles.sourceDialog : undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={
        resolveOrbitModalDialogTitle()
      }
      description={target ? `应用 ID：${target.appId} · 基于 supabase/edge-runtime 隔离运行` : undefined}
    >
      <div className={styles.wrap}>
        <div className={styles.topBar}>
          <SegmentedControl
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as FunctionsDialogTab)}
            options={[
              { value: 'source', label: '源码审查' },
              ...(target?.canManage ? [
                { value: 'secrets', label: `加密密钥 (${secrets.length})` },
                { value: 'logs', label: `调用日志 (${logs.length})` },
              ] : []),
            ]}
          />

          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={13} />}
            disabled={
              (activeTab === 'source' && sourceLoading) ||
              (activeTab === 'secrets' && secretsLoading) ||
              (activeTab === 'logs' && logsLoading)
            }
            onClick={handleRefreshCurrent}
          >
            刷新
          </Button>
        </div>

        {/* 1. 源码审查 */}
        {activeTab === 'source' && (
          <>
            {sourceError && <Callout tone="danger">{sourceError}</Callout>}
            {resolveMiniAppFunctionsDialog()}
          </>
        )}

        {/* 2. 加密环境变量 Secrets */}
        {target?.canManage && activeTab === 'secrets' && (
          <>
            <Callout tone="info">
              密钥在服务端以 AES-256-GCM 静态加密保存，写入后永不回显明文（队长也仅可看到变量名）。云函数内通过{' '}
              <code>await ctx.secrets.get(&apos;KEY_NAME&apos;)</code> 按需读取。
            </Callout>

            <form className={styles.secretForm} onSubmit={handleSaveSecret}>
              <Field>
                <FieldLabel>变量名</FieldLabel>
                <Input placeholder="如 DEEPSEEK_API_KEY" value={secretName}
                  onValueChange={(value) => setSecretName(value.toUpperCase())} />
              </Field>
              <Field>
                <FieldLabel>密钥值</FieldLabel>
                <div className={styles.secretValue}>
                  <Input type="password" placeholder="同名变量会被覆盖" value={secretValue} onValueChange={setSecretValue} />
                  <CopyButton value={secretValue} disabled={!secretValue} aria-label="复制待保存的密钥值" />
                </div>
              </Field>
              <Button
                variant="primary"
                size="sm"
                type="submit"
                icon={<Plus size={14} />}
                disabled={secretSaving}
              >
                加密保存
              </Button>
            </form>

            {secretsError && <Callout tone="danger">{secretsError}</Callout>}

            {renderFunctionSecrets()}
          </>
        )}

        {/* 3. 调用日志 */}
        {target?.canManage && activeTab === 'logs' && (
          <>
            {logsError && <Callout tone="danger">{logsError}</Callout>}
            {renderFunctionLogs()}
          </>
        )}
      </div>
    </OrbitModalDialog>
    <OrbitAlertDialog open={Boolean(target && confirmSecret)} onOpenChange={(open) => { if (!open) setConfirmSecret(null); }}
      title="删除密钥" description={'删除 ' + confirmSecret + ' 后无法恢复，依赖它的云函数将无法读取该变量。'}
      confirmLabel="删除密钥" onConfirm={async () => { if (confirmSecret) await handleDeleteSecret(confirmSecret); }} />
    </>
  );
}

export const FunctionsBadgeIcon = ShieldCheck;
export const FunctionsLogsIcon = ScrollText;
