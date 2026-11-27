import type { QuoteInfo } from './types';

/** Whether the quote asked the model to answer a question on the page (and not to explain or translate a passage). */
export function isQuestionQuote(quote: QuoteInfo | undefined): boolean {
  return !!quote && (!!quote.choiceHint || !!quote.fieldAnswer || quote.fieldReply === 'mixed');
}
