import { describe, expect, expectTypeOf, it } from 'vitest';
import { type Infer, parse, s } from '../src/index.js';

const ok = <T>(r: { success: boolean; data?: T }) => {
  expect(r.success).toBe(true);
  return r.data as T;
};
const issues = (r: { success: boolean; issues?: { path: readonly (string | number)[]; message: string }[] }) => {
  expect(r.success).toBe(false);
  return r.issues!;
};

describe('primitives', () => {
  it('string constraints', () => {
    const S = s.string({ min: 2, max: 4, pattern: /^[a-z]+$/ });
    expect(ok(S.safeValidate('abc'))).toBe('abc');
    expect(issues(S.safeValidate('a'))[0]!.message).toMatch(/at least 2/);
    expect(issues(S.safeValidate('abcde'))[0]!.message).toMatch(/at most 4/);
    expect(issues(S.safeValidate('AB'))[0]!.message).toMatch(/matching/);
  });

  it('number constraints', () => {
    expect(issues(s.number({ min: 1 }).safeValidate(0))[0]!.message).toBe('expected number >= 1, received 0');
    expect(issues(s.number({ max: 1 }).safeValidate(2))[0]!.message).toBe('expected number <= 1, received 2');
    expect(issues(s.integer().safeValidate(1.5))[0]!.message).toBe('expected integer, received 1.5');
    expect(s.number().safeValidate(NaN).success).toBe(false);
  });

  it('literal', () => {
    expect(ok(s.literal('x').safeValidate('x'))).toBe('x');
    expect(ok(s.literal(null).safeValidate(null))).toBe(null);
    expect(s.literal(1).safeValidate(2).success).toBe(false);
  });

  it('unknown accepts anything', () => {
    expect(ok(s.unknown().safeValidate({ a: 1 }))).toEqual({ a: 1 });
  });
});

describe('s.date()', () => {
  it('infers Date and parses ISO dates in objects without coercion', () => {
    const Event = s.object({ at: s.date() });
    expectTypeOf<Infer<typeof Event>>().toEqualTypeOf<{ at: Date }>();
    const event = parse('{"at":"2000-02-29"}', Event);
    expect(event.at.toISOString()).toBe('2000-02-29T00:00:00.000Z');
  });

  it.each([
    ['2024-02-29T23:59', '2024-02-29T23:59:00.000Z'],
    ['2024-02-29T23:59:59.1Z', '2024-02-29T23:59:59.100Z'],
    ['2024-02-29T23:59:59.1239Z', '2024-02-29T23:59:59.123Z'],
    ['2024-03-01T00:15:00+01:30', '2024-02-29T22:45:00.000Z'],
    ['2024-02-29T21:00:00.123-04:00', '2024-03-01T01:00:00.123Z'],
  ])('normalizes %s to UTC', (input, expected) => {
    expect(ok(s.date().safeValidate(input)).toISOString()).toBe(expected);
  });

  it('accepts valid Date objects but not invalid dates or numeric timestamps', () => {
    const epoch = new Date(0);
    expect(ok(s.date().safeValidate(epoch))).toEqual(epoch);
    for (const input of [new Date(NaN), 0, null, true, {}, []]) {
      expect(s.date().safeValidate(input, { coerce: true }).success).toBe(false);
    }
  });

  it.each([
    '02/28/2024', '1900-02-29', '2024-04-31T12:00Z', '2024-13-01',
    '2024-01-01T24:00Z', '2024-01-01T12:60Z', '2024-01-01T12:00:60Z',
    '2024-01-01T12:00+24:00', '2024-01-01T12:00-03:60',
  ])('reports the original value and path for %s', (input) => {
    const S = s.object({ dates: s.array(s.date()) });
    expect(issues(S.safeValidate({ dates: ['2024-01-01', input] }))).toEqual([
      { path: ['dates', 1], message: `expected ISO date string, received "${input}"` },
    ]);
  });
});

describe('objects', () => {
  const O = s.object({ a: s.number(), b: s.string().optional() });

  it('strips unknown keys by default', () => {
    expect(ok(O.safeValidate({ a: 1, z: 2 }))).toEqual({ a: 1 });
  });

  it('passthrough keeps unknown keys', () => {
    const P = s.object({ a: s.number() }, { unknownKeys: 'passthrough' });
    expect(ok(P.safeValidate({ a: 1, z: 2 }))).toEqual({ a: 1, z: 2 });
  });

  it('strict reports unknown keys', () => {
    const P = s.object({ a: s.number() }, { unknownKeys: 'strict' });
    expect(issues(P.safeValidate({ a: 1, z: 2 }))).toEqual([{ path: ['z'], message: 'unexpected field' }]);
  });

  it('does not add absent optional keys', () => {
    expect(Object.keys(ok(O.safeValidate({ a: 1 })) as object)).toEqual(['a']);
  });

  it('rejects arrays and null', () => {
    expect(issues(O.safeValidate([]))[0]!.message).toBe('expected object, received array');
    expect(issues(O.safeValidate(null))[0]!.message).toBe('expected object, received null');
  });

  it('collects all issues, not just the first', () => {
    const r = issues(s.object({ a: s.number(), b: s.number() }).safeValidate({ a: 'x', b: 'y' }));
    expect(r).toHaveLength(2);
  });
});

describe('arrays, records, unions', () => {
  it('array length', () => {
    expect(s.array(s.number(), { min: 1 }).safeValidate([]).success).toBe(false);
    expect(s.array(s.number(), { max: 1 }).safeValidate([1, 2]).success).toBe(false);
  });

  it('nested paths', () => {
    const S = s.object({ items: s.array(s.object({ id: s.number() })) });
    expect(issues(S.safeValidate({ items: [{ id: 1 }, { id: 'x' }] }))[0]!.path).toEqual(['items', 1, 'id']);
  });

  it('record', () => {
    const R = s.record(s.number());
    expect(ok(R.safeValidate({ a: 1, b: 2 }))).toEqual({ a: 1, b: 2 });
    expect(issues(R.safeValidate({ a: 'x' }))[0]!.path).toEqual(['a']);
  });

  it('union', () => {
    const U = s.union([s.literal('auto'), s.number()]);
    expect(ok(U.safeValidate('auto'))).toBe('auto');
    expect(ok(U.safeValidate(3))).toBe(3);
    expect(issues(U.safeValidate(true))[0]!.message).toMatch(/did not match any allowed type/);
  });

  it('discriminated-style union of objects', () => {
    const Shape = s.union([
      s.object({ kind: s.literal('circle'), r: s.number() }),
      s.object({ kind: s.literal('rect'), w: s.number(), h: s.number() }),
    ]);
    expect(ok(Shape.safeValidate({ kind: 'rect', w: 1, h: 2 }))).toEqual({ kind: 'rect', w: 1, h: 2 });
  });
});
