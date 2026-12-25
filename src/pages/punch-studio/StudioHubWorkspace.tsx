import { GlassTabs } from '@lec-space/ui/tabs';
import { BlogHubPage } from '@/pages/blog-hub';
import { useSessionStore } from '@/stores/useOrbitStore';
import { PunchStudioPage } from './index';
import styles from './PunchStudio.module.css';

type StudioTab = 'punch-studio' | 'blogs';

/** 切换栏目时仅替换正文，保留同一条标签栏和液态滑块。 */
export function StudioHubWorkspace({ activeTab }: { activeTab: StudioTab }) {
  const count = useSessionStore((state) => state.memberBlogs.length);
  const setActiveTab = useSessionStore((state) => state.setActiveTab);
  return (
    <section className={styles.workspace} aria-labelledby="studio-title">
      <header className={styles.workspaceHeader}>
        <h1 id="studio-title" className={styles.heading}>工作室</h1>
        <GlassTabs<StudioTab>
          aria-label="工作室栏目"
          value={activeTab}
          onValueChange={setActiveTab}
          options={[
            { value: 'punch-studio', label: '动态与名录' },
            { value: 'blogs', label: `成员博客 (${count})` },
          ]}
        />
      </header>
      {activeTab === 'blogs' ? <BlogHubPage /> : <PunchStudioPage />}
    </section>
  );
}
