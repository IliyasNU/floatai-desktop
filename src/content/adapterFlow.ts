import type { QuestionReply } from '../shared/answerReply';
import type { SelectedImage } from './extract';

/**
 * The small contract between the controller's common request lifecycle and one Moodle question adapter:
 *
 *   read the question → check the text budget → encode its images → start edit tracking → send →
 *   (reply) → read and check the reply → check the page → apply → report → clean up.
 *
 * The adapter keeps its own DOM reading and its native write path (see selectMatch.ts, gapSelect.ts, numberUnit.ts …).
 * The controller keeps the lifecycle: request state, retries, focus and navigation checks, status messages.
 */

export type ReadError = { error: string };

export const isReadError = (value: object): value is ReadError => 'error' in value && typeof (value as ReadError).error === 'string';

/** How the controller reads a question before the request. */
export interface ReadSpec<T extends object> {
  read(question: Element, host: HTMLElement): T | ReadError;
  text(read: T): string;
  images(read: T): SelectedImage[];
  hiddenExcluded(read: T): boolean;
  /**
   * Starts edit tracking: abort `changed` when the user changes the answer while the model works, even if the user takes
   * it back. Listeners must use `changed.signal`, so they end with the request.
   */
  watch(read: T, changed: AbortController): void;
}

export type ApplyResult = { ok: true; message?: string } | { ok: false; message: string };

/** The reply of one kind, as readQuestionReply gives it. */
export type ReplyOf<K extends QuestionReply['kind']> = Extract<QuestionReply, { kind: K }>;

/** How the controller applies a checked reply of one kind to the question it read. */
export interface ApplySpec<K extends QuestionReply['kind']> {
  kind: K;
  question: Element;
  /** Status when the user changed the answer while the model worked. */
  changed: string;
  /** Appended to the status when the reply cannot be used, when the page changed, and when applying failed. */
  suffix: { invalid: string; skipped: string; failed: string };
  /** Status when applying threw. */
  interrupted: string;
  /** Status after success. */
  done(result: ApplyResult & { ok: true }): string;
  /**
   * The native write. A synchronous one runs at once. An asynchronous one gets a signal that aborts on trusted input on
   * `listen` (the user takes over), and nothing else starts until it ends.
   */
  apply(reply: ReplyOf<K>, signal: AbortSignal): ApplyResult | Promise<ApplyResult>;
  listen?: { targets: EventTarget[]; events: string[] };
}
