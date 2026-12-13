import { plugin } from 'bun';

/**
 * Bun 测试运行器默认将 `.module.css` 解析为路径字符串，导致 `styles.search` 等
 * 与 `String.prototype` 同名的类名被解析为原生函数，触发 `@lec-space/ui@0.8.0` 函数式 className 回调报错。
 * 此处为测试环境提供标准 CSS Modules 代理映射，与生产 Vite 行为保持一致。
 */
plugin({
  name: 'orbit-test-css-modules',
  setup(build) {
    build.onLoad({ filter: /\.module\.css$/ }, () => {
      const styles = new Proxy<Record<string, string>>(Object.create(null), {
        get(_target, prop) {
          if (typeof prop === 'symbol') return undefined;
          return prop;
        },
      });
      return {
        exports: { default: styles },
        loader: 'object',
      };
    });
  },
});
