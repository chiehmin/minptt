// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary } from '../../shared/types';
import { useGlobalKeyboardShortcuts, type UseGlobalKeyboardShortcutsOptions } from './useGlobalKeyboardShortcuts';

function makeArticle(id: string, isDeleted = false): ArticleSummary {
  return {
    id,
    board: 'NBA',
    title: `Title ${id}`,
    category: null,
    cleanTitle: `Title ${id}`,
    isReply: false,
    author: 'op',
    date: '1/01',
    pushRaw: '',
    pushScore: 0,
    url: `https://www.ptt.cc/bbs/NBA/${id}.html`,
    aid: null,
    isPinned: false,
    isDeleted,
  };
}

function Harness({ opts }: { opts: UseGlobalKeyboardShortcutsOptions }) {
  useGlobalKeyboardShortcuts(opts);
  return null;
}

describe('useGlobalKeyboardShortcuts', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
  });

  function makeOpts(overrides: Partial<UseGlobalKeyboardShortcutsOptions> = {}): UseGlobalKeyboardShortcutsOptions {
    return {
      articles: [makeArticle('M.1.A.001'), makeArticle('M.2.A.002', true), makeArticle('M.3.A.003')],
      selectedArticle: null,
      selectedArticleKey: null,
      selectedBoard: 'NBA',
      activeQuery: 'lakers',
      activeSection: 'boards',
      boardDrillOpen: true,
      isMasterPaneCollapsed: false,
      showArticleList: true,
      showArticleReader: false,
      loginOpen: false,
      composerTarget: null,
      articleListPaneRef: createRef<HTMLElement | null>(),
      handleSelectArticle: vi.fn(),
      loadArticle: vi.fn(async () => true),
      loadBoard: vi.fn(async () => {}),
      ...overrides,
    };
  }

  it('cycles readable articles via j/k skipping deleted items and respecting DOM order & bounds', () => {
    const opts = makeOpts();
    act(() => root.render(<Harness opts={opts} />));

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(opts.handleSelectArticle).toHaveBeenLastCalledWith(opts.articles[0]);

    const opts2 = makeOpts({ selectedArticleKey: 'nba:M.1.A.001', handleSelectArticle: opts.handleSelectArticle });
    act(() => root.render(<Harness opts={opts2} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(opts.handleSelectArticle).toHaveBeenLastCalledWith(opts.articles[2]);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(opts.handleSelectArticle).toHaveBeenLastCalledWith(opts.articles[0]);

    // DOM order override via articleListPaneRef
    const pane = document.createElement('div');
    pane.innerHTML = '<button data-article-key="NBA:M.3.A.003"></button><button data-article-key="NBA:M.1.A.001"></button>';
    document.body.appendChild(pane);
    const paneRef = { current: pane };
    const optsDom = makeOpts({ articleListPaneRef: paneRef, handleSelectArticle: vi.fn() });
    act(() => root.render(<Harness opts={optsDom} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(optsDom.handleSelectArticle).toHaveBeenCalledWith(opts.articles[2]);

    // Empty pane with ref set must not cycle
    pane.innerHTML = '';
    const optsEmpty = makeOpts({ articleListPaneRef: paneRef, handleSelectArticle: vi.fn() });
    act(() => root.render(<Harness opts={optsEmpty} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(optsEmpty.handleSelectArticle).not.toHaveBeenCalled();
  });

  it('refreshes board or reader on r and scrolls to pushes on g', () => {
    const opts = makeOpts();
    act(() => root.render(<Harness opts={opts} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    expect(opts.loadBoard).toHaveBeenCalledWith('NBA', { query: 'lakers', refresh: true });

    const pushes = document.createElement('div');
    pushes.id = 'minptt-pushes';
    pushes.scrollIntoView = vi.fn();
    document.body.appendChild(pushes);

    const readerOpts = makeOpts({
      showArticleReader: true,
      selectedArticle: { board: 'NBA', id: 'M.1.A.001' },
    });
    act(() => root.render(<Harness opts={readerOpts} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    expect(readerOpts.loadArticle).toHaveBeenCalledWith('NBA', 'M.1.A.001', { refresh: true });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    expect(pushes.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth' });
  });

  it('ignores shortcuts inside inputs, dialogs, modifiers, settings/mail tabs, or open modals', () => {
    const opts = makeOpts();
    act(() => root.render(<Harness opts={opts} />));

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true }));

    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    dlg.remove();

    expect(opts.handleSelectArticle).not.toHaveBeenCalled();

    act(() => root.render(<Harness opts={makeOpts({ activeSection: 'settings', handleSelectArticle: opts.handleSelectArticle })} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    act(() => root.render(<Harness opts={makeOpts({ loginOpen: true, handleSelectArticle: opts.handleSelectArticle })} />));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(opts.handleSelectArticle).not.toHaveBeenCalled();
  });
});
