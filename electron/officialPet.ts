/** legacy 兼容层：仅为旧差分快照与历史导入路径保留旧命名，不代表官方扩展或官方身份；新代码请使用 electron/extensions/petFeedService。 */
export { PetFeedService as OfficialPet } from './extensions/petFeedService';
export type { PetFeedServiceDeps as OfficialPetDeps } from './extensions/petFeedService';
