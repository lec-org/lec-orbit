/**
 * Orbit Capsule 桥接协议与云文档 API 契约的当前版本。
 * 独立成零依赖模块，避免 Electron 预加载脚本因引入取值常量而打包 zod 等运行时依赖。
 */
export const CAPSULE_BRIDGE_PROTOCOL_VERSION = 1 as const;
export const CAPSULE_DOC_API_CONTRACT = 1 as const;
