/**
 * The Moodle question types FloatAI knows, and how it answers each one. Moodle prints the type as the second class of
 * `.que` (question/engine/renderer.php: `que <type> <behaviour> <state>`). A type that is not listed here is unknown,
 * and FloatAI sends nothing for it, even if it shows a familiar text box or radio buttons.
 *
 * Keep docs/moodle-capabilities.md in step with this table.
 */
export type QuestionRoute =
  | { route: 'essay' }
  | { route: 'cloze' }
  | { route: 'ordering' }
  | { route: 'imageDrop' }
  | { route: 'markers' }
  /** The existing generic path: one text box, or one group of radio buttons or checkboxes. */
  | { route: 'generic'; controls: 'field' | 'choice' }
  /**
   * A number: one text box, through the generic path, or the box and a separate unit control (radios or a drop-down
   * list), through the number and unit adapter in numberUnit.ts. A unit typed into the box needs no separate control.
   */
  | { route: 'number' }
  /** "Drag and drop into text": places and items through the Moodle widget. */
  | { route: 'ddwtos' }
  /** Matching: one drop-down list in each row. */
  | { route: 'select' }
  /** "Select missing words": drop-down lists in place of blanks in the passage (gapSelect.ts). */
  | { route: 'gapselect' }
  /** A known type that FloatAI does not fill yet. */
  | { route: 'unsupported'; name: string }
  /** A text without an answer. */
  | { route: 'noAnswer' };

const field = { route: 'generic', controls: 'field' } as const;
const choice = { route: 'generic', controls: 'choice' } as const;
const select = { route: 'select' } as const;
const number = { route: 'number' } as const;

export const MOODLE_TYPES: Readonly<Record<string, QuestionRoute>> = {
  multichoice: choice,
  truefalse: choice,
  calculatedmulti: choice,
  shortanswer: field,
  numerical: number,
  calculated: number,
  calculatedsimple: number,
  essay: { route: 'essay' },
  ddwtos: { route: 'ddwtos' },
  match: select,
  randomsamatch: select,
  gapselect: { route: 'gapselect' },
  multianswer: { route: 'cloze' },
  ddimageortext: { route: 'imageDrop' },
  ddmarker: { route: 'markers' },
  ordering: { route: 'ordering' },
  description: { route: 'noAnswer' },
};

/**
 * A cheap selector for "this page has a Moodle question FloatAI may answer": `.que` with the class of a type from the
 * table above that has an answer route. It reads no text and works for layouts without `.qtext`, such as Cloze.
 * Used where only presence matters, for example before loading FloatAI again on the next quiz page.
 */
export function answerableQuestionSelector(): string {
  return Object.entries(MOODLE_TYPES)
    .filter(([, route]) => route.route !== 'noAnswer' && route.route !== 'unsupported')
    .map(([type]) => `.que.${type}`)
    .join(', ');
}

/**
 * Where a click on question text may start an answer in click mode: a superset of what `clickedQuestion`
 * (fieldReply.ts) accepts, cheap enough for the bootstrap. The full check runs after content.js has loaded.
 */
export const QUESTION_TEXT_HINT = '.que .qtext, .que.multianswer .formulation, .que table.answer td.text';

export type QuestionType =
  | ({ type: string } & QuestionRoute)
  | { route: 'unknown'; type: string | null };

/** The type of a Moodle question from its classes, or `unknown`. */
export function moodleQuestionType(question: Element): QuestionType {
  const type = Array.from(question.classList).find((name) => Object.hasOwn(MOODLE_TYPES, name));
  if (type) return { type, ...MOODLE_TYPES[type]! };
  // The class after `que` is the type name Moodle printed. Show it only if it looks like one.
  const printed = question.classList[1] ?? '';
  return { route: 'unknown', type: /^[a-z][a-z0-9_]{0,39}$/.test(printed) ? printed : null };
}

/** Why FloatAI sends nothing for this type, or null if it answers it. */
export function typeRefusal(type: QuestionType): string | null {
  switch (type.route) {
    case 'unknown':
      return `FloatAI не знает этот тип вопроса Moodle${type.type ? ` («${type.type}»)` : ''}. Ответьте вручную`;
    case 'unsupported':
      return `FloatAI не заполняет вопросы типа «${type.name}». Ответьте вручную`;
    case 'noAnswer':
      return 'Это описание, а не вопрос: отвечать на него не нужно';
    default:
      return null;
  }
}

/** Behaviour controls (Check, Try again, certainty) and the status block are not answer controls. */
export const BEHAVIOUR_CONTROLS = '.info, .im-controls, .certaintychoices';

/**
 * A question shown for review or locked: every answer control is disabled or read-only, or the page is the quiz
 * review page. Drag-and-drop questions keep only hidden inputs and check this themselves.
 */
export function readOnlyQuestion(question: Element): boolean {
  if (question.ownerDocument.body?.id === 'page-mod-quiz-review') return true;
  const controls = Array.from(question.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select',
  )).filter((control) => !control.closest(BEHAVIOUR_CONTROLS));
  return controls.length > 0 && controls.every((control) => control.disabled || ('readOnly' in control && control.readOnly));
}
