import { useEffect, useState } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { GlassButton } from '@lec-space/ui/button';
import { Input } from '@lec-space/ui/input';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { OrbitAlertDialog, OrbitModalDialog } from '@/components/ui';
import { getOrbitEndpoints } from '@shared/env';
import type { UserBotTokenItemDTO } from '@shared/pet';
import { getOrbitClient } from '@/services/orbitClient';
import { OrbitHttpError } from '@/services/dutySync';
import { notifyToast } from '@/services/orbitToast';
import { isBotApiUnavailable, usePetFeed } from '@/services/petFeed';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useSessionStore } from '@/stores/useOrbitStore';
import { usePersonalAction, usePersonalQuery } from './usePersonalResource';
import styles from './PushBotPetCard.module.css';

function handleMissingBotApi(error: unknown) {
  if (isBotApiUnavailable(error)) return null;
  throw error;
}

const loadTokens = () => orbitServerApi.listBotTokens().catch(handleMissingBotApi);
const loadProfile = () => orbitServerApi.getPetProfile().catch(handleMissingBotApi);

function TokenDialog({ token, close }: { token: string; close: () => void }) {
  const [feedback, setFeedback] = useState('');
  const endpoint = getOrbitEndpoints().orbitApiBase + '/api/v1/bot/push';
  const bash = `export ORBIT_BOT_TOKEN='${token}'
curl -X POST '${endpoint}' -H "Authorization: Bearer $ORBIT_BOT_TOKEN" -H 'Content-Type: application/json' -d '{"title":"Orbit Bot test"}'`;
  const ps = `$env:ORBIT_BOT_TOKEN = '${token}'
'{"title":"Orbit Bot test"}' | curl.exe -X POST '${endpoint}' -H "Authorization: Bearer $env:ORBIT_BOT_TOKEN" -H 'Content-Type: application/json' --data-binary '@-'`;
  async function copy(value: string, successMessage: string) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(successMessage);
    } catch {
      setFeedback('无法写入剪贴板，请手动复制令牌。');
    }
  }
  return <OrbitModalDialog open title="保存你的 Bot 令牌" onOpenChange={open => { if (!open) close(); }}>
    <div className={styles.stack}>
      <Callout tone="warning">令牌仅显示一次。测试命令含完整令牌，请勿分享或提交到代码仓库。</Callout>
      <code className={styles.secret}>{token}</code>
      <div className={styles.row}>
        <Button onClick={() => void copy(token, '令牌已复制')}>复制令牌</Button>
        <Button onClick={() => void copy(ps, 'PowerShell 测试命令已复制')}>复制 PowerShell 测试命令</Button>
        <Button onClick={() => void copy(bash, 'Bash 测试命令已复制')}>复制 Bash 测试命令</Button>
      </div>
      <span className={styles.feedback} role="status">{feedback}</span>
      <p>安装仓库中的 <code>skills/orbit-push-bot</code> Skill，设置环境变量 ORBIT_BOT_TOKEN 后即可让助手推送消息。</p>
    </div>
  </OrbitModalDialog>;
}

export function PushBotPetCard({ active }: { active: boolean }) {
  const { pet } = getOrbitClient();
  const signedIn = useSessionStore(s => s.auth.authenticated);
  const epoch = useSessionStore(s => s.authEpoch);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [revoke, setRevoke] = useState<UserBotTokenItemDTO>();
  const { busy, run } = usePersonalAction();
  const tokens = usePersonalQuery(loadTokens, '无法读取 Bot 令牌', signedIn, true);
  const profile = usePersonalQuery(loadProfile, '无法读取桌宠状态', signedIn, true);
  const count = tokens.data?.items.filter(t => !t.revokedAt).length ?? 0;
  const feedPet = usePetFeed();
  const unavailable = tokens.data === null || profile.data === null;
  const stats = profile.data?.profile;
  const cost = profile.data?.foods?.find(food => food.id === 'snack')?.costCoins;
  const snackPrice = cost !== undefined && Number.isSafeInteger(cost) && cost > 0 ? cost : undefined;
  useEffect(() => {
    const refresh = profile.reload;
    window.addEventListener('orbit:wallet-changed', refresh);
    return () => window.removeEventListener('orbit:wallet-changed', refresh);
  }, [profile.reload]);

  async function snack() {
    if (snackPrice === undefined || epoch !== useSessionStore.getState().authEpoch) return;
    let result;
    try {
      result = await feedPet('snack', snackPrice);
    } catch (error) {
      if (epoch !== useSessionStore.getState().authEpoch) return;
      if (!(error instanceof OrbitHttpError && error.status === 412)) throw error;
      profile.reload();
      notifyToast({ tone: 'error', title: '小饼干价格已变，请确认新价格后再投喂。' });
      return;
    }
    if (epoch !== useSessionStore.getState().authEpoch) return;
    const { reaction } = result;
    notifyToast({ tone: 'success', title: '已投喂小饼干' });
    await pet.notifyWalletChanged();
    if (epoch !== useSessionStore.getState().authEpoch) return;
    await pet.pushMessage({
      title: '桌宠', level: 'success', mood: reaction.mood, bubbleText: reaction.speech,
    });
  }

  async function create() {
    const { rawToken } = await orbitServerApi.createBotToken(name.trim());
    if (epoch !== useSessionStore.getState().authEpoch) return;
    setSecret(rawToken);
    setName('');
    tokens.reload();
  }

  return <Card className={styles.stack}>
    <section className={styles.stack}>
      <div className={styles.sectionHeader}>
        <h2>桌宠成长档案</h2>
        {stats && <Tag tone="brand" size="sm">Lv.{stats.level}</Tag>}
      </div>
      {!signedIn && <p>登录后同步桌宠等级、饱食度，并可使用乐币快捷投喂。</p>}
      {unavailable && <Callout action={<Button size="sm" onClick={() => { profile.reload(); tokens.reload(); }}>重试</Button>}>
        推送 Bot 或乐币投喂暂不可用。
      </Callout>}
      {profile.loading && <span className={styles.muted}>正在读取桌宠状态…</span>}
      {profile.error && <Callout tone="danger" action={<Button size="sm" onClick={profile.reload}>重试</Button>}>{profile.error}</Callout>}
      {stats && profile.data && (
        <div className={styles.profileRow}>
          <div className={styles.metricGrid}>
            <div className={styles.metricTile}>
              <span className={styles.metricLabel}>饱食度</span>
              <strong className={styles.metricValue}>{stats.satiety}%</strong>
            </div>
            <div className={styles.metricTile}>
              <span className={styles.metricLabel}>亲密度</span>
              <strong className={styles.metricValue}>{stats.affection}</strong>
            </div>
            <div className={styles.metricTile}>
              <span className={styles.metricLabel}>乐币余额</span>
              <strong className={styles.metricValue}>{profile.data.coinBalance}</strong>
            </div>
          </div>
          <Button size="sm" disabled={busy || snackPrice === undefined || profile.data.coinBalance < snackPrice}
            onClick={() => void run(snack, '投喂未确认，请检查钱包余额')}>
            {snackPrice === undefined ? '小饼干暂不可用' : `投喂小饼干（${snackPrice} 乐币）`}
          </Button>
        </div>
      )}
    </section>
    <section className={styles.stack}>
      <div className={styles.sectionHeader}>
        <div>
          <h2>推送 Bot</h2>
          <p className={styles.subtitle}>通过个人令牌将脚本、CI 或 AI 助手通知实时送到收件箱与桌宠气泡。</p>
        </div>
        {signedIn && <Tag size="sm" tone="neutral">{tokens.data ? count : '–'} / 5</Tag>}
      </div>
      {!signedIn ? <Callout>登录 LecSSO 后，可用乐币投喂桌宠，也可管理 Bot 令牌。</Callout> : <>
        <div className={styles.createBar}>
          <Input aria-label="Bot 名称" placeholder="小鲸鱼 / AI 助手" maxLength={32} value={name} onValueChange={setName} />
          <GlassButton material="tinted" size="sm" disabled={busy || !name.trim() || !tokens.data || count >= 5}
            onClick={() => void run(create, '无法确认是否已创建 Bot，请刷新令牌列表核对')}>新建 Bot</GlassButton>
        </div>
        {tokens.loading && <span className={styles.muted}>正在读取令牌…</span>}
        {tokens.error && <Callout tone="danger" action={<Button size="sm" onClick={tokens.reload}>重试</Button>}>{tokens.error}</Callout>}
        {tokens.data?.items.length === 0 && (
          <div className={styles.emptyBox}>新建 Bot 后可复制一次性令牌和 PowerShell / Bash 测试命令。</div>
        )}
        {tokens.data && tokens.data.items.length > 0 && (
          <div className={styles.tokenList}>
            {tokens.data.items.map(t => (
              <div className={styles.tokenItem} key={t.id}>
                <div className={styles.identity}>
                  <div className={styles.tokenTitle}>
                    <strong>{t.name}</strong>
                    <code className={styles.prefix}>{t.tokenPrefix}</code>
                  </div>
                  <small>{t.lastUsedAt ? `最近使用 · ${new Date(t.lastUsedAt).toLocaleString('zh-CN')}` : '尚未使用'}</small>
                </div>
                <div className={styles.tokenActions}>
                  {t.revokedAt ? <Tag size="sm" tone="neutral">已吊销</Tag> : <>
                    <Button size="sm" disabled={busy} onClick={() => void run(async () => {
                      await orbitServerApi.sendBotTestPush(t.id);
                      tokens.reload();
                    }, '测试推送失败', '测试推送已发送，请查看通知中心')}>发送测试推送</Button>
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => setRevoke(t)}>吊销</Button>
                  </>}
                </div>
              </div>
            ))}
          </div>
        )}
      </>}
    </section>
    {/* 令牌弹窗挂在页面外。若创建过程中切到其他分类，回到本组再展示一次性令牌。 */}
    {active && secret && signedIn && <TokenDialog token={secret} close={() => setSecret('')} />}
    <OrbitAlertDialog open={active && !!revoke} onOpenChange={open => { if (!open) setRevoke(undefined); }}
      title={`吊销「${revoke?.name ?? ''}」令牌？`} description="使用此令牌的助手将立即停止推送。此操作无法撤销。"
      confirmLabel="吊销" busy={busy} onConfirm={() => run(async () => {
        if (!revoke) return;
        await orbitServerApi.revokeBotToken(revoke.id);
        setRevoke(undefined);
        tokens.reload();
      }, '吊销失败')} />
  </Card>;
}
