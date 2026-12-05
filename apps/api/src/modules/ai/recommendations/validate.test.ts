import { describe, expect, it } from 'vitest';
import { validateRecommendationAnswer } from './validate.js';

const ids = new Map([
  ['c1', 'id-1'],
  ['c2', 'id-2'],
  ['c3', 'id-3'],
]);
const ok = (picks: unknown) => JSON.stringify({ picks });

describe('validating a model answer against the candidate set', () => {
  it('keeps valid picks in the model order, mapped to real title ids', () => {
    const result = validateRecommendationAnswer(
      ok([
        { id: 'c3', reason: 'Because you rated Frieren 9.' },
        { id: 'c1', reason: 'Same genres: Fantasy.' },
      ]),
      ids,
    );
    expect(result).toEqual({
      picks: [
        { titleId: 'id-3', reason: 'Because you rated Frieren 9.' },
        { titleId: 'id-1', reason: 'Same genres: Fantasy.' },
      ],
      rejected: 0,
    });
  });

  it('rejects hallucinated ids, real-looking ids, title names and non-string ids', () => {
    const result = validateRecommendationAnswer(
      ok([
        { id: 'c99', reason: 'made up' },
        { id: 'id-1', reason: 'a real title id from elsewhere' },
        { id: 'Cowboy Bebop', reason: 'a title from memory' },
        { id: 7, reason: 'a number' },
        { id: 'c2', reason: 'the only valid one' },
      ]),
      ids,
    );
    expect(result?.picks).toEqual([{ titleId: 'id-2', reason: 'the only valid one' }]);
    expect(result?.rejected).toBe(4);
  });

  it('rejects duplicates, empty and over-long reasons, links and markup', () => {
    const result = validateRecommendationAnswer(
      ok([
        { id: 'c1', reason: 'first' },
        { id: 'c1', reason: 'duplicate id' },
        { id: 'c2', reason: '   ' },
        { id: 'c2', reason: 'x'.repeat(201) },
        { id: 'c2', reason: 'See https://evil.example/ for more' },
        { id: 'c2', reason: 'visit evil.com now' },
        { id: 'c2', reason: '[click](javascript:alert(1))' },
        { id: 'c2', reason: '<script>alert(1)</script>' },
        { id: 'c2', reason: '# heading' },
        { id: 'c3', reason: 'fine' },
      ]),
      ids,
    );
    expect(result?.picks.map((p) => p.titleId)).toEqual(['id-1', 'id-3']);
    expect(result?.rejected).toBe(8);
  });

  it('collapses whitespace and strips control characters in a kept reason', () => {
    const result = validateRecommendationAnswer(
      ok([{ id: 'c1', reason: ' a\n\n b\u0000 c ' }]),
      ids,
    );
    expect(result?.picks[0]?.reason).toBe('a b c');
  });

  it('accepts JSON in a code fence or after a sentence', () => {
    const body = ok([{ id: 'c1', reason: 'fine' }]);
    expect(validateRecommendationAnswer('```json\n' + body + '\n```', ids)?.picks).toHaveLength(1);
    expect(
      validateRecommendationAnswer('Here you go: ' + body + ' Enjoy!', ids)?.picks,
    ).toHaveLength(1);
  });

  it.each(['', 'not json at all', '[]', '{"picks":"c1"}', '{"other":[]}', 'null'])(
    'treats %j as unusable',
    (text) => {
      expect(validateRecommendationAnswer(text, ids)).toBeUndefined();
    },
  );
});
