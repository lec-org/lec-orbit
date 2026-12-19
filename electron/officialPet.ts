import { z } from 'zod';
import { getOrbitEndpoints } from '../src/shared/env';
import { PetFoodIdSchema, type PetFeedResponseDTO, type PetProfileResponseDTO } from '../src/shared/pet';

interface OfficialPetDeps {
  getUserId: () => string | null;
  getOrbitApiToken: () => Promise<string | null>;
  confirm: (message: string) => Promise<boolean>;
}

export class OfficialPet {
  private pending = false;

  constructor(private readonly deps: OfficialPetDeps) {}

  private requireUser(): string {
    const user = this.deps.getUserId();
    if (!user) throw new Error('请先登录 Orbit');
    return user;
  }

  private async request<T>(user: string, feed?: { foodId: string; requestKey: string }): Promise<T> {
    const token = await this.deps.getOrbitApiToken();
    if (!token || this.requireUser() !== user) throw new Error('登录状态已变更');
    const base = getOrbitEndpoints().orbitApiBase;
    const response = await fetch(base + '/api/v1/bot/pet/' + (feed ? 'feed' : 'profile'), {
      method: feed ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: feed ? JSON.stringify(feed) : undefined,
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (this.requireUser() !== user) throw new Error('登录状态已变更');
    if (feed && response.status === 400) {
      const reason = await response.text();
      throw new Error(reason.includes('乐币不足') ? '乐币不足' : '投喂请求被拒绝');
    }
    if (feed && response.status === 409) throw new Error('投喂请求冲突');
    if (!response.ok) throw new Error('桌宠服务请求失败（' + response.status + '），请核对余额后重试');
    const result = await response.json();
    if (this.requireUser() !== user) throw new Error('登录状态已变更');
    return result as T;
  }

  getPetProfile(): Promise<PetProfileResponseDTO> {
    return this.request(this.requireUser());
  }

  async feedPet(rawFood: unknown, rawKey: unknown, retry = false): Promise<PetFeedResponseDTO> {
    const foodId = PetFoodIdSchema.parse(rawFood);
    const requestKey = z.string().trim().min(1).max(64).parse(rawKey);
    if (this.pending) throw new Error('投喂正在处理中');
    this.pending = true;
    try {
      const user = this.requireUser();
      const profile = await this.request<PetProfileResponseDTO>(user);
      const food = profile.foods.find(item => item.id === foodId);
      if (!food) throw new Error('食物暂不可用');
      if (!retry && profile.coinBalance < food.costCoins) throw new Error('乐币不足');
      const cost = `花费 ${food.costCoins} 乐币投喂「${food.name}」`;
      const message = retry ? `核对上次投喂：已成功则不重复扣款，否则将${cost}。继续吗？` : `确认${cost}？`;
      if (!await this.deps.confirm(message)) {
        throw new Error('已取消投喂');
      }
      if (this.requireUser() !== user) throw new Error('登录状态已变更');
      return await this.request<PetFeedResponseDTO>(user, { foodId, requestKey });
    } finally {
      this.pending = false;
    }
  }
}
