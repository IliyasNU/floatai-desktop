import type { Recorded } from './mockProvider';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng, dominantColour, ink, sha, type Pixels } from './png';

/**
 * A strict fake model for the synthetic media quiz (tests/moodle-media.php). It first checks what FloatAI sent: one
 * labelled picture per placeholder, the owner of each picture, readable pixels, complete formulas and no flattened
 * formula symbols. Picture answers are computed from the received pixels, so a wrong binding gives a wrong answer.
 * Formula answers are the known values, but only after the formula pictures passed the checks: a mock cannot read maths.
 */
export interface Verdict { key: string; ok: boolean; note: string; text?: string; visuals: Array<{ id: string; where: string; width: number; height: number }> }
interface Visual { id: string; where: string; alt: string; px: Pixels; hash: string }
const flatMath = /[\u{1D400}-\u{1D7FF}∑∫−]/u;
const keys: Array<[string, RegExp]> = [
  ['cond', /What colour is the circle/], ['options', /Which figure shows the green circle/], ['both', /same colour as this square/],
  ['number', /Write the result shown/], ['many', /Select every picture/], ['long', /Which colour do both pictures share/], ['noalt', /Which picture is red/],
  ['linear', /Solve 3x \+ 5 = 20/], ['fraction', /Evaluate \[Formula M1\] at \[Formula M2\]/], ['root', /Let \[Formula M1\]\. Compute \[Formula M2\]/],
  ['nested', /What is the value of \[Formula M1\]/], ['matrix', /determinant of \[Formula M1\]/], ['sum', /Compute \[Formula M1\]\.(?! Compute)/],
  ['formulaimage', /Solve the equation in the picture/], ['similar', /Which expression equals 2/], ['mixed', /square with side \[Formula M1\]/], ['mathml', /Evaluate \[Formula M1\]\./],
];
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function mediaReply(body: Recorded['body'], verdicts: Verdict[], override?: (key: string) => string | undefined): string {
  const parts = body?.messages?.at(-1)?.content as Array<{ type: string; text?: string; image_url?: { url: string } }> | string;
  const list = Array.isArray(parts) ? parts : [{ type: 'text', text: String(parts) }];
  const prompt = JSON.parse(list[0]!.text!) as { question: { text: string; fields: Array<{ id: string; kind: string; options?: string[] }> } };
  const { text, fields } = prompt.question;
  const key = keys.find(([, re]) => re.test(text))?.[0] ?? 'unknown';
  const visuals: Visual[] = [];
  const verdict: Verdict = { key, ok: false, note: '', visuals: [] };
  verdicts.push(verdict);
  const fail = (note: string) => { verdict.note = note; verdict.text = `${text}\n${JSON.stringify(fields.map((f) => f.options))}`; return JSON.stringify({ answers: null, reason: `mock check failed: ${note}` }); };
  try {
    for (let i = 1; i < list.length; i += 2) {
      const label = list[i], image = list[i + 1];
      if (label?.type !== 'text' || image?.type !== 'image_url') return fail(`part ${i} is not a label followed by a picture`);
      const [, id, where, note] = label.text!.split(' · ');
      const px = decodePng(image.image_url!.url);
      if (px.width < 8 || px.height < 8) return fail(`${id} is too small`);
      visuals.push({ id: id!, where: where!, alt: note ?? '', px, hash: sha(image.image_url!.url) });
      const dump = process.env.FLOATAI_MEDIA_DUMP;
      if (dump) { mkdirSync(dump, { recursive: true }); writeFileSync(join(dump, `${key}-${verdicts.length}-${id!.replace(/\s/g, '')}.png`), Buffer.from(image.image_url!.url.split(',')[1]!, 'base64')); }
      verdict.visuals.push({ id: id!, where: where!, width: px.width, height: px.height });
    }
    const options = fields.flatMap((f) => f.options ?? []);
    const placeholders = [...`${text}\n${options.join('\n')}`.matchAll(/\[((?:Image I|Formula M|Option area A)\d+)\]/g)].map((m) => m[1]!);
    if (new Set(placeholders).size !== visuals.length || visuals.some((v) => !placeholders.includes(v.id))) return fail(`placeholders ${placeholders} do not match pictures ${visuals.map((v) => v.id)}`);
    if (flatMath.test(text) || flatMath.test(options.join(' '))) return fail('flattened formula symbols were sent as text');
    for (const v of visuals.filter((v) => v.id.startsWith('Formula'))) {
      const { inside, border } = ink(v.px);
      if (inside < 15) return fail(`${v.id} has no readable formula`);
      if (border > 0) return fail(`${v.id} is cut at its edge`);
    }
    const where = (re: RegExp) => visuals.filter((v) => re.test(v.where));
    const expect = (cond: boolean, note: string) => { if (!cond) throw new Error(note); };
    const optionOf = (v: Visual) => Number(v.where.match(/option (\d+)/)?.[1]);
    const colour = (v: Visual) => dominantColour(v.px);
    const forced = override?.(key);
    if (forced) { verdict.ok = true; verdict.note = 'override'; return forced; }
    let value: string | number[];
    switch (key) {
      case 'cond': case 'long': {
        const pics = where(/^question text$/); expect(pics.length === (key === 'long' ? 2 : 1) && visuals.length === pics.length, 'condition pictures');
        const colours = new Set(pics.map(colour)); expect(colours.size === 1 && !colours.has(null), `condition colours ${[...colours]}`);
        const name = capital([...colours][0]!); const i = fields[0]!.options!.findIndex((o) => o.includes(name)); expect(i >= 0, `no option ${name}`);
        value = String(i + 1); break;
      }
      case 'options': case 'noalt': {
        const want = key === 'options' ? 'green' : 'red';
        expect(visuals.length === fields[0]!.options!.length && visuals.every((v, i) => optionOf(v) === i + 1), 'one picture per option');
        const hits = visuals.filter((v) => colour(v) === want); expect(hits.length === 1, `pictures with ${want}: ${hits.length}`);
        value = String(optionOf(hits[0]!)); break;
      }
      case 'both': {
        const [cond, ...opts] = visuals; expect(cond!.where === 'question text' && opts.every((v) => optionOf(v) > 0), 'owners');
        const target = colour(cond!); const match = fields[0]!.options!.map((_o, i) => opts.filter((v) => optionOf(v) === i + 1)).findIndex((vs) => vs.length > 0 && vs.every((v) => colour(v) === target));
        expect(!!target && match >= 0, 'matching option'); value = String(match + 1); break;
      }
      case 'many': {
        expect(visuals.every((v, i) => optionOf(v) === i + 1), 'one picture per option');
        value = visuals.filter((v) => colour(v) === 'green').map(optionOf); expect(value.length === 2, 'two green options'); break;
      }
      case 'number': case 'formulaimage': {
        expect(visuals.length === 1 && visuals[0]!.where === 'question text' && ink(visuals[0]!.px).inside > 50, 'one readable condition picture');
        value = key === 'number' ? '4' : '7'; break;
      }
      case 'linear': expect(visuals.length === 0, 'no pictures for plain text'); value = '5'; break;
      case 'similar': {
        expect(visuals.length === 4 && visuals.every((v, i) => v.id === `Formula M${i + 1}` && optionOf(v) === i + 1), 'one formula per option');
        expect(new Set(visuals.map((v) => v.hash)).size === 4, 'option formulas are distinct pictures'); value = '1'; break;
      }
      default: {
        const counts: Record<string, [number, number]> = { fraction: [2, 0], root: [2, 0], nested: [1, 0], matrix: [1, 0], sum: [1, 0], mixed: [2, 1], mathml: [1, 0] };
        const [formulas, images] = counts[key] ?? [-1, -1];
        expect(visuals.filter((v) => v.id.startsWith('Formula') && v.where === 'question text').length === formulas && visuals.filter((v) => v.id.startsWith('Image')).length === images, `pictures for ${key}`);
        value = { fraction: '2', root: '5', nested: '1', matrix: '5', sum: '12', mixed: '9', mathml: '2' }[key]!;
      }
    }
    verdict.ok = true; verdict.note = JSON.stringify(value);
    return JSON.stringify({ answers: [{ field: 'F1', value }], reason: 'mock' });
  } catch (error) { return fail((error as Error).message); }
}
