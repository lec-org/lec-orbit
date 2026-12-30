import { z } from 'zod';
import { getOrbitEndpoints } from '../../src/shared/env';
import { PetFoodIdSchema, type PetFeedResult, type PetFeedResponseDTO, type PetProfileResponseDTO } from '../../src/shared/pet';

export interface PetFeedServiceDeps {
  getUserId: () => string | null;
  getOrbitApiToken: () => Promise<string | null>;
  confirm: (message: string) => Promise<boolean>;
  onWalletChanged: (userId: string) => void;
}

export class PetFeedService {
  private pending = false;

  constructor(private readonly deps: PetFeedServiceDeps) {}

  private requireUser(): string {
    const user = this.deps.getUserId();
    if (!user) throw new Error('请先登录 Orbit');
    return user;
  }

  private async prepareRequest(user: string) {
    const token = await this.deps.getOrbitApiToken();
    if (!token || this.requireUser() !== user) throw new Error('登录状态已变更');
    return {
      base: getOrbitEndpoints().orbitApiBase,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    };
  }

  async getPetProfile(): Promise<PetProfileResponseDTO> {
    const user = this.requireUser();
    const { base, headers } = await this.prepareRequest(user);
    const response = await fetch(base + '/api/v1/bot/pet/profile', {
      headers, signal: AbortSignal.timeout(10_000), redirect: 'error',
    });
    if (!response.ok) throw new Error('桌宠服务请求失败（' + response.status + '）');
    const profile: PetProfileResponseDTO = await response.json();
    if (this.requireUser() !== user) throw new Error('登录状态已变更');
    return profile;
  }

  async feedPet(rawFood: unknown, rawKey: unknown, retry = false): Promise<PetFeedResult> {
    const food = PetFoodIdSchema.safeParse(rawFood);
    const key = z.string().trim().min(1).max(64).safeParse(rawKey);
    if (this.pending || !food.success || !key.success) return { status: 'notSubmitted' };
    this.pending = true;
    let submitted = false;
    let user: string | undefined;
    try {
      user = this.requireUser();
      const profile = await this.getPetProfile();
      const item = profile.foods.find(item => item.id === food.data);
      if (!item || !Number.isSafeInteger(item.costCoins) || item.costCoins <= 0) return { status: 'notSubmitted' };
      if (!retry && profile.coinBalance < item.costCoins) return { status: 'insufficientBalance' };
      const cost = `花费 ${item.costCoins} 乐币投喂「${item.name}」`;
      const message = retry ? `核对上次投喂：已成功则不重复扣款，否则将${cost}。继续吗？` : `确认${cost}？`;
      if (!await this.deps.confirm(message)) return { status: 'cancelled' };

      const { base, headers } = await this.prepareRequest(user);
      // A dedicated route ensures an older server cannot silently ignore the confirmed price.
      const body = JSON.stringify({ foodId: food.data, requestKey: key.data, expectedCostCoins: item.costCoins });
      submitted = true;
      const response = await fetch(base + '/api/v1/bot/pet/feed/confirmed', {
        method: 'POST', headers, body, signal: AbortSignal.timeout(10_000), redirect: 'error',
      });
      // Only successful or indeterminate responses may have changed the wallet.
      const rejectedBeforeCommit = [400, 401, 403, 404, 409, 412].includes(response.status);
      if (rejectedBeforeCommit) submitted = false;
      if (this.deps.getUserId() !== user) return { status: 'unknown' };
      if (response.status === 400) {
        const reason = await response.text();
        return { status: reason.includes('乐币不足') ? 'insufficientBalance' : 'rejected' };
      }
      if (response.status === 409) return { status: 'rejected' };
      if (response.status === 412) return { status: 'priceChanged' };
      if (response.status === 404 || response.status === 401 || response.status === 403) return { status: 'notSubmitted' };
      if (!response.ok) return { status: 'unknown' };
      const receipt: PetFeedResponseDTO = await response.json();
      if (this.deps.getUserId() !== user) return { status: 'unknown' };
      return { status: 'ok', receipt };
    } catch {
      return { status: submitted ? 'unknown' : 'notSubmitted' };
    } finally {
      this.pending = false;
      // The transaction may have settled even if the originating window no longer exists.
      if (submitted && user) this.deps.onWalletChanged(user);
    }
  }
}
