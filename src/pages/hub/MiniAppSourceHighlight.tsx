import type { ReactNode } from 'react';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { parser as javascript } from '@lezer/javascript';
import { parser as json } from '@lezer/json';
import styles from './MiniAppFunctionsDialog.module.css';

const parsers = { ts: javascript.configure({ dialect: 'ts' }), js: javascript, json };
const highlighter = tagHighlighter([
  { tag: tags.keyword, class: styles.syntaxKeyword },
  { tag: [tags.string, tags.regexp], class: styles.syntaxString },
  { tag: [tags.number, tags.bool, tags.null], class: styles.syntaxLiteral },
  { tag: [tags.propertyName, tags.definition(tags.variableName)], class: styles.syntaxName },
  { tag: [tags.typeName, tags.className, tags.function(tags.variableName), tags.function(tags.propertyName)], class: styles.syntaxType },
  { tag: tags.comment, class: styles.syntaxComment },
]);

// 压缩代码即使体积不大，也可能产生大量零碎的文本和标签。
const MAX_PARTS = 12_000;

export default function MiniAppSourceHighlight({ source, language }: {
  source: string;
  language: keyof typeof parsers;
}): ReactNode {
  const parts: ReactNode[] = [];
  let offset = 0;
  try {
    // 整篇解析以保留跨行语法；只按位置切分原文，所有内容由 React 作为文本渲染。
    highlightTree(parsers[language].parse(source), highlighter, (from, to, className) => {
      if (parts.length >= MAX_PARTS) return;
      if (offset < from) parts.push(source.slice(offset, from));
      parts.push(<span key={from} className={className}>{source.slice(from, to)}</span>);
      offset = to;
    });
  } catch {
    return source;
  }
  if (parts.length >= MAX_PARTS) return source;
  if (offset < source.length) parts.push(source.slice(offset));
  return parts;
}
