import { lazy, Suspense, useEffect, useState } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { GlassButton } from '@lec-space/ui/button';
import { GlassSlider } from '@lec-space/ui/slider';
import { GlassSwitch } from '@lec-space/ui/switch';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Input } from '@lec-space/ui/input';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { OrbitAlertDialog, OrbitModalDialog } from '@/components/ui';
import { getOrbitEndpoints } from '@shared/env';
import { BUILTIN_DEFAULT_PET_PACK, type DesktopPetWindowState, type InstalledPetPackSummary, type UserBotTokenItemDTO } from '@shared/pet';
import { getOrbitClient } from '@/services/orbitClient';
import { isBotApiUnavailable, usePetFeed } from '@/services/petFeed';
import { orbitServerApi } from '@/services/orbitServerApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { usePersonalAction, usePersonalQuery } from './usePersonalResource';
import { resolveFeedBubbleSpeech } from '../../../official-apps/desktop-pet/petBubbleQueue';
import styles from './PushBotPetCard.module.css';

const OrbitCompanion = lazy(() => import('../floating-ball/companion/OrbitCompanion')
  .then(module => ({ default: module.OrbitCompanion })));

function handleMissingBotApi(error: unknown) {
  if (isBotApiUnavailable(error)) return null;
  throw error;
}

const loadTokens = () => orbitServerApi.listBotTokens().catch(handleMissingBotApi);
const loadProfile = () => orbitServerApi.getPetProfile().catch(handleMissingBotApi);
const loadPacks = () => getOrbitClient().pet.listPacks();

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
      <span role="status">{feedback}</span>
      <p>安装仓库中的 <code>skills/orbit-push-bot</code> Skill，设置环境变量 ORBIT_BOT_TOKEN 后即可让助手推送消息。</p>
    </div>
  </OrbitModalDialog>;
}

export function PushBotPetCard({ active }: { active: boolean }) {
  const { pet } = getOrbitClient();
  const config = useOrbitStore(s => s.config);
  const update = useOrbitStore(s => s.updateConfig);
  const signedIn = useOrbitStore(s => s.auth.authenticated);
  const epoch = useOrbitStore(s => s.authEpoch);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [revoke, setRevoke] = useState<UserBotTokenItemDTO>();
  const [remove, setRemove] = useState<InstalledPetPackSummary>();
  const [selected, setSelected] = useState(config.desktopPetPackId);
  const { busy, run } = usePersonalAction();
  const packs = usePersonalQuery(loadPacks, '无法读取形象包', true, false);
  const tokens = usePersonalQuery(loadTokens, '无法读取 Bot 令牌', signedIn, true);
  const profile = usePersonalQuery(loadProfile, '无法读取桌宠状态', signedIn, true);
  const count = tokens.data?.items.filter(t => !t.revokedAt).length ?? 0;
  const feedPet = usePetFeed();
  const unavailable = tokens.data === null || profile.data === null;
  const stats = profile.data?.profile;
  const pack = packs.data?.find(p => p.id === selected) ?? BUILTIN_DEFAULT_PET_PACK;

  useEffect(() => {
    let current = true;
    function sync(state: DesktopPetWindowState) {
      setSelected(state.pack.id);
      useOrbitStore.setState(({ config }) => ({
        config: { ...config, desktopPetEnabled: state.enabled, desktopPetTheme: state.petTheme, desktopPetScale: state.scale },
      }));
    }
    const off = pet.onStateChanged(state => {
      current = false;
      sync(state);
    });
    void pet.getState().then(state => { if (current) sync(state); });
    return () => { current = false; off(); };
  }, [pet]);
  useEffect(() => {
    const refresh = profile.reload;
    window.addEventListener('orbit:wallet-changed', refresh);
    return () => window.removeEventListener('orbit:wallet-changed', refresh);
  }, [profile.reload]);

  async function snack() {
    const { reaction } = await feedPet('snack');
    if (epoch !== useOrbitStore.getState().authEpoch) return;
    await pet.notifyWalletChanged();
    if (config.desktopPetEnabled) {
      await pet.pushMessage({
        title: pack.name, level: 'success', mood: reaction.mood,
        bubbleText: resolveFeedBubbleSpeech(pack, reaction),
      });
    }
  }

  async function create() {
    const { rawToken } = await orbitServerApi.createBotToken(name.trim());
    if (epoch !== useOrbitStore.getState().authEpoch) return;
    setSecret(rawToken);
    setName('');
    tokens.reload();
  }

  return <Card className={styles.stack}>
    <section className={styles.stack}>
      <h2>桌宠</h2>
      <div className={styles.preferenceGrid}>
        <GlassSwitch label="启用桌宠" labelSide="left" disabled={busy} checked={config.desktopPetEnabled}
          onCheckedChange={checked => void run(() => update({ desktopPetEnabled: checked }), '无法更新桌宠设置')} />
        <GlassSwitch label="沿屏幕底边走动" labelSide="left" disabled={busy} checked={config.desktopPetRoamEnabled}
          onCheckedChange={checked => void run(() => update({ desktopPetRoamEnabled: checked }), '无法更新走动设置')} />
      </div>
      <div className={styles.scale}>
        <GlassSlider size="sm" label="桌宠大小" showValue={false} min={0.7} max={1.5} step={0.05}
          value={config.desktopPetScale}
          onValueChange={value => void update({ desktopPetScale: Number(value.toFixed(2)) })} />
        <output>{Math.round(config.desktopPetScale * 100)}%</output>
        {config.desktopPetScale !== 1 && <Button size="sm" onClick={() => void update({ desktopPetScale: 1 })}>重置</Button>}
      </div>
      <div className={styles.preferenceGrid}>
        <div className={styles.preferences}>
          <span>气泡主题</span>
          <SegmentedControl aria-label="气泡主题" value={config.desktopPetTheme}
            onValueChange={value => void run(() => update({ desktopPetTheme: value }), '无法更新气泡主题')}
            options={[{ value: 'system', label: '跟随系统' }, { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }]} />
        </div>
        <div className={styles.preferences}>
          <span>显示模式</span>
          <SegmentedControl aria-label="桌宠显示模式" value={config.desktopPetDisplayMode}
            onValueChange={value => void run(() => update({ desktopPetDisplayMode: value }), '无法更新显示模式')}
            options={[{ disabled: busy, value: 'always', label: '常驻桌面底边' }, { disabled: busy, value: 'on_push', label: '仅推送时探头' }]} />
        </div>
      </div>
      {unavailable && <Callout action={<Button onClick={() => { profile.reload(); tokens.reload(); }}>重试</Button>}>
        推送 Bot 或乐币投喂暂不可用。仍可使用本地桌宠和形象包。
      </Callout>}
      {profile.loading && <span>正在读取桌宠状态…</span>}
      {profile.error && <Callout tone="danger" action={<Button onClick={profile.reload}>重试</Button>}>{profile.error}</Callout>}
      {stats && profile.data && <div className={styles.strip}>
        <Tag tone="brand">Lv.{stats.level}</Tag>
        <span>饱食度 {stats.satiety}% · 亲密度 {stats.affection} · 乐币余额 {profile.data.coinBalance}</span>
        <Button size="sm" disabled={busy || profile.data.coinBalance < 2}
          onClick={() => void run(snack, '投喂未确认，请检查钱包余额', '已投喂小饼干')}>投喂小饼干（2 乐币）</Button>
      </div>}
      {packs.loading && <span>正在读取形象包…</span>}
      {packs.error && <Callout tone="danger" action={<Button onClick={packs.reload}>重试</Button>}>{packs.error}</Callout>}
      <div className={styles.grid}>
        {packs.data?.map(p => <div key={p.id} className={styles.pack} data-selected={selected === p.id}>
          <button type="button" disabled={busy} aria-pressed={selected === p.id}
            onClick={() => void run(async () => setSelected((await pet.selectPack(p.id)).pack.id), '无法切换形象')}>
            {p.builtin ? <Suspense fallback={<svg aria-hidden="true" />}><OrbitCompanion active={false} /></Suspense> : <img src={p.previewDataUrl ?? p.stateUrls.idle} alt="" />}
            <span>{p.name}<small>{p.author || (p.builtin ? 'Orbit' : '未知作者')}</small></span>
          </button>
          {selected === p.id && <Tag size="sm" tone="brand">使用中</Tag>}
          {p.type === 'sandbox' && <Tag size="sm" title={p.compatibilityNote}>{p.sandboxEntryUrl ? '动态形象' : '静态显示'}</Tag>}
          {!p.builtin && <Button size="sm" disabled={busy} onClick={() => setRemove(p)}>移除</Button>}
        </div>)}
      </div>
      <div className={styles.row}>
        <Button disabled={busy} onClick={() => void run(async () => {
          const result = await pet.importPack();
          if (result.canceled) return;
          if (!result.ok) throw new Error(result.message || '形象包格式不正确');
          packs.reload();
        }, '导入失败')}>导入形象包（ZIP / pet.json）</Button>
      </div>
      <details>
        <summary>如何制作自己的形象包？</summary>
        <p>将 pet.json 与 idle.png 放在同一目录，可直接选择清单或将文件打包到 ZIP 根目录。用唯一的英文小写 ID，按需补充 talking、eating、happy 等状态图片和 dialogues 台词。动态沙箱需指定本地 HTML 入口，保留 idle 图片用于预览。</p>
        <code>{'{"manifestVersion":1,"id":"my-pet","name":"小鲸鱼","type":"sprite","states":{"idle":"idle.png"}}'}</code>
      </details>
    </section>
    <section className={styles.stack}>
      <h2>推送 Bot</h2>
      {!signedIn ? <Callout>登录 LecSSO 后，可用乐币投喂桌宠，也可管理 Bot 令牌。</Callout> : <>
        <div className={styles.row}>
          <Input aria-label="Bot 名称" placeholder="小鲸鱼 / AI 助手" maxLength={32} value={name} onValueChange={setName} />
          <GlassButton material="tinted" disabled={busy || !name.trim() || !tokens.data || count >= 5}
            onClick={() => void run(create, '无法确认是否已创建 Bot，请刷新令牌列表核对')}>新建 Bot</GlassButton>
          <Tag>{tokens.data ? count : '–'} / 5</Tag>
        </div>
        {tokens.loading && <span>正在读取令牌…</span>}
        {tokens.error && <Callout tone="danger" action={<Button onClick={tokens.reload}>重试</Button>}>{tokens.error}</Callout>}
        {tokens.data?.items.length === 0 && <p>新建 Bot 后可复制令牌和测试命令。</p>}
        {tokens.data?.items.map(t => <div className={styles.strip} key={t.id}>
          <div className={styles.identity}>
            <strong>{t.name}</strong> <code>{t.tokenPrefix}</code>
            <small>{t.lastUsedAt ? `最近使用 · ${new Date(t.lastUsedAt).toLocaleString('zh-CN')}` : '尚未使用'}</small>
          </div>
          {t.revokedAt ? <Tag>已吊销</Tag> : <>
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              await orbitServerApi.sendBotTestPush(t.id);
              tokens.reload();
            }, '测试推送失败', '测试推送已发送，请查看通知中心')}>发送测试推送</Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => setRevoke(t)}>吊销</Button>
          </>}
        </div>)}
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
    <OrbitAlertDialog open={active && !!remove} onOpenChange={open => { if (!open) setRemove(undefined); }}
      title={`移除「${remove?.name ?? ''}」？`} description="将删除本地形象包。如果正在使用这个形象，桌宠会恢复为 Orbit 默认精灵。"
      confirmLabel="移除" busy={busy} onConfirm={() => run(async () => {
        if (!remove) return;
        const result = await pet.removePack(remove.id);
        if (!result.ok) throw new Error(result.message);
        setRemove(undefined);
        packs.reload();
      }, '移除失败')} />
  </Card>;
}
