// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Markdown, safeUrl } from '../../src/content/ui/Markdown';

afterEach(() => cleanup());

describe('безопасный Markdown ответа', () => {
  it('сырой HTML выводится как текст, без элементов', () => {
    const { container } = render(<Markdown text={'Текст <img src=x onerror="alert(1)"> и <script>alert(2)</script>'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it('javascript:- и data:-ссылки не становятся ссылками', () => {
    const { container } = render(<Markdown text={'[клик](javascript:alert(1)) и [данные](data:text/html,hi)'} />);
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toContain('клик');
  });

  it('https-ссылки открываются в новой вкладке без referrer', () => {
    const { container } = render(<Markdown text={'[док](https://example.com/doc)'} />);
    const a = container.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://example.com/doc');
    expect(a?.getAttribute('target')).toBe('_blank');
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer nofollow');
  });

  it('внешние изображения не загружаются — вместо них ссылка', () => {
    const { container } = render(<Markdown text={'![пиксель](https://tracker.example/p.png)'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('изображение: пиксель, tracker.example');
  });

  it('GFM: таблицы и списки', () => {
    const { container } = render(<Markdown text={'| a | b |\n|---|---|\n| 1 | 2 |\n\n- x\n- y'} />);
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });

  it('safeUrl', () => {
    expect(safeUrl('https://a.b')).toBe('https://a.b');
    expect(safeUrl('mailto:x@y.z')).toBe('mailto:x@y.z');
    expect(safeUrl('/relative')).toBeUndefined();
    expect(safeUrl(' JavaScript:alert(1)')).toBeUndefined();
  });
});
