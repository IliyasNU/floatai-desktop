// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probe } from '../../src/background/injection';
import { answerableQuestionSelector, MOODLE_TYPES } from '../../src/content/moodleTypes';

const folder = path.resolve('tests/fixtures/cloze');

function load(file: string): void {
  const doc = new DOMParser().parseFromString(fs.readFileSync(path.join(folder, file), 'utf8'), 'text/html');
  document.body.innerHTML = doc.body.innerHTML;
}

afterEach(() => {
  document.body.textContent = '';
  globalThis.__floatAIResume = undefined;
  globalThis.__floatAIBoot = undefined;
  globalThis.__floatAIPendingClick = undefined;
});

describe('click mode resumes on the next quiz page', () => {
  const selector = answerableQuestionSelector();

  for (const file of ['C01-empty.html', 'C06-empty.html', 'C07-empty.html']) {
    it(`loads FloatAI again on a Cloze-only page without .qtext (${file})`, () => {
      load(file);
      expect(document.querySelector('.que .qtext')).toBeNull();
      // Not handled: the worker loads the click-mode bootstrap there.
      expect(probe('resume', selector)).toEqual({ html: true, handled: false });
    });
  }

  it('still resumes on a page with an ordinary question and stays away from pages without one', () => {
    document.body.innerHTML = '<div class="que shortanswer"><div class="qtext">Q?</div><input type="text"></div>';
    expect(probe('resume', selector).handled).toBe(false);
    globalThis.__floatAIResume = undefined;
    document.body.innerHTML = '<div class="que description"><div class="qtext">Read this.</div></div><p>Article</p>';
    expect(probe('resume', selector)).toEqual({ html: true, handled: true });
    expect(globalThis.__floatAIResume).toBeUndefined();
    document.body.innerHTML = '<div class="que someplugin"><div class="qtext">Plugin</div></div>';
    expect(probe('resume', selector).handled).toBe(true);
  });

  it('leaves a page alone where the bootstrap already listens, and the icon clears what a bootstrap click left', () => {
    document.body.innerHTML = '<div class="que shortanswer"><div class="qtext">Q?</div><input type="text"></div>';
    globalThis.__floatAIBoot = { dispose: () => undefined };
    expect(probe('resume', selector).handled).toBe(true);
    expect(probe('auto', selector).handled).toBe(true);
    globalThis.__floatAIResume = true;
    globalThis.__floatAIPendingClick = { target: document.body, url: location.href, at: 0 };
    expect(probe('toggle', selector).handled).toBe(false);
    expect(globalThis.__floatAIResume).toBeUndefined();
    expect(globalThis.__floatAIPendingClick).toBeUndefined();
  });

  it('takes the answerable types from the one type table', () => {
    const listed = selector.split(', ').map((s) => s.replace('.que.', ''));
    for (const [type, route] of Object.entries(MOODLE_TYPES)) {
      expect(listed.includes(type)).toBe(route.route !== 'noAnswer' && route.route !== 'unsupported');
    }
  });
});
