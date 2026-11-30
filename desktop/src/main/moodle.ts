import { randomUUID } from 'node:crypto';
import { moodleMessages, parseMoodleAnswer, previewQuestion, readQuestions, walk, type MoodleQuestion, type MoodleTree, type MoodleAction } from '../core/moodle';
import type { WindowFacts } from '../core/target';
import type { HelperClient } from '../platform/windows/helperClient';
import type { MoodlePageView, MoodleReply } from '../shared/ipc';
import type { ChatMessage } from '../core/types';
import type { ChatResult } from '../core/chatClient';

export class MoodleService {
  private page: { id: string; window: WindowFacts; data: MoodleTree; questions: MoodleQuestion[] } | null = null;
  private pending: { id: string; actions: MoodleAction[] } | null = null;
  private running = false;
  private abort: AbortController | null = null;
  constructor(private helper: HelperClient, private enterBrowser: (w: WindowFacts) => Promise<void>,
    private ask: (messages: ChatMessage[], signal: AbortSignal) => Promise<ChatResult>) {}

  cancel(): void { this.abort?.abort(); }
  async read(window: WindowFacts): Promise<MoodlePageView> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    this.running = true;
    this.page = null;
    this.pending = null;
    try {
      if (!['chrome', 'msedge'].includes(window.process.toLowerCase()) || window.elevated) throw new Error('Выберите окно Chrome или Edge и нажмите Ctrl+Alt+Q');
      await this.enterBrowser(window);
      const data = await this.helper.request<MoodleTree>('moodleRead', { hwnd: window.hwnd, pid: window.pid }, 30000);
      if ([...walk(data.tree)].some((n) => n.truncated)) throw new Error('Страница слишком большая или доступна не полностью');
      const questions = readQuestions(data.tree);
      if (!questions.length) throw new Error('Вопросы Moodle не найдены');
      this.page = { id: randomUUID(), window, data, questions };
      return { id: this.page.id, questions: questions.map((q) => ({ id: q.id, ...previewQuestion(q), reason: q.reason })) };
    } finally { this.running = false; }
  }

  async solve(pageId: string, questionId: string, context: string): Promise<MoodleReply> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    const page = this.page;
    const q = page?.questions.find((q) => q.id === questionId);
    if (!page || page.id !== pageId || !q) throw new Error('Сначала прочитайте страницу');
    if (q.reason) throw new Error(q.reason);
    this.running = true;
    this.pending = null;
    const ctl = new AbortController();
    this.abort = ctl;
    try {
      const r = await this.ask(moodleMessages(q, context), ctl.signal);
      if (!r.ok) throw new Error(r.error.message);
      if (ctl.signal.aborted || r.refusal || r.truncated) throw new Error('Ответ отменён, отклонён или обрезан');
      const answer = parseMoodleAnswer(r.content, q);
      const id = randomUUID();
      this.pending = { id, actions: answer.actions };
      return { id, summary: answer.summary, reason: answer.reason };
    } finally { this.abort = null; this.running = false; }
  }

  async apply(id: string): Promise<{ complete: boolean; applied: number; error?: string }> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    const page = this.page, pending = this.pending;
    if (!page || !pending || pending.id !== id) throw new Error('Ответ устарел: прочитайте страницу заново');
    this.pending = null; // one-shot, including partial failure
    this.running = true;
    try {
      await this.enterBrowser(page.window);
      return await this.helper.request('moodleApply', { hwnd: page.window.hwnd, pid: page.window.pid, token: page.data.token, actions: pending.actions }, 45000);
    } finally { this.running = false; this.page = null; }
  }
}
