> **Note:** This project is no longer actively developed. The code and releases stay available.

# json-salvage

[![CI](https://github.com/z00mggwp/json-salvage/actions/workflows/ci.yml/badge.svg)](https://github.com/z00mggwp/json-salvage/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/json-salvage.svg)](https://www.npmjs.com/package/json-salvage)
[![bundle size](https://img.shields.io/bundlephobia/minzip/json-salvage)](https://bundlephobia.com/package/json-salvage)
![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

**Get typed, valid data out of LLM responses — even when the JSON is broken.**

LLMs wrap JSON in markdown, add "Sure! Here you go:", forget commas, use single quotes,
write `True`/`None`, and get cut off by `max_tokens`. `json-salvage` repairs all of that and
then validates the result against a schema, so the rest of your code gets exactly the type it expects.

- **Zero dependencies**, small (< 10 KB gzipped), works in Node ≥18, Bun, Deno, browsers and edge runtimes
- **Repair**: markdown fences, surrounding prose, single/smart/backtick quotes, unquoted keys,
  trailing/missing commas, comments, Python literals, `NaN`/`Infinity`, raw newlines and unescaped
  quotes inside strings, **truncated output**
- **Validate**: tiny built-in schema builder with full TypeScript inference, **or bring your own**
  [Standard Schema](https://standardschema.dev) (zod, valibot, arktype, effect…)
- **Clear errors** with JSON paths (`$.items[2].price: expected number, received string`) and a
  ready-made retry prompt for the model
- Safe: no `eval`, no prototype pollution, nesting-depth limit, fuzz-tested

## Install

```bash
npm install json-salvage
```

## Quick start

```ts
import { parse, repair, s } from 'json-salvage';

// 1. Just fix the JSON
repair('Sure! ```json\n{name: "Ada", tags: [\'math\',],}\n```');
// => '{"name":"Ada","tags":["math"]}'

// 2. Fix + validate + get a typed value
const Product = s.object({
  name: s.string({ min: 1 }),
  price: s.number({ min: 0 }),
  currency: s.enum(['USD', 'EUR', 'TRY']),
  tags: s.array(s.string()).default([]),
  discount: s.number().optional(),
});

const product = parse(llmText, Product);
//    ^? { name: string; price: number; currency: "USD" | "EUR" | "TRY"; tags: string[]; discount?: number }
```

## Truncated output

When a model hits its token limit you usually get something like this:

```ts
import { repairDetailed } from 'json-salvage';

const r = repairDetailed('{"items":[{"id":1},{"id":2,"name":"Wid');
r.value;     // { items: [{ id: 1 }, { id: 2, name: 'Wid' }] }
r.truncated; // true  -> you may want to ask the model to continue, or retry
r.repaired;  // true
```

To reject truncated output instead: `repair(text, { truncated: 'error' })`.

## Errors and retries

`parse()` throws a `ParseError` with a `stage` (`"repair"` or `"validate"`) and an `issues` array.
`toFeedback()` gives you a message you can send straight back to the model:

```ts
import { safeParse } from 'json-salvage';

let text = await callModel(prompt);
for (let attempt = 0; attempt < 3; attempt++) {
  const result = safeParse(text, Product);
  if (result.success) return result.data;
  text = await callModel(prompt, { followUp: result.error.toFeedback() });
}
```

```
Model output does not match schema (2 issues):
$.price: expected number, received string
$.currency: expected one of "USD" | "EUR" | "TRY", received "usd"
```

## Coercion (opt-in)

Models often return `"42"` instead of `42`, or `"Yes"` instead of `true`. Turn on `coerce` to fix those
slips safely (garbage like `"abc"` is still rejected):

```ts
parse('{"price": "19.90", "currency": "usd", "tags": "sale"}', Product, { coerce: true });
// => { price: 19.9, currency: 'USD', tags: ['sale'], ... }
```

| Schema    | Coerced from                                                |
| --------- | ----------------------------------------------------------- |
| `number`  | numeric strings (`"42"`, `" 3.5 "`, `"1_000"`)              |
| `boolean` | `"true"/"false"`, `"yes"/"no"`, `"y"/"n"`, `"on"/"off"`, `1/0` |
| `string`  | numbers and booleans                                        |
| `enum`    | case-insensitive, trimmed match                             |
| `array`   | a single non-null value becomes `[value]`                   |

## Using zod, valibot, arktype…

Any [Standard Schema](https://standardschema.dev) works — no adapter needed:

```ts
import { z } from 'zod';
import { parse } from 'json-salvage';

const User = z.object({ name: z.string(), age: z.number() });
const user = parse(llmText, User); // typed as { name: string; age: number }
```

Async schemas: use `parseAsync()`. (Coercion applies to built-in schemas only.)

## API

### `repair(text, options?) => string`

Returns a valid JSON string. Valid input is returned unchanged. Throws `RepairError` if nothing
JSON-like is found (e.g. `"Sorry, I can't help with that."`).

### `repairDetailed(text, options?) => { value, json, repaired, truncated }`

### `parse(text, schema?, options?)` / `safeParse(text, schema, options?)` / `parseAsync(text, schema, options?)`

Options:

| Option      | Default   | Description                                           |
| ----------- | --------- | ----------------------------------------------------- |
| `truncated` | `"close"` | `"close"` completes cut-off output, `"error"` throws  |
| `maxDepth`  | `512`     | Maximum nesting depth                                 |
| `coerce`    | `false`   | Fix common type slips (see above)                     |

### Schema builder `s`

```ts
s.string({ min?, max?, pattern? })
s.number({ int?, min?, max? })   s.integer({ min?, max? })
s.boolean()
s.date()                         // outputs a Date
s.literal('value')               s.enum(['a', 'b'])
s.array(item, { min?, max? })
s.object(shape, { unknownKeys?: 'strip' | 'passthrough' | 'strict' })  // default: strip
s.record(valueSchema)
s.union([a, b, ...])
s.unknown()
// modifiers
.optional()  .nullable()  .default(value)
// types
type T = Infer<typeof schema>
```

Every built-in schema is itself a Standard Schema, so it can be used by other libraries too.

### Dates

`s.date()` accepts valid `Date` objects and ISO strings without requiring `coerce`.
Use `YYYY-MM-DD` (midnight UTC) or append `THH:mm`, optional `:ss` with optional
fractional seconds, and an optional `Z` or `±HH:mm` offset. Times without an offset
use UTC. Fractional seconds are truncated to milliseconds. Invalid calendar dates,
locale-specific formats and numeric timestamps are rejected.

```ts
const start = parse('"2024-03-01T00:15:00+01:30"', s.date());
start.toISOString(); // '2024-02-29T22:45:00.000Z'
```

## What gets repaired

| Problem                         | Example input                         | Output                    |
| ------------------------------- | ------------------------------------- | ------------------------- |
| Markdown fence                  | ` ```json {"a":1} ``` `               | `{"a":1}`                 |
| Prose around JSON               | `Here you go: {"a":1} Hope it helps!` | `{"a":1}`                 |
| Single / smart quotes           | `{'a': “b”}`                          | `{"a":"b"}`               |
| Unquoted keys / values          | `{status: in progress}`               | `{"status":"in progress"}`|
| Trailing / missing commas       | `{"a":1 "b":2,}`                      | `{"a":1,"b":2}`           |
| Comments                        | `{"a":1 // note}`                     | `{"a":1}`                 |
| Python / JS literals            | `[True, None, NaN]`                   | `[true,null,null]`        |
| Unescaped quotes in strings     | `{"q":"He said "hi""}`                | `{"q":"He said \"hi\""}`  |
| Raw newlines in strings         | `{"a":"line1⏎line2"}`                 | `{"a":"line1\nline2"}`    |
| Truncated output                | `{"a":[1,2,{"b":"x`                   | `{"a":[1,2,{"b":"x"}]}`   |

## Comparison

`jsonrepair` is an excellent, more exhaustive repair library. Pick `json-salvage` when you want
repair **and** typed validation in one zero-dependency call, Standard Schema support, truncation
detection, and error messages designed to be fed back to the model.

## Contributing

Bug reports with real model outputs are the most valuable contribution. See [CONTRIBUTING.md](CONTRIBUTING.md)
and issues labelled [`good first issue`](https://github.com/z00mggwp/json-salvage/labels/good%20first%20issue).

## License

[MIT](LICENSE)
