// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Controller, ViewState } from '../../src/content/controller';
import { createStore } from '../../src/content/store';
import { resolveGeometry } from '../../src/shared/geometry';
import type { ClientState, Turn } from '../../src/shared/types';

/** Counts how often the chat parses Markdown. Each call is one parse of one answer. */
const parses = vi.hoisted(() => ({ count: 0 }));
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => {
    parses.count++;
    return <div className="md">{children}</div>;
  },
}));

const TURNS = 60;

function history(): ClientState {
  const turns: Turn[] = Array.from({ length: TURNS }, (_, i) => ({
    turnId: `t${i}`, kind: 'followup', question: `Question ${i}`, status: 'done', startedAt: 1, finishedAt: 2,
    answer: `Answer **${i}** with a [link](https://example.com/${i}) and some text.\n\n- one\n- two`,
  }));
  return {
    api: { ready: true, host: 'api.example.com' },
    dialog: { dialogId: 'd', branches: [{ branchId: 'b', source: 'chat', turns }], busy: false, busyTurnId: null, processed: [], trimmed: false },
    auto: { enabled: false, paused: false, delayMs: 2000 },
    prefs: { template: 'explain', translateLang: 'русский', customInstruction: '', maxSelectionChars: 10000, answerTrigger: 'selection', opacity: 65, geometry: null, diagnostics: false },
    site: { host: 'example.com', excluded: false },
  };
}

function view(server: ClientState): ViewState {
  return {
    visible: true, minimized: false, server, snapshot: null, button: null, auto: { readyAt: null, queued: false, notice: null },
    confirmAuto: false, toast: null, toastInHiddenWindow: false, fieldReply: null, unread: false,
    rect: resolveGeometry(null, 1280, 800), opacity: 65, retryable: [],
  };
}

beforeEach(() => {
  parses.count = 0;
});
afterEach(() => vi.restoreAllMocks());

describe('the chat history and geometry changes', () => {
  it('moving the window and scrolling the page do not render or parse unchanged history again', async () => {
    const { App } = await import('../../src/content/ui/App');
    const store = createStore<ViewState>(view(history()));
    const ctl = { store } as unknown as Controller;
    const { container } = render(<App ctl={ctl} />);
    expect(container.querySelectorAll('.fa-turn')).toHaveLength(TURNS);
    const initial = parses.count;
    expect(initial).toBe(TURNS);

    const started = performance.now();
    for (let i = 1; i <= 30; i++) {
      // A drag step: a new rectangle.
      act(() => store.set({ rect: { ...store.get().rect, left: store.get().rect.left - 1 } }));
      // A scroll or resize that leaves the window where it is: the same values again.
      act(() => store.set({ rect: { ...store.get().rect }, button: null }));
    }
    const movedMs = performance.now() - started;
    console.log(`[history] ${TURNS} turns, 60 geometry updates: ${parses.count - initial} Markdown parses, ${movedMs.toFixed(1)} ms`);
    expect(parses.count - initial).toBe(0);

    // A new answer still renders, and only the new answer is parsed.
    const next = history();
    next.dialog.branches[0]!.turns.push({ turnId: 'new', kind: 'followup', question: 'More?', status: 'done', startedAt: 3, answer: 'New **answer**' });
    act(() => store.set({ server: next }));
    expect(container.querySelectorAll('.fa-turn')).toHaveLength(TURNS + 1);
    expect(parses.count - initial).toBe(1);
  });

  it('a store update with the same values notifies nobody', () => {
    const store = createStore({ a: 1, b: { x: 1 } });
    const fn = vi.fn();
    store.subscribe(fn);
    store.set({ a: 1 });
    store.set({ b: store.get().b });
    expect(fn).not.toHaveBeenCalled();
    store.set({ a: 2 });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
