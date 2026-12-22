export const MAX_SESSION_SECONDS = 5 * 3600;

/** 未获取后端按年级下发的周目标时的默认兜底值（28 小时）。 */
export const DEFAULT_WEEK_TARGET_SECONDS = 28 * 3600;

export interface PunchUser {
  lecUserId?: string;
  permissions?: import('../permissions').OrbitPermission[];
  id: string;
  username?: string;
  displayName?: string;
  name?: string;
  avatar?: string;
  role?: string;
  isAdmin?: boolean;
  teamName?: string;
}

export interface AttendanceSnapshot {
  isCheckedIn: boolean;
  checkedInAt?: string | null;
  activeSessionId?: string | null;
  todayDurationSeconds: number;
  currentSessionSeconds?: number;
  /** 服务端会话时长读数对应的本地采样时间。 */
  sessionSampledAt?: number;
  weekDurationSeconds?: number;
  weekTargetSeconds?: number;
}

export interface NetworkPolicyStatus {
  allowed: boolean;
  isAllowlisted?: boolean;
  clientIp?: string;
  reason?: string;
  policyMode?: string;
  ipAllowed?: boolean;
  wifiFingerprintEnabled?: boolean;
  wifiAllowed?: boolean;
  matchedCount?: number;
  requiredMatchCount?: number;
  configuredAnchorCount?: number;
  scanError?: string;
  scanPermissionDenied?: boolean;
}

export interface WifiAnchorItem {
  bssid: string;
  ssid?: string;
  sampleRssi?: number;
}

export interface WifiFingerprintConfig {
  teamId: string;
  enabled: boolean;
  anchors: WifiAnchorItem[];
  minMatchCount: number;
  minRssi: number;
  updatedAt: string | null;
}

export interface UpdateWifiFingerprintInput {
  enabled: boolean;
  anchors: WifiAnchorItem[];
  minMatchCount?: number;
  minRssi?: number;
  merge?: boolean;
}
