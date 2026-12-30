/** legacy 兼容层：仅为历史导入路径保留旧命名，不代表官方扩展或官方身份；新代码请使用 src/services/overlayExtension。 */
export type { OverlayExtensionId } from './overlayExtension';
export {
  overlayRelease as officialRelease,
  getOverlayRelease as getOfficialRelease,
  getOverlayExtensionStatus as getOfficialStatus,
  startOverlayExtension as startOfficial,
  stopOverlayExtension as stopOfficial,
  reloadOverlayExtension as reloadOfficial,
  uninstallOverlayExtension as uninstallOfficial,
} from './overlayExtension';
