import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SAFE_SCHEME = /^(https?:|mailto:)/i;

/** Ответ модели — недоверенный Markdown: только http(s) и mailto, остальное становится текстом. */
export function safeUrl(url: string): string | undefined {
  const u = url.trim();
  return SAFE_SCHEME.test(u) ? u : undefined;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" title={href}>
        {children}
      </a>
    ) : (
      <span className="fa-unsafe-link">{children}</span>
    ),
  // Внешние картинки не загружаются: вместо <img> — ссылка.
  img: ({ src, alt }) =>
    src ? (
      <a href={src} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" title={src}>
        [изображение: {alt || 'без подписи'}
        {hostOf(src) ? `, ${hostOf(src)}` : ''}]
      </a>
    ) : (
      <span>[изображение: {alt || 'без подписи'}]</span>
    ),
};

const plugins = [remarkGfm];

/** Parsing is the costly part of the chat. The same text is parsed once, however often its turn renders. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  // Сырой HTML react-markdown без rehype-raw превращает в обычный текст.
  return (
    <ReactMarkdown remarkPlugins={plugins} urlTransform={safeUrl} components={components}>
      {text}
    </ReactMarkdown>
  );
});
