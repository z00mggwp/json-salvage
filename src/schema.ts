import type { Issue } from './errors.js';

type MutablePath = (string | number)[];

export interface ValidateOptions {
  /**
   * Convert common LLM type slips: `"42"` -> 42, `"true"` -> true, `"Yes"` -> true,
   * enum values matched case-insensitively, a single value -> `[value]` for arrays.
   * Default: false.
   */
  coerce?: boolean;
}

interface Ctx {
  issues: Issue[];
  coerce: boolean;
}

const INVALID: unique symbol = Symbol('invalid');
type Result<T> = T | typeof INVALID;

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; issues: Issue[] };

/** Minimal Standard Schema v1 types (https://standardschema.dev). */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaV1.Result<Output> | Promise<StandardSchemaV1.Result<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

// eslint-disable-next-line @typescript-eslint/no-namespace
export declare namespace StandardSchemaV1 {
  type Result<Output> =
    | { readonly value: Output; readonly issues?: undefined }
    | { readonly issues: ReadonlyArray<StandardIssue> };
  interface StandardIssue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
  }
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

export abstract class Schema<T> implements StandardSchemaV1<unknown, T> {
  /** Type-only marker used by `Infer<>`. */
  declare readonly _output: T;

  /** @internal */
  abstract _run(value: unknown, path: MutablePath, ctx: Ctx): Result<T>;

  optional(): Schema<T | undefined> {
    return new OptionalSchema(this);
  }

  nullable(): Schema<T | null> {
    return new NullableSchema(this);
  }

  /** Use `value` when the field is missing (`undefined`). */
  default(value: Exclude<T, undefined>): Schema<Exclude<T, undefined>> {
    return new DefaultSchema(this, value);
  }

  /** Validates an already-parsed value. */
  safeValidate(value: unknown, options: ValidateOptions = {}): ValidationResult<T> {
    const ctx: Ctx = { issues: [], coerce: options.coerce ?? false };
    const out = this._run(value, [], ctx);
    if (out === INVALID || ctx.issues.length > 0) return { success: false, issues: ctx.issues };
    return { success: true, data: out };
  }

  get '~standard'(): StandardSchemaV1<unknown, T>['~standard'] {
    return {
      version: 1,
      vendor: 'json-salvage',
      validate: (value: unknown) => {
        const r = this.safeValidate(value);
        return r.success ? { value: r.data } : { issues: r.issues };
      },
    };
  }
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

function fail(ctx: Ctx, path: MutablePath, message: string): typeof INVALID {
  ctx.issues.push({ path: [...path], message });
  return INVALID;
}

// ---------------------------------------------------------------- primitives

export interface StringOptions {
  min?: number;
  max?: number;
  pattern?: RegExp;
}

class StringSchema extends Schema<string> {
  constructor(private readonly opts: StringOptions = {}) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<string> {
    let s = v;
    if (typeof s !== 'string' && ctx.coerce && (typeof s === 'number' || typeof s === 'boolean')) s = String(s);
    if (typeof s !== 'string') return fail(ctx, path, `expected string, received ${describe(v)}`);
    const { min, max, pattern } = this.opts;
    if (min !== undefined && s.length < min) return fail(ctx, path, `expected at least ${min} characters, received ${s.length}`);
    if (max !== undefined && s.length > max) return fail(ctx, path, `expected at most ${max} characters, received ${s.length}`);
    if (pattern && !pattern.test(s)) return fail(ctx, path, `expected string matching ${String(pattern)}`);
    return s;
  }
}

export interface NumberOptions {
  int?: boolean;
  min?: number;
  max?: number;
}

class NumberSchema extends Schema<number> {
  constructor(private readonly opts: NumberOptions = {}) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<number> {
    let n = v;
    if (typeof n === 'string' && ctx.coerce && n.trim() !== '') {
      const c = Number(n.trim().replace(/_/g, ''));
      if (Number.isFinite(c)) n = c;
    }
    if (typeof n !== 'number' || !Number.isFinite(n)) return fail(ctx, path, `expected number, received ${describe(v)}`);
    const { int, min, max } = this.opts;
    if (int && !Number.isInteger(n)) return fail(ctx, path, `expected integer, received ${n}`);
    if (min !== undefined && n < min) return fail(ctx, path, `expected number >= ${min}, received ${n}`);
    if (max !== undefined && n > max) return fail(ctx, path, `expected number <= ${max}, received ${n}`);
    return n;
  }
}

const TRUE_STRINGS = new Set(['true', 'yes', 'y', '1', 'on']);
const FALSE_STRINGS = new Set(['false', 'no', 'n', '0', 'off']);

class BooleanSchema extends Schema<boolean> {
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<boolean> {
    if (typeof v === 'boolean') return v;
    if (ctx.coerce) {
      if (typeof v === 'string') {
        const k = v.trim().toLowerCase();
        if (TRUE_STRINGS.has(k)) return true;
        if (FALSE_STRINGS.has(k)) return false;
      }
      if (v === 1) return true;
      if (v === 0) return false;
    }
    return fail(ctx, path, `expected boolean, received ${describe(v)}`);
  }
}

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:T((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/;

function parseIsoDate(text: string): Date | undefined {
  const match = ISO_DATE.exec(text);
  if (!match) return undefined;
  const [, day, time, seconds = '00', fraction = '', zone = 'Z'] = match;
  // Check the calendar day before applying the offset: Date can roll February 30 into March.
  const midnight = new Date(day!);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return undefined;
  if (!time) return midnight;
  const ms = fraction.slice(0, 3).padEnd(3, '0');
  return new Date(`${day}T${time}:${seconds}.${ms}${zone}`);
}

class DateSchema extends Schema<Date> {
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<Date> {
    const date = v instanceof Date ? v : typeof v === 'string' ? parseIsoDate(v) : undefined;
    if (date && Number.isFinite(date.getTime())) return date;
    const received = typeof v === 'string' ? JSON.stringify(v) : v instanceof Date ? '"Invalid Date"' : describe(v);
    return fail(ctx, path, `expected ISO date string, received ${received}`);
  }
}

type LiteralValue = string | number | boolean | null;

class LiteralSchema<T extends LiteralValue> extends Schema<T> {
  constructor(private readonly expected: T) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T> {
    if (v === this.expected) return this.expected;
    return fail(ctx, path, `expected ${JSON.stringify(this.expected)}, received ${JSON.stringify(v) ?? describe(v)}`);
  }
}

class EnumSchema<T extends string> extends Schema<T> {
  constructor(private readonly values: readonly T[]) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T> {
    if (typeof v === 'string') {
      if ((this.values as readonly string[]).includes(v)) return v as T;
      if (ctx.coerce) {
        const k = v.trim().toLowerCase();
        const hit = this.values.find((x) => x.toLowerCase() === k);
        if (hit !== undefined) return hit;
      }
    }
    const list = this.values.map((x) => JSON.stringify(x)).join(' | ');
    return fail(ctx, path, `expected one of ${list}, received ${JSON.stringify(v) ?? describe(v)}`);
  }
}

class UnknownSchema extends Schema<unknown> {
  _run(v: unknown): Result<unknown> {
    return v;
  }
}

// ---------------------------------------------------------------- wrappers

class OptionalSchema<T> extends Schema<T | undefined> {
  constructor(readonly inner: Schema<T>) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T | undefined> {
    return v === undefined ? undefined : this.inner._run(v, path, ctx);
  }
}

class NullableSchema<T> extends Schema<T | null> {
  constructor(private readonly inner: Schema<T>) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T | null> {
    return v === null ? null : this.inner._run(v, path, ctx);
  }
}

class DefaultSchema<T> extends Schema<Exclude<T, undefined>> {
  constructor(
    private readonly inner: Schema<T>,
    private readonly fallback: Exclude<T, undefined>,
  ) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<Exclude<T, undefined>> {
    if (v === undefined) return this.fallback;
    return this.inner._run(v, path, ctx) as Result<Exclude<T, undefined>>;
  }
}

// ---------------------------------------------------------------- composites

export interface ArrayOptions {
  min?: number;
  max?: number;
}

class ArraySchema<T> extends Schema<T[]> {
  constructor(
    private readonly item: Schema<T>,
    private readonly opts: ArrayOptions = {},
  ) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T[]> {
    let arr = v;
    if (!Array.isArray(arr) && ctx.coerce && arr !== undefined && arr !== null) arr = [arr];
    if (!Array.isArray(arr)) return fail(ctx, path, `expected array, received ${describe(v)}`);
    const { min, max } = this.opts;
    if (min !== undefined && arr.length < min) return fail(ctx, path, `expected at least ${min} items, received ${arr.length}`);
    if (max !== undefined && arr.length > max) return fail(ctx, path, `expected at most ${max} items, received ${arr.length}`);
    const out: T[] = [];
    let ok = true;
    for (let i = 0; i < arr.length; i++) {
      path.push(i);
      const r = this.item._run(arr[i], path, ctx);
      path.pop();
      if (r === INVALID) ok = false;
      else out.push(r);
    }
    return ok ? out : INVALID;
  }
}

type Shape = Record<string, Schema<unknown>>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: undefined extends Infer<S[K]> ? K : never;
}[keyof S];
export type ObjectOutput<S extends Shape> = Simplify<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> }
>;

export interface ObjectOptions {
  /**
   * What to do with keys that are not in the shape.
   * `strip` (default) removes them, `passthrough` keeps them, `strict` reports them as issues.
   */
  unknownKeys?: 'strip' | 'passthrough' | 'strict';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

class ObjectSchema<S extends Shape> extends Schema<ObjectOutput<S>> {
  constructor(
    readonly shape: S,
    private readonly opts: ObjectOptions = {},
  ) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<ObjectOutput<S>> {
    if (!isPlainObject(v)) return fail(ctx, path, `expected object, received ${describe(v)}`);
    const out: Record<string, unknown> = {};
    let ok = true;
    for (const key of Object.keys(this.shape)) {
      const has = Object.prototype.hasOwnProperty.call(v, key);
      path.push(key);
      const r = this.shape[key]!._run(has ? v[key] : undefined, path, ctx);
      path.pop();
      if (r === INVALID) {
        if (!has && ctx.issues.length > 0) {
          const last = ctx.issues[ctx.issues.length - 1]!;
          if (last.message.startsWith('expected') && last.message.endsWith('received undefined')) {
            last.message = 'required field is missing';
          }
        }
        ok = false;
      } else if (r !== undefined || has) {
        setOwn(out, key, r);
      }
    }
    const mode = this.opts.unknownKeys ?? 'strip';
    if (mode !== 'strip') {
      for (const key of Object.keys(v)) {
        if (Object.prototype.hasOwnProperty.call(this.shape, key)) continue;
        if (mode === 'passthrough') setOwn(out, key, v[key]);
        else {
          fail(ctx, [...path, key], 'unexpected field');
          ok = false;
        }
      }
    }
    return ok ? (out as ObjectOutput<S>) : INVALID;
  }
}

class RecordSchema<T> extends Schema<Record<string, T>> {
  constructor(private readonly value: Schema<T>) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<Record<string, T>> {
    if (!isPlainObject(v)) return fail(ctx, path, `expected object, received ${describe(v)}`);
    const out: Record<string, T> = {};
    let ok = true;
    for (const key of Object.keys(v)) {
      path.push(key);
      const r = this.value._run(v[key], path, ctx);
      path.pop();
      if (r === INVALID) ok = false;
      else setOwn(out, key, r);
    }
    return ok ? out : INVALID;
  }
}

class UnionSchema<T> extends Schema<T> {
  constructor(private readonly options: readonly Schema<T>[]) {
    super();
  }
  _run(v: unknown, path: MutablePath, ctx: Ctx): Result<T> {
    const collected: Issue[][] = [];
    // First pass without coercion so exact matches win, then with coercion if enabled.
    const passes = ctx.coerce ? [false, true] : [false];
    for (const coerce of passes) {
      for (const opt of this.options) {
        const sub: Ctx = { issues: [], coerce };
        const r = opt._run(v, path, sub);
        if (r !== INVALID && sub.issues.length === 0) return r;
        if (!coerce) collected.push(sub.issues);
      }
    }
    const reasons = collected.map((iss) => iss[0]?.message ?? 'invalid').join('; ');
    return fail(ctx, path, `did not match any allowed type (${reasons})`);
  }
}

// ---------------------------------------------------------------- builders

type SchemaTuple = readonly [Schema<unknown>, ...Schema<unknown>[]];

export const s = {
  string: (opts?: StringOptions): Schema<string> => new StringSchema(opts),
  number: (opts?: NumberOptions): Schema<number> => new NumberSchema(opts),
  integer: (opts?: Omit<NumberOptions, 'int'>): Schema<number> => new NumberSchema({ ...opts, int: true }),
  boolean: (): Schema<boolean> => new BooleanSchema(),
  date: (): Schema<Date> => new DateSchema(),
  literal: <T extends LiteralValue>(value: T): Schema<T> => new LiteralSchema(value),
  enum: <const T extends readonly [string, ...string[]]>(values: T): Schema<T[number]> => new EnumSchema(values),
  array: <T>(item: Schema<T>, opts?: ArrayOptions): Schema<T[]> => new ArraySchema(item, opts),
  object: <S extends Shape>(shape: S, opts?: ObjectOptions): Schema<ObjectOutput<S>> => new ObjectSchema(shape, opts),
  record: <T>(value: Schema<T>): Schema<Record<string, T>> => new RecordSchema(value),
  union: <const T extends SchemaTuple>(options: T): Schema<Infer<T[number]>> =>
    new UnionSchema(options as unknown as readonly Schema<Infer<T[number]>>[]),
  unknown: (): Schema<unknown> => new UnknownSchema(),
};
