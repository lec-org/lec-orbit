import { ChallengeState } from '../../shared/business-enums';
/** Stage 2 独立全机 LecSSO 授权确认浮窗：核对目标应用名、来源 IP、2 位确认码并在高敏应用叠加生物识别。 */
import { useCallback, useEffect, useState, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Callout } from '@lec-space/ui/callout';
import { Spinner } from '@lec-space/ui/progress';
import { Tag } from '@lec-space/ui/tag';
import { Check, ShieldCheck, X } from '@lec-space/icons';
import type { AuthState, OrbitChallengeDetail } from '@shared/ipc';
import { getOrbitClient } from '@/services/orbitClient';
import styles from './ApprovePage.module.css';

export interface ApprovePageProps {
  /** 由授权窗路由传入的首个 LecSSO 登录请求。 */
  initialChallengeId: string;
}

export function ApprovePage({ initialChallengeId }: ApprovePageProps): JSX.Element {
  const [challengeId, setChallengeId] = useState(initialChallengeId);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [detail, setDetail] = useState<OrbitChallengeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneText, setDoneText] = useState<string | null>(null);

  const loadChallenge = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    setDoneText(null);
    const orbit = getOrbitClient();
    try {
      const [authState, challengeDetail] = await Promise.all([
        orbit.auth.getState(),
        orbit.approve.getChallenge(id),
      ]);
      setAuth(authState);
      setDetail(challengeDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法加载授权请求详情。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChallenge(challengeId);
  }, [challengeId, loadChallenge]);

  useEffect(() => {
    return getOrbitClient().approve.onChallengeReceived((event) => {
      setChallengeId(event.challengeId);
    });
  }, []);

  const handleDecision = async (action: 'approve' | 'deny') => {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    const orbit = getOrbitClient();
    try {
      if (action === 'approve' && detail.riskLevel === 'high') {
        const verified = await orbit.approve.promptBiometric(
          `确认使用 LecSSO 登录「${detail.appName}」`,
        );
        if (!verified) {
          setError('生物识别未通过，已取消本次授权。');
          setSubmitting(false);
          return;
        }
      }
      await orbit.approve.decide(detail.challengeId, action);
      setDoneText(action === 'approve' ? '已允许登录，请返回浏览器。' : '已拒绝本次登录请求。');
      window.setTimeout(() => {
        void orbit.approve.closeWindow();
      }, 1100);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法提交授权结果。');
    } finally {
      setSubmitting(false);
    }
  };

  const accountName = auth?.profile?.name || auth?.profile?.username;
  const resolveApprovePage = () => {
    if (loading) {
      return <div className={styles.center}>
        <Spinner />
        <span>正在向 LecSSO 核验授权请求…</span>
      </div>;
    }
    if (error) {
      return <Card title="无法处理此登录请求">
        <Callout tone="danger">{error}</Callout>
        <Button
          variant="secondary"
          onClick={() => void getOrbitClient().approve.closeWindow()}
          className={styles.fullBtn}
        >
          关闭窗口
        </Button>
      </Card>;
    }
    if (doneText) {
      return <Card>
        <p className={styles.doneText}>{doneText}</p>
      </Card>;
    }
    if (detail) {
      return <Card
        title={detail.appName}
        description={detail.clientHost ? `来源站点：${detail.clientHost}` : '正在请求使用你的 LecSSO 身份登录'}
        action={
          <Tag tone={detail.riskLevel === 'high' ? 'warning' : 'brand'}>
            {detail.riskLevel === 'high' ? '敏感操作' : '常规应用'}
          </Tag>
        }
      >
        <div className={styles.confirmBox}>
          <span className={styles.confirmLabel}>请核对下方确认码是否与浏览器中显示的一致</span>
          <strong className={styles.confirmCode}>{detail.confirmCode}</strong>
        </div>

        <div className={styles.metaList}>
          <div className={styles.metaRow}>
            <span>请求 IP</span>
            <strong>{detail.requesterIp}</strong>
          </div>
          <div className={styles.metaRow}>
            <span>授权账号</span>
            <span className={styles.accountPill}>
              <Avatar
                src={auth?.profile?.avatar}
                alt={accountName || '成员'} fallback={(accountName || '成员').slice(0, 1)}
                size="sm"
              />
              {accountName || '当前 Orbit 账号'}
            </span>
          </div>
        </div>

        {detail.riskLevel === 'high' && (
          <p className={styles.highRiskNote}>
            此应用涉及发布或身份管理。确认登录后，还需通过 Touch ID 等系统生物识别验证。
          </p>
        )}

        <div className={styles.actions}>
          <Button
            variant="destructive"
            disabled={submitting}
            onClick={() => void handleDecision('deny')}
          >
            拒绝
          </Button>
          <Button
            variant="primary"
            icon={<Check size={15} />}
            aria-busy={submitting}
            disabled={detail.status !== ChallengeState.Pending || submitting}
            onClick={() => void handleDecision('approve')}
          >
            确认登录
          </Button>
        </div>
      </Card>;
    }
    return null;
  };
  return (
    <div className={styles.root}>
      <div className={`${styles.dragBar} orbit-drag`}>
        <span className={styles.title}>
          <ShieldCheck size={16} /> Orbit · 确认 LecSSO 登录
        </span>
        <button
          type="button"
          className={`${styles.closeBtn} orbit-no-drag`}
          aria-label="关闭窗口"
          onClick={() => void getOrbitClient().approve.closeWindow()}
        >
          <X size={15} />
        </button>
      </div>

      <div className={styles.body}>
        {resolveApprovePage()}
      </div>
    </div>
  );
}
