// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDdwtos, dragDropType, readDdwtos, sameDdwtos, type DdwtosQuestion } from '../../src/content/dragDrop';
import { questionTarget } from '../../src/content/fieldReply';
import { MATCH_SPEC_HEADER, quoteMatchSpec } from '../../src/shared/answerReply';

const host = document.createElement('div');

beforeEach(() => {
  document.body.textContent = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

afterEach(() => {
  for (const stop of stopWidgets.splice(0)) stop();
});

type Choice = { text: string; group: number; infinite?: boolean };

/** A ddwtos question as Moodle 4.5 renders it on the server, before its widget starts. */
function render(rows: string[], choices: Choice[], values: Record<number, number> = {}, extraClass = ''): HTMLElement {
  let place = 0;
  const groups = new Map<number, number>();
  const slotGroups: number[] = [];
  const qtext = rows.map((row) => `<p>${row.replace(/\[\[(\d+)\]\]/g, (_, g: string) => {
    place++;
    slotGroups[place] = Number(g);
    return `<span class="place${place} drop active group${g}" tabindex="0">&nbsp;<span class="accesshide">Blank ${place} Question 1</span></span> `;
  })}</p>`).join('');
  const homes = [...new Set(choices.map(({ group }) => group))].map((group) => {
    const spans = choices.filter((choice) => choice.group === group).map(({ text, infinite }) => {
      const choice = (groups.get(group) ?? 0) + 1;
      groups.set(group, choice);
      return `<span class="draghome user-select-none choice${choice} group${group}${infinite ? ' infinite' : ''}">${text}</span> `;
    }).join('');
    return `<div class="user-select-none draggrouphomes${group}">${spans}</div>`;
  }).join('');
  const inputs = slotGroups.map((group, n) => group === undefined ? '' :
    `<input type="hidden" id="q5_1_p${n}" class="placeinput place${n} group${group}" name="q5:1_p${n}" value="${values[n] ?? 0}">`).join('');
  const que = document.createElement('div');
  que.className = `que ddwtos deferredfeedback notyetanswered${extraClass}`;
  que.id = 'question-5-1';
  // Test markup only; the extension never parses page HTML.
  que.innerHTML = `<div class="info"><span class="qno">1</span> Not yet answered</div>
    <div class="content"><div class="formulation"><div class="qtext">${qtext}</div>
    <div class="answercontainer">${homes}</div>${inputs}</div></div>`;
  document.body.append(que);
  return que;
}

const suffix = (el: Element, prefix: string): number => Number(new RegExp(`(?:^| )${prefix}(\\d+)(?: |$)`).exec(el.className)?.[1]);
const stopWidgets: (() => void)[] = [];

/**
 * A small stand-in for qtype_ddwtos/ddwtos.js with the same classes and keyboard rules: Space takes the next free item
 * of the place's group, ArrowUp the previous one, keys are ignored while an item moves. The browser tests run the real one.
 */
function startWidget(que: HTMLElement, { keyboard = true } = {}): { presses: number } {
  const stats = { presses: 0 };
  for (const drag of Array.from(que.querySelectorAll<HTMLElement>('span.draghome'))) {
    const placeholder = drag.cloneNode(true) as HTMLElement;
    placeholder.className = `draghome choice${suffix(drag, 'choice')} group${suffix(drag, 'group')} dragplaceholder`;
    drag.before(placeholder);
    drag.classList.add('unplaced');
  }
  const free = (group: number, choice: number): HTMLElement | null =>
    que.querySelector<HTMLElement>(`span.draghome.group${group}.choice${choice}.unplaced:not(.dragplaceholder)`);
  const count = (group: number): number => que.querySelectorAll(`span.draghome.group${group}`).length;
  const inPlace = (place: number): HTMLElement | null => que.querySelector<HTMLElement>(`span.draghome.inplace${place}`);
  const put = (drag: HTMLElement, drop: HTMLElement): void => {
    const place = suffix(drop, 'place');
    que.querySelector<HTMLInputElement>(`input.placeinput.place${place}`)!.value = String(suffix(drag, 'choice'));
    drag.classList.remove('unplaced');
    drag.classList.add('placed', `inplace${place}`);
    if (drag.classList.contains('infinite')) drag.parentElement?.insertBefore(Object.assign(drag.cloneNode(true) as HTMLElement, { className: drag.className.replace(/ placed| inplace\d+/g, ' unplaced') }), drag.nextSibling);
    drop.classList.remove('active');
    drop.after(drag);
  };
  for (const input of Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput'))) {
    const drag = input.value !== '0' ? free(suffix(input, 'group'), Number(input.value)) : null;
    if (drag) put(drag, que.querySelector<HTMLElement>(`span.drop.place${suffix(input, 'place')}`)!);
  }
  let moving = false;
  const onKey = (e: KeyboardEvent): void => {
    const drop = (e.target as Element).closest<HTMLElement>('span.drop');
    if (!keyboard || !drop || moving || ![32, 38].includes(e.keyCode)) return;
    stats.presses++;
    const group = suffix(drop, 'group');
    const place = suffix(drop, 'place');
    const current = inPlace(place);
    let next: HTMLElement | null = null;
    if (e.keyCode === 32) {
      for (let choice = current ? suffix(current, 'choice') + 1 : 1; !next && choice <= count(group); choice++) next = free(group, choice);
    } else {
      for (let choice = current ? suffix(current, 'choice') - 1 : count(group); !next && choice >= 1; choice--) next = free(group, choice);
    }
    if (current) {
      current.classList.remove('placed', `inplace${place}`);
      current.classList.add('unplaced');
      que.querySelector(`.draggrouphomes${group} .dragplaceholder.choice${suffix(current, 'choice')}`)!.after(current);
      drop.classList.add('active');
      que.querySelector<HTMLInputElement>(`input.placeinput.place${place}`)!.value = '0';
    }
    if (next) {
      put(next, drop);
      next.classList.add('beingdragged');
      moving = true;
      setTimeout(() => {
        next!.classList.remove('beingdragged');
        moving = false;
      }, 20);
    }
  };
  document.body.addEventListener('keydown', onKey);
  stopWidgets.push(() => document.body.removeEventListener('keydown', onKey));
  return stats;
}

const reference: Choice[] = [
  { text: 'Rivera, A., &amp; Chen, M.', group: 1 },
  { text: '2021', group: 1 },
  { text: 'Reading habits of first-year students', group: 1 },
  { text: 'Journal of Campus Studies', group: 1 },
  { text: '14(2), 101–118', group: 1 },
  { text: 'https://doi.org/10.5555/stand.2021.014', group: 1 },
];
const referenceRows = ['Build a correct reference by dragging and dropping the given elements.', '[[1]] ([[1]]). [[1]].', '[[1]], [[1]]. [[1]]'];

function read(que: Element): DdwtosQuestion {
  const dd = readDdwtos(que, host);
  if ('error' in dd) throw new Error(dd.error);
  return dd;
}

describe('reading a ddwtos question', () => {
  it('names each place and item with a stable ID and keeps the two rows of the question text', () => {
    const que = render(referenceRows, reference);
    startWidget(que);
    const dd = read(que);
    const [condition] = dd.text.split(`\n\n${MATCH_SPEC_HEADER}\n`);
    // Moodle prints a space after every blank, so the labels keep it.
    expect(condition).toBe('Build a correct reference by dragging and dropping the given elements.\n[S1] ([S2] ). [S3] .\n[S4] , [S5] . [S6]');
    expect(dd.slots.map(({ id, group, place }) => [id, group, place])).toEqual([1, 2, 3, 4, 5, 6].map((n) => [`S${n}`, 1, n]));
    expect(dd.items.map(({ id, text, choice }) => [id, text, choice])).toEqual(reference.map(({ text }, index) =>
      [`I${index + 1}`, text.replace('&amp;', '&'), index + 1]));
    expect(quoteMatchSpec(dd.text)).toEqual({
      slots: dd.slots.map(({ id }) => ({ id, group: 1 })),
      items: dd.items.map(({ id, text }) => ({ id, group: 1, text, reusable: false })),
    });
    // Neither the hidden "Blank 1" labels nor the item texts are part of the condition.
    expect(condition).not.toMatch(/Blank|Rivera|2021/);
  });

  it('keeps items with the same label apart and marks reusable items and groups', () => {
    const que = render(['[[1]] and [[1]] are [[2]], and [[1]] is a [[2]].'], [
      { text: 'Red', group: 1 }, { text: 'colours', group: 2 }, { text: 'shape', group: 2, infinite: true },
      { text: 'Blue', group: 1 }, { text: 'Square', group: 1 }, { text: 'Red', group: 1 },
    ]);
    startWidget(que);
    const dd = read(que);
    expect(dd.items.map(({ id, group, choice, text, reusable }) => [id, group, choice, text, reusable])).toEqual([
      ['I1', 1, 1, 'Red', false], ['I2', 1, 2, 'Blue', false], ['I3', 1, 3, 'Square', false], ['I4', 1, 4, 'Red', false],
      ['I5', 2, 1, 'colours', false], ['I6', 2, 2, 'shape', true],
    ]);
    expect(dd.slots.map(({ group }) => group)).toEqual([1, 1, 2, 1, 2]);
  });

  it('reports places the user already filled and refuses a question with no empty place', () => {
    const partly = render(referenceRows, reference, { 2: 2 });
    startWidget(partly);
    const dd = read(partly);
    expect(dd.slots.map(({ filled }) => filled)).toEqual([undefined, 'I2', undefined, undefined, undefined, undefined]);
    expect(quoteMatchSpec(dd.text)?.slots[1]).toEqual({ id: 'S2', group: 1, filled: 'I2' });
    // The placed item sits in the question text now, and still stays out of the condition.
    expect(dd.text.split(MATCH_SPEC_HEADER)[0]).not.toContain('2021');

    document.body.textContent = '';
    const full = render(['[[1]] [[1]]'], [{ text: 'a', group: 1 }, { text: 'b', group: 1 }], { 1: 1, 2: 2 });
    startWidget(full);
    expect(readDdwtos(full, host)).toEqual({ error: 'Все места уже заполнены. Измените ответ вручную' });
  });

  it('refuses a read-only question, a widget that has not started, and labels that look like places', () => {
    const que = render(['[[1]] [[1]]'], [{ text: 'a', group: 1 }, { text: 'b', group: 1 }]);
    expect(readDdwtos(que, host)).toMatchObject({ error: expect.stringContaining('ещё не загрузился') });
    startWidget(que);
    que.classList.add('qtype_ddwtos-readonly');
    expect(readDdwtos(que, host)).toEqual({ error: 'Вопрос открыт только для просмотра' });

    document.body.textContent = '';
    const tricky = render(['Put [S1] here: [[1]] [[1]]'], [{ text: 'a', group: 1 }, { text: 'b', group: 1 }]);
    startWidget(tricky);
    expect(readDdwtos(tricky, host)).toMatchObject({ error: expect.stringContaining('[S1]') });
  });

  it('is answered as a drag-and-drop question, and other drag-and-drop types are named', () => {
    const que = render(['[[1]]'], [{ text: 'a', group: 1 }]);
    expect(questionTarget(que)).toEqual({ kind: 'match' });
    for (const [type, name] of [['ddimageortext', 'Перетаскивание на изображение'], ['ddmarker', 'Перетаскивание маркеров'], ['ordering', 'Упорядочивание']]) {
      const other = document.createElement('div');
      other.className = `que ${type}`;
      document.body.append(other);
      expect(dragDropType(other)).toBe(type);
      expect(questionTarget(other)).toEqual({ kind: 'error', message: `FloatAI не заполняет вопросы типа «${name}». Ответьте вручную` });
    }
    const plugin = document.createElement('div');
    plugin.className = 'que someplugin';
    plugin.innerHTML = '<div class="qtext">Sort these</div><div draggable="true">One</div>';
    document.body.append(plugin);
    expect(questionTarget(plugin)).toMatchObject({ kind: 'error', message: expect.stringContaining('не знает этот тип') });
  });
});

describe('applying matches through the widget', () => {
  it('fills every place with the keyboard and the hidden answers Moodle saves follow', async () => {
    const que = render(referenceRows, reference);
    const stats = startWidget(que);
    const dd = read(que);
    // A shuffled order: the widget walks free items, so each place needs its own number of presses.
    const matches = [['S1', 'I1'], ['S2', 'I2'], ['S3', 'I3'], ['S4', 'I4'], ['S5', 'I5'], ['S6', 'I6']].reverse()
      .map(([slot, item]) => ({ slot: slot!, item: item! }));
    const result = await applyDdwtos(dd, matches, host, new AbortController().signal);
    expect(result).toEqual({ ok: true });
    const values = Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput')).map(({ value }) => value);
    expect(values).toEqual(['1', '2', '3', '4', '5', '6']);
    for (let place = 1; place <= 6; place++) {
      expect(que.querySelector(`span.draghome.inplace${place}.choice${place}`)).not.toBeNull();
    }
    expect(stats.presses).toBeLessThanOrEqual(12);
  });

  it('uses a reusable item in two places and leaves a filled place as it was', async () => {
    const que = render(['[[1]] and [[1]] are [[2]], and [[1]] is a [[2]].'], [
      { text: 'Red', group: 1 }, { text: 'colours', group: 2 }, { text: 'shape', group: 2, infinite: true },
      { text: 'Blue', group: 1 }, { text: 'Square', group: 1 }, { text: 'Red', group: 1 },
    ], { 1: 1 });
    startWidget(que);
    const dd = read(que);
    const result = await applyDdwtos(dd, [
      { slot: 'S2', item: 'I2' }, { slot: 'S3', item: 'I6' }, { slot: 'S4', item: 'I3' }, { slot: 'S5', item: 'I6' },
    ], host, new AbortController().signal);
    expect(result).toEqual({ ok: true });
    expect(Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput')).map(({ value }) => value)).toEqual(['1', '2', '2', '3', '2']);
  });

  it('changes nothing when the user changed an answer while the model worked', async () => {
    const que = render(referenceRows, reference);
    const stats = startWidget(que);
    const dd = read(que);
    que.querySelector<HTMLElement>('span.drop.place3')!.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 32, bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    const before = Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput')).map(({ value }) => value);
    expect(sameDdwtos(dd, read(que))).toBe(false);
    const result = await applyDdwtos(dd, [{ slot: 'S1', item: 'I2' }], host, new AbortController().signal);
    expect(result).toEqual({ ok: false, message: 'Вопрос или ответ на странице изменился' });
    expect(Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput')).map(({ value }) => value)).toEqual(before);
    expect(stats.presses).toBe(1);
  });

  it('stops at once when the user touches the question during filling', async () => {
    const que = render(referenceRows, reference);
    startWidget(que);
    const dd = read(que);
    const touched = new AbortController();
    const pending = applyDdwtos(dd, [{ slot: 'S1', item: 'I6' }, { slot: 'S2', item: 'I5' }], host, touched.signal);
    touched.abort();
    expect(await pending).toEqual({ ok: false, message: 'Ответ изменён вручную' });
    expect(que.querySelector<HTMLInputElement>('input.placeinput.place2')!.value).toBe('0');
  });

  it('says so when the widget does not take keyboard input, and changes nothing', async () => {
    const que = render(referenceRows, reference);
    startWidget(que, { keyboard: false });
    const dd = read(que);
    expect(await applyDdwtos(dd, [{ slot: 'S1', item: 'I1' }], host, new AbortController().signal))
      .toEqual({ ok: false, message: 'Виджет Moodle не принял ввод' });
    expect(Array.from(que.querySelectorAll<HTMLInputElement>('input.placeinput')).every(({ value }) => value === '0')).toBe(true);
  });

  it('refuses a match that does not fit the question before pressing any key', async () => {
    const que = render(['[[1]] [[2]]'], [{ text: 'a', group: 1 }, { text: 'b', group: 2 }]);
    const stats = startWidget(que);
    const dd = read(que);
    expect(await applyDdwtos(dd, [{ slot: 'S1', item: 'I2' }], host, new AbortController().signal))
      .toEqual({ ok: false, message: 'Соответствие не подходит к вопросу' });
    expect(await applyDdwtos(dd, [{ slot: 'S9', item: 'I1' }], host, new AbortController().signal))
      .toEqual({ ok: false, message: 'Соответствие не подходит к вопросу' });
    expect(stats.presses).toBe(0);
  });
});
