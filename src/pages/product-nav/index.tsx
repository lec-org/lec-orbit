/** 工作室产品导航页：聚合日常协作、研发部署与管理后台全部入口，支持搜索、分类筛选、内嵌直达与一键复制链接。 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react';
import { Button, IconButton } from '@lec-space/ui/plain-button';
import { Empty } from '@lec-space/ui/empty';
import { OrbitSearchField } from '@/components/ui';
import { Card } from '@lec-space/ui/plain-card';
import { CopyButton } from '@lec-space/ui/copy-button';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import { Tag } from '@lec-space/ui/tag';
import { ExternalLink, GitHubIcon } from '@lec-space/icons';
import { Code2 } from 'lucide-react';
import {
  STUDIO_PRODUCTS,
  STUDIO_PRODUCT_GROUPS,
  type ProductGroupId,
  type ProductIconKey,
  type StudioProductItem,
} from '@shared/products';
import { hasOrbitPermission } from '@shared/permissions';
import { getOrbitClient } from '@/services/orbitClient';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './ProductNav.module.css';

type FilterGroup = 'all' | ProductGroupId;

function renderProductIcon(icon: ProductIconKey): { node: JSX.Element; isBrandImg?: boolean; isBrandLight?: boolean } {
  switch (icon) {
    case 'orbit':
    case 'hub-docs':
      return {
        node: <img src="./icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'line':
      return {
        node: <img src="./line-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'website':
      return {
        node: <img src="./website-icon.png" alt="" className={styles.brandImgContain} />,
        isBrandImg: true,
        isBrandLight: true,
      };
    case 'doc':
      return {
        node: <img src="./doc-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'oj':
      return { node: <Code2 size={20} /> };
    case 'drive':
      return {
        node: <img src="./drive-icon.png" alt="" className={styles.brandImgContain} />,
        isBrandImg: true,
        isBrandLight: true,
      };
    case 'devtron':
      return {
        node: <img src="./devtron-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'github':
      return { node: <GitHubIcon size={20} className={styles.githubIcon} aria-hidden="true" /> };
    case 'liquidglass':
      return {
        node: <img src="./ui-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'icons':
      return {
        node: <img src="./icons-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
    case 'logto':
    case 'logto-admin':
      return {
        node: <img src="./sso-icon.png" alt="" className={styles.brandImg} />,
        isBrandImg: true,
      };
  }
}

export function ProductNavPage(): JSX.Element {
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);
  const auth = useOrbitStore(s => s.auth);
  const products = useMemo(() => STUDIO_PRODUCTS.filter(item =>
    !item.permission || hasOrbitPermission(auth, item.permission)), [auth]);
  const groups = STUDIO_PRODUCT_GROUPS.filter(group => products.some(item => item.group === group.id));
  const [selectedGroup, setGroupFilter] = useState<FilterGroup>('all');
  const groupFilter = groups.some(group => group.id === selectedGroup) ? selectedGroup : 'all';
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // 支持按 / 快速聚焦搜索框，按 Esc 清空搜索
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]') || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const inEditable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (event.key === '/' && !inEditable) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filteredProducts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return products.filter((item) => {
      if (groupFilter !== 'all' && item.group !== groupFilter) return false;
      if (!needle) return true;
      const haystack = [
        item.name,
        item.subtitle,
        item.description,
        item.hostLabel,
        item.url,
        ...item.keywords,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [groupFilter, query, products]);

  const groupedSections = useMemo(() => {
    return STUDIO_PRODUCT_GROUPS.map((group) => ({
      group,
      items: filteredProducts.filter((item) => item.group === group.id),
    })).filter((entry) => entry.items.length > 0);
  }, [filteredProducts]);

  const openExternal = (item: StudioProductItem) => {
    void getOrbitClient().system.openExternal(item.url);
  };

  const handleCardPrimaryAction = (item: StudioProductItem) => {
    if (item.inAppTab) {
      setActiveTab(item.inAppTab);
      return;
    }
    openExternal(item);
  };

  const resolveProductNavPage = () => {
    if (groupedSections.length === 0) {
      return <div className={styles.emptyWrap}>
        <Empty
          title="没有找到匹配的产品入口"
          description={`未找到包含「${query}」的工作室产品，试试搜索 Logto、Line 或 OJ。`}
        >
          <Button
            variant="secondary"
            onClick={() => {
              setQuery('');
              setGroupFilter('all');
            }}
          >
            查看全部入口
          </Button>
        </Empty>
      </div>;
    }
    return <div className={styles.sections}>
      {groupedSections.map(({ group, items }) => (
        <section key={group.id} className={styles.section} aria-label={group.label}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>{group.label}</h2>
            <span className={styles.sectionCaption}>{group.caption}</span>
            <span className={styles.sectionCount}>{items.length}</span>
          </div>

          <div className={styles.grid}>
            {items.map((item) => {
              const rendered = renderProductIcon(item.icon);
              return (
                <Card
                  key={item.id}
                  padding="sm"
                  className={styles.card}
                  style={{ '--card-accent': item.accent } as CSSProperties}
                >
                  <div className={styles.cardTop}>
                    <span
                      className={`${styles.iconTile} ${rendered.isBrandImg ? styles.iconTileBrand : ''} ${rendered.isBrandLight ? styles.iconTileBrandLight : ''}`}
                    >
                      {rendered.node}
                    </span>
                    <div className={styles.titleBlock}>
                      <h3 className={styles.name}>
                        <button className={styles.productLink} onClick={() => handleCardPrimaryAction(item)}>{item.name}</button>
                      </h3>
                      <span className={styles.subtitle}>{item.subtitle}</span>
                    </div>
                    {item.badge && (
                      <Tag className={styles.statusTag} size="sm" tone={item.badge.tone === 'info' ? 'brand' : item.badge.tone}>
                        {item.badge.label}
                      </Tag>
                    )}
                  </div>

                  <p className={styles.description}>{item.description}</p>

                  <div className={styles.cardFooter}>
                    <span className={styles.hostLabel} title={item.url}>
                      {item.hostLabel}
                    </span>
                    <div className={styles.footerActions}>
                      {item.inAppTab && (
                        <Button size="sm" variant="secondary" className="orbit-inline-action" onClick={() => handleCardPrimaryAction(item)}>
                          应用内打开
                        </Button>
                      )}
                      <Tooltip>
                        <TooltipTrigger render={
                          <CopyButton value={item.url} copyText={(url) => getOrbitClient().system.copyText(url)}
                            size="sm" variant="ghost" aria-label={`复制 ${item.name} 链接`} />
                        } />
                        <TooltipContent>复制链接</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger render={
                          <IconButton variant="ghost" size="sm" aria-label={`在浏览器中打开 ${item.name}`} onClick={() => openExternal(item)}>
                            <ExternalLink size={13} aria-hidden="true" />
                          </IconButton>
                        } />
                        <TooltipContent>在浏览器中打开</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ))}
    </div>;
  };
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.heading}>应用导航</h1>
          <p className={styles.subheading}>
            乐程工作室产品与研发设施 · 共 {products.length} 项服务
          </p>
        </div>
      </header>

      <div className={styles.toolbar}>
        <SegmentedControl aria-label="产品分类"
          value={groupFilter}
          onValueChange={(value) => setGroupFilter(value as FilterGroup)}
          options={[
            { value: 'all', label: '全部' },
            ...groups.map(group => ({ value: group.id, label: group.label })),
          ]}
        />

        <div className={styles.searchWrap}>
          <OrbitSearchField inputRef={searchRef} aria-label="搜索工作室产品"
            className={styles.searchInput}
            placeholder="搜索产品名、域名或用途（按 /）"
            value={query}
            onValueChange={setQuery}
          />
        </div>
      </div>

      {resolveProductNavPage()}
    </div>
  );
}
