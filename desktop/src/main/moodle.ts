import { createHash, randomUUID } from 'node:crypto';
import { moodleMessages, parseMoodleAnswer, previewQuestion, readQuestions, walk, type MoodleQuestion, type MoodleTree, type MoodleAction } from '../core/moodle';
import type { WindowFacts } from '../core/target';
import { HelperError, type HelperClient } from '../platform/windows/helperClient';
import type { MoodlePageView, MoodleReply } from '../shared/ipc';
import type { ChatMessage } from '../core/types';
import type { ChatResult } from '../core/chatClient';
import type { Attachment } from '../core/types';
import type { Rect } from '../core/geometry';
import { mkdtempSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class MoodleService {
  private page: { id: string; window: WindowFacts; data: MoodleTree; questions: MoodleQuestion[]; session: number; clickSequence?: number } | null = null;
  private prepared: { qid: string; images: Attachment[]; hashes: string[] } | null = null;
  private pending: { id: string; actions: MoodleAction[]; qid: string } | null = null;
  private running = false;
  private abort: AbortController | null = null;
  private cancelFile: string | null = null;
  private generation = 0;
  constructor(private helper: HelperClient, private enterBrowser: (w: WindowFacts) => Promise<void>,
    private ask: (messages: ChatMessage[], signal: AbortSignal) => Promise<ChatResult>,
    private captureImage?: (rect: Rect, source: string) => Promise<Attachment>) {}

  cancel(): void { this.generation++; this.abort?.abort(); this.pending = null; this.prepared = null; if (this.cancelFile) { try { writeFileSync(this.cancelFile, 'cancel', { flag: 'wx' }); } catch { /* already cancelled */ } } }
  private checkSession(): void { if (!this.page || this.page.session !== this.helper.sessionId) throw new Error('Системный помощник перезапущен. Прочитайте страницу заново'); }
  get active(): boolean { return this.running; }
  releaseClick(): void { if (this.page) this.page.clickSequence = undefined; }
  async read(window: WindowFacts, clickSequence?: number): Promise<MoodlePageView> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    this.running = true;
    const generation = this.generation;
    this.page = null;
    this.pending = null;
    this.prepared = null;
    try {
      if (!['chrome', 'msedge'].includes(window.process.toLowerCase()) || window.elevated) throw new Error('Выберите окно Chrome или Edge и нажмите Ctrl+Alt+Q');
      if (clickSequence === undefined) await this.enterBrowser(window);
      const data = await this.helper.request<MoodleTree>('moodleRead', { hwnd: window.hwnd, pid: window.pid, ...(clickSequence === undefined ? {} : { clickSequence, identifyClick: true }) }, 30000);
      if (generation !== this.generation) throw new Error('Чтение отменено');
      if ([...walk(data.tree)].some((n) => n.truncated)) throw new Error('Страница слишком большая или доступна не полностью');
      const questions = readQuestions(data.tree);
      if (!questions.length) throw new Error('Вопросы Moodle не найдены');
      this.page = { id: randomUUID(), window, data, questions, session: this.helper.sessionId, clickSequence };
      const selected = clickSequence === undefined ? undefined : questions.filter((q) => q.clickTargets.some((rid) => data.hits?.includes(rid)));
      if (selected && selected.length !== 1) { this.page = null; throw new Error('Кликните по тексту условия одного вопроса'); }
      return { id: this.page.id, questions: questions.map((q) => ({ id: q.id, ...previewQuestion(q), reason: q.reason })), selected: selected?.[0]?.id };
    } finally { this.running = false; }
  }

  /**
   * Captures every picture, formula and option area of the question. Each capture is an exact physical-pixel crop of
   * the element's current rectangle, so the same unchanged content gives the same bytes after any scrolling.
   */
  private async imageAttachments(q: MoodleQuestion): Promise<Attachment[]> {
    const page = this.page;
    if (!page || page.session !== this.helper.sessionId) throw new Error('Системный помощник перезапущен. Прочитайте страницу заново');
    const images: Attachment[] = [];
    for (const [i, im] of q.images.entries()) {
      const label = q.imageLabels[i] ?? `Image I${i + 1}`;
      const args = { hwnd: page.window.hwnd, pid: page.window.pid, rid: im.rid, token: page.data.token, kind: q.imageKinds[i] ?? 'image', ...(page.clickSequence === undefined ? {} : { clickSequence: page.clickSequence }) };
      try {
        if (!this.captureImage) throw new Error('Снимки вопроса недоступны');
        // The rectangle is read before and after the picture is taken. If the page moved in between (a late layout
        // change), take it once more; a second move is reported. Nothing taken during movement is ever sent.
        for (let attempt = 0; ; attempt++) {
          const before = await this.imageRect(args);
          const attachment = await this.captureImage(before.rect, label);
          const after = await this.imageRect(args);
          this.checkSession();
          if (JSON.stringify(before.rect) === JSON.stringify(after.rect)) { images.push(attachment); break; }
          if (attempt >= 1) throw new Error(`${label.split(' · ')[1] ?? 'Изображение'}: переместилось во время снимка. Дождитесь окончания прокрутки и кликните снова`);
        }
      } catch (error) {
        if (!(error instanceof HelperError)) throw error;
        const what = label.split(' · ')[1] ?? `Image I${i + 1}`;
        throw new Error(`${what}: ${visualError[error.code] ?? error.message} (${error.code}${error.code === 'window_changed' ? `; ${error.message}` : ''})`);
      }
    }
    return images;
  }
  private async imageRect(args: Record<string, unknown>): Promise<{ rect: Rect }> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.helper.request('moodleImage', args, 30000); }
      catch (error) {
        if (!(error instanceof HelperError) || error.code !== 'image_occluded' || attempt >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  async prepare(pageId: string, questionId: string): Promise<import('../core/moodle').MoodlePreview> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    const page = this.page, q = page?.questions.find((q) => q.id === questionId);
    if (!page || page.id !== pageId || !q || q.reason) throw new Error(q?.reason ?? 'Сначала прочитайте страницу');
    this.running = true; this.pending = null; this.prepared = null;
    const generation = this.generation;
    try {
      if (page.clickSequence === undefined) await this.enterBrowser(page.window);
      const images = await this.imageAttachments(q);
      if (generation !== this.generation) throw new Error('Подготовка отменена');
      this.prepared = { qid: q.id, images, hashes: images.map(imageHash) };
      return { ...previewQuestion(q), images };
    } finally { this.running = false; }
  }

  async solve(pageId: string, questionId: string, context: string): Promise<MoodleReply> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    const page = this.page;
    const q = page?.questions.find((q) => q.id === questionId);
    if (!page || page.id !== pageId || !q) throw new Error('Сначала прочитайте страницу');
    if (q.reason) throw new Error(q.reason);
    if (page.session !== this.helper.sessionId) throw new Error('Системный помощник перезапущен. Прочитайте страницу заново');
    if (q.images.length && this.prepared?.qid !== q.id) throw new Error('Сначала подготовьте изображения вопроса');
    this.running = true;
    this.pending = null;
    const ctl = new AbortController();
    const generation = this.generation;
    this.abort = ctl;
    try {
      const r = await this.ask(moodleMessages(q, context, this.prepared?.qid === q.id ? this.prepared.images : []), ctl.signal);
      if (generation !== this.generation || ctl.signal.aborted) throw new Error('Ответ отменён: новый клик, Escape или команда отмены');
      if (!r.ok) throw new Error(r.error.message);
      if (r.refusal || r.truncated) throw new Error('Ответ отклонён моделью или обрезан');
      this.checkSession();
      const answer = parseMoodleAnswer(r.content, q);
      const id = randomUUID();
      this.pending = { id, actions: answer.actions, qid: q.id };
      return { id, summary: answer.summary, reason: answer.reason };
    } finally { this.abort = null; this.running = false; }
  }

  async apply(id: string): Promise<{ complete: boolean; applied: number; error?: string }> {
    if (this.running) throw new Error('Дождитесь текущего действия Moodle');
    const page = this.page, pending = this.pending;
    if (!page || !pending || pending.id !== id) throw new Error('Ответ устарел: прочитайте страницу заново');
    this.pending = null; // one-shot, including partial failure
    this.running = true;
    let cancelDir: string | undefined;
    const generation = this.generation;
    try {
      cancelDir = mkdtempSync(join(tmpdir(), 'floatai-operation-'));
      this.cancelFile = join(cancelDir, 'cancel');
      if (page.session !== this.helper.sessionId) throw new Error('Системный помощник перезапущен. Прочитайте страницу заново');
      if (page.clickSequence === undefined) await this.enterBrowser(page.window);
      const prepared = this.prepared;
      if (prepared?.qid === pending.qid) {
        const q = page.questions.find((q) => q.id === pending.qid)!;
        const hashes = (await this.imageAttachments(q)).map(imageHash);
        if (JSON.stringify(hashes) !== JSON.stringify(prepared.hashes)) throw new Error('Изображение вопроса изменилось. Получите новый ответ');
      }
      if (generation !== this.generation) throw new Error('Применение отменено');
      this.checkSession();
      const result = await this.helper.request<{ complete: boolean; applied: number; error?: string }>('moodleApply', { hwnd: page.window.hwnd, pid: page.window.pid, token: page.data.token, actions: pending.actions, cancelFile: this.cancelFile, ...(page.clickSequence === undefined ? {} : { clickSequence: page.clickSequence }) }, 45000);
      this.checkSession();
      return result;
    } finally { const file = this.cancelFile; this.cancelFile = null; try { if (file) rmSync(file, { force: true }); if (cancelDir) rmdirSync(cancelDir); } catch { /* temp cleanup is best effort */ } this.running = false; this.page = null; }
  }
}

const visualError: Record<string, string> = {
  image_not_visible: 'не помещается в окне браузера целиком. Уменьшите масштаб страницы или используйте снимок области',
  image_occluded: 'перекрыто другим окном или элементом страницы',
  window_changed: 'браузер перестал быть активным окном',
  unsupported: 'элемент не является картинкой или формулой',
  changed: 'вопрос изменился',
  cancelled: 'действие отменено новым кликом',
};
function imageHash(image: Attachment): string { return createHash('sha256').update(image.data).digest('hex'); }
