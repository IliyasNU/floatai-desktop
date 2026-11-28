/**
 * Globals of FloatAI's isolated world in a page. The page itself cannot see them. Content scripts that the worker loads
 * one after another into the same document share them.
 */
declare global {
  /** The question and chat engine (content.js) is loaded. */
  var __floatAI: { toggle(): void; highlightChoice(): void } | undefined;
  /** Set by the shortcut before content.js loads: the selection to answer, or null for none. */
  var __floatAIInitialChoice: Range | null | undefined;
  /** content.js loads with its window hidden and says nothing (click mode on a new page, or a click the bootstrap saw). */
  var __floatAIResume: boolean | undefined;
  /** The small click-mode bootstrap (bootstrap.js) is listening. */
  var __floatAIBoot: { dispose(): void } | undefined;
  /** A click on a question that the bootstrap saw before content.js loaded. content.js answers it once. */
  var __floatAIPendingClick: { target: Element; url: string; at: number } | undefined;
  /** What ui.js needs from content.js to draw the window, and what it leaves for content.js to remove it. */
  var __floatAICore: FloatAICore | undefined;
}

export interface FloatAICore {
  /** The Controller; typed loosely here so that this file imports nothing. */
  ctl: unknown;
  shadow: ShadowRoot;
  container: HTMLElement;
  ui: { unmount(): void } | null;
}

/** The message the bootstrap sends to ask the worker for content.js. */
export const LOAD_CORE_MESSAGE = 'FLOATAI_LOAD_CORE';
