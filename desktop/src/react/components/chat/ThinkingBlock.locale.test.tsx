// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ThinkingBlock } from './ThinkingBlock';
import { useStore } from '../../stores';

it('updates the thinking translation action for an already rendered message', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    const i18n = { locale: 'zh' };
    vi.stubGlobal('i18n', i18n);
    useStore.setState({ locale: 'zh' });
    act(() => root.render(<ThinkingBlock content="分析结果" sealed />));
    expect(host.querySelector('button')).toBeNull();

    act(() => {
      i18n.locale = 'en';
      useStore.setState({ locale: 'en' });
    });
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Translate reasoning');
  } finally {
    act(() => root.unmount());
    useStore.setState({ locale: '' });
    vi.unstubAllGlobals();
  }
});
