/** Core types. They hold no Electron or browser API, so the same code runs in tests and in the main process. */

export type ErrorCategory =
  | 'not_configured'
  | 'auth'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'bad_response'
  | 'model'
  | 'provider'
  | 'aborted';

export interface ErrorInfo {
  category: ErrorCategory;
  message: string;
  status?: number;
  retryAfterSec?: number;
  openSettings?: boolean;
  retryable: boolean;
}

export interface TokenUsage {
  prompt?: number;
  completion?: number;
  total?: number;
}

export type MessagePart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'high' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | MessagePart[];
}

/** What a request sends besides the typed question: selected text or a screen image, shown to the user first. */
export interface Attachment {
  kind: 'text' | 'image';
  /** Text content, or a data:image/... URL. */
  data: string;
  /** Where it came from, for the user: "Chrome", "Снимок области" and so on. */
  source: string;
  width?: number;
  height?: number;
}
