import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SAFE_SCHEME = /^(https?:|mailto:)/i;

/** A model's answer is untrusted Markdown: only http(s) and mailto links; raw HTML stays text. Ported from the extension. */
export function safeUrl(url: string): string | undefined {
  const u = url.trim();
  return SAFE_SCHEME.test(u) ? u : undefined;
}

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" title={href}>
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // External images are never loaded: a link is shown instead.
  img: ({ src, alt }) =>
    src ? (
      <a href={src} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" title={src}>
        [изображение: {alt || 'без подписи'}]
      </a>
    ) : (
      <span>[изображение: {alt || 'без подписи'}]</span>
    ),
};

const plugins = [remarkGfm];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={plugins} urlTransform={safeUrl} components={components}>
      {text}
    </ReactMarkdown>
  );
});
