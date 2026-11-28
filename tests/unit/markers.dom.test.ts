// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMarkers, readMarkers, type MarkerQuestion } from '../../src/content/markers';
import { parseMarkers, quoteMarkerSpec, MARKER_SPEC_HEADER, type MarkerPlacement, type MarkerSpec } from '../../src/shared/markerReply';

const host = document.createElement('div');
const placements: MarkerPlacement[] = [{ markerId: 'M1', points: [{ x: 0.5, y: 0.5 }] }];
let x = 1, y = 30;
beforeEach(() => {
  document.body.id = ''; x = 1; y = 30;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const bg = this.matches('.dropbackground');
    const left = bg ? 0 : x, top = bg ? 0 : y, width = bg ? 22 : 8, height = bg ? 22 : 5;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  });
});
function fixture(widget = true): MarkerQuestion {
  document.body.innerHTML = `<form><div class="que ddmarker"><div class="qtext"><p>Mark the centre.</p></div><div class="droparea"><img class="dropbackground" src="data:image/png;base64,AA=="></div><div class="draghomes"><span class="marker choice1 dragplaceholder"><span class="markertext">Centre</span></span><span class="marker choice1 unneeded dragno1" tabindex="0"><span class="markertext">Centre</span></span></div><div class="ddform"><input type="hidden" class="choices choice1 noofdrags1" name="qtest:1_c1" value=""></div></div></form>`;
  const q = document.querySelector('.que')!, bg = q.querySelector('img')!;
  for (const [key, value] of [['naturalWidth', 20], ['naturalHeight', 20], ['clientWidth', 20], ['clientHeight', 20], ['complete', true]] as const) Object.defineProperty(bg, key, { configurable: true, value });
  const marker = q.querySelector<HTMLElement>('.marker.unneeded')!;
  if (widget) marker.addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    x = Math.min(20, Math.max(1, x + (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0)));
    y = Math.min(20, Math.max(1, y + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)));
    if (x < 20 && y < 20) {
      q.querySelector('.droparea')!.append(marker); marker.classList.remove('unneeded');
      q.querySelector<HTMLInputElement>('input')!.value = `${x - 1},${y - 1}`;
    }
  });
  const result = readMarkers(q, host);
  if ('error' in result) throw new Error(result.error);
  return result;
}
describe('marker public geometry and response contract', () => {
  it('uses keyboard placement and verifies the native saved point', async () => {
    const q = fixture();
    expect(q.text).not.toMatch(/noofdrags|qtest|circle|radius|shape/);
    expect(quoteMarkerSpec(`${MARKER_SPEC_HEADER}\n${JSON.stringify(q.spec)}`)).toEqual(q.spec);
    expect(await applyMarkers(q, placements, host, new AbortController().signal)).toEqual({ ok: true });
    expect(q.markers[0]!.input.value).toBe('10,10');
    expect(readMarkers(q.question, host)).toHaveProperty('error');
  });
  it('refuses prior placements, changed questions and unresponsive widgets', async () => {
    let q = fixture(); q.markers[0]!.input.value = '1,1';
    expect((await applyMarkers(q, placements, host, new AbortController().signal)).ok).toBe(false);
    q = fixture(); q.condition.textContent = 'Different question';
    expect((await applyMarkers(q, placements, host, new AbortController().signal)).ok).toBe(false);
    q = fixture(false);
    expect((await applyMarkers(q, placements, host, new AbortController().signal)).ok).toBe(false);
    expect(q.markers[0]!.input.value).toBe('');
  });
  it('does nothing for an invalid response or cancelled request', async () => {
    const q = fixture();
    expect((await applyMarkers(q, [{ markerId: 'M1', points: [{ x: 2, y: 0.5 }] }], host, new AbortController().signal)).ok).toBe(false);
    const controller = new AbortController(); controller.abort();
    expect((await applyMarkers(q, placements, host, controller.signal)).ok).toBe(false);
    expect(q.markers[0]!.input.value).toBe('');
  });
});

describe('marker structured validation', () => {
  const spec: MarkerSpec = { markers: [{ id: 'M1', text: 'A', maxCount: 2 }, { id: 'M2', text: 'B', maxCount: 1 }] };
  it('permits unused distractors and multiple copies within the public limit', () => {
    expect(parseMarkers('{"placements":[{"markerId":"M1","points":[{"x":0.2,"y":0.3},{"x":0.8,"y":0.7}]},{"markerId":"M2","points":[]}]}', spec).ok).toBe(true);
  });
  it.each([
    [], [{ markerId: 'M1', points: [] }, { markerId: 'M2', points: [] }],
    [{ markerId: 'M1', points: [{ x: 0, y: 0.5 }] }, { markerId: 'M2', points: [] }],
    [{ markerId: 'M1', points: [{ x: 0.5, y: 1 }] }, { markerId: 'M2', points: [] }],
    [{ markerId: 'M1', points: [{ x: '0.5', y: 0.5 }] }, { markerId: 'M2', points: [] }],
    [{ markerId: 'M3', points: [{ x: 0.5, y: 0.5 }] }, { markerId: 'M2', points: [] }],
    [{ markerId: 'M1', points: [{ x: 0.5, y: 0.5 }] }, { markerId: 'M1', points: [] }],
  ])('rejects an invalid complete placement plan', (...entries) => {
    expect(parseMarkers(JSON.stringify({ placements: entries }), spec).ok).toBe(false);
  });
});
