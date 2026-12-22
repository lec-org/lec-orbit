import { OrbitNavKey } from '../../shared/business-enums';
import { parseBlogUrl } from '@shared/blogUrl';
import { getOrbitClient } from '@/services/orbitClient';
import { blogApi, BlogApiError, type MemberBlogItem } from '@/services/blogApi';
import { runtime, readStore } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createBlogActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setDocState' | 'setBlogState' | 'setMyBlog' | 'openBlogTarget' | 'consumeBlogUrl' | 'clearBlogTarget' | 'refreshMemberBlogs' | 'refreshBlogPublicConfig'> {
  return {
    setDocState: (docState) => set({ docState }),
    setBlogState: (blogState) => set({ blogState }),
    setMyBlog: (myBlog, expectedEpoch) => {
      if (expectedEpoch === undefined || expectedEpoch === get().authEpoch) set({ myBlog });
    },

    openBlogTarget: (userId, url) => {
      const target = parseBlogUrl(url ?? get().memberBlogs.find((blog) => blog.userId === userId)?.blogUrl);
      if (!userId.trim() || !target) return;
      get().setActiveTab(OrbitNavKey.Blogs);
      set({ selectedBlogUserId: userId, pendingBlogUrl: target.href });
    },

    consumeBlogUrl: () => {
      const pending = get().pendingBlogUrl;
      if (pending) set({ pendingBlogUrl: null });
      return pending;
    },

    clearBlogTarget: (userId) => {
      if (get().selectedBlogUserId !== userId) return;
      void getOrbitClient().blog.deactivate();
      set({ selectedBlogUserId: null, pendingBlogUrl: null });
    },

    refreshMemberBlogs: (options) => readStore(get(), 'blogs/members', async (isCurrent) => {
      clearTimeout(runtime.blogTimer);
      runtime.blogTimer = undefined;
      const id = ++runtime.blogsRequestId;
      const { storage } = getOrbitClient();
      const { auth, memberBlogs } = get();
      const useCache = auth.authenticated && Boolean(auth.profile?.subject);
      set({ blogsLoading: true, blogsError: null });
      if (useCache && memberBlogs.length === 0) {
        const cached = await storage.getCache<MemberBlogItem[]>(runtime.MEMBER_BLOG_CACHE).catch(() => null);
        if (!isCurrent() || id !== runtime.blogsRequestId) return;
        if (cached) set({ memberBlogs: cached.value });
      }
      try {
        const [items, myBlogResult] = await Promise.all([
          blogApi.listBlogs(),
          blogApi.getMyBlog().catch(() => undefined),
        ]);
        if (!isCurrent() || id !== runtime.blogsRequestId) return;
        set({
          memberBlogs: items,
          ...(myBlogResult !== undefined ? { myBlog: myBlogResult } : {}),
          blogsLoading: false,
        });
        if (useCache) void storage.setCache(runtime.MEMBER_BLOG_CACHE, items).catch(() => undefined);
      } catch (error) {
        if (!isCurrent() || id !== runtime.blogsRequestId) return;
        const denied = error instanceof BlogApiError && (error.status === 401 || error.status === 403);
        if (denied) {
          const authorId = get().selectedBlogUserId;
          if (authorId) get().clearBlogTarget(authorId);
          if (useCache) void storage.setCache(runtime.MEMBER_BLOG_CACHE, []).catch(() => undefined);
        }
        set({
          blogsLoading: false,
          blogsError: error instanceof Error ? error.message : '无法读取成员博客',
          ...(denied ? { memberBlogs: [] } : {}),
        });
      }
    }, undefined, options?.afterWrite),

    refreshBlogPublicConfig: async (force = false) => {
      const cached = get().blogPublicConfig;
      if (cached && !force) return cached;
      if (runtime.blogConfigInFlight) return runtime.blogConfigInFlight;
      runtime.blogConfigInFlight = blogApi
        .getPublicConfig()
        .then((config) => {
          set({ blogPublicConfig: config });
          return config;
        })
        .catch(() => null)
        .finally(() => {
          runtime.blogConfigInFlight = null;
        });
      return runtime.blogConfigInFlight;
    },
  };
}
