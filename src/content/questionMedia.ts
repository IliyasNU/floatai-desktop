import { isVisible } from './listControls';

/** Reject rendered media the text/image pipeline cannot read, rather than answer an incomplete condition. */
export function unsupportedQuestionMedia(question: Element): boolean {
  const condition = question.matches('.multianswer') ? question.querySelector('.formulation') : question.querySelector('.qtext');
  return !!condition && Array.from(condition.querySelectorAll('svg,canvas,audio,video,object,embed,iframe,mjx-container,.MathJax'))
    .some(isVisible);
}
