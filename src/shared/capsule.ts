import { z } from 'zod';

/** Orbit Capsule 桥接协议与云文档 API 契约的当前版本；升级时必须同步迁移与策略向量。 */
export const CAPSULE_BRIDGE_PROTOCOL_VERSION = 1 as const;
export const CAPSULE_DOC_API_CONTRACT = 1 as const;

/** 渠道同时用于路由和本地目录，保留管理接口的路径段。 */
export function isCapsuleChannel(value: unknown): value is string {
  return typeof value === 'string' && value !== 'admin' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
}

/** WS 和主进程 IPC 分别校验，只接收触发检查所需的两个字段。 */
export const CapsuleUpdateHintSchema = z.object({
  channel: z.string().refine(isCapsuleChannel),
  policySeq: z.number().int().safe().positive(),
}).strict();

export type CapsuleUpdateHint = z.infer<typeof CapsuleUpdateHintSchema>;

interface CapsuleEditorState {
  dirty: boolean;
  pendingChanges: number;
  pendingUploads: number;
  composing: boolean;
  pendingForm: boolean;
  drawing: boolean;
}

/** 业务视图仅通过尝试标识上报生命周期，挂载身份始终来自宿主。 */
export interface OrbitCapsuleBridgeV1 {
  readonly isOrbit: true;
  readonly protocolVersion: typeof CAPSULE_BRIDGE_PROTOCOL_VERSION;
  /** 应用壳提交后上报。H1/H2 期间视图可能隐藏，禁止仅依赖 requestAnimationFrame。 */
  reportReady(payload: { attemptId: string }): void;
  reportBootFailed(payload: { attemptId: string; reason?: string }): void;
  reportEditorState(state: CapsuleEditorState): void;
  onPrepareForReload(handler: (requestId: string) => void): () => void;
  confirmReload(reply: { requestId: string; safe: boolean; reason?: string }): void;
}
