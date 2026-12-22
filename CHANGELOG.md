# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `s.date()` to validate ISO date strings and existing `Date` objects and return a `Date`.
- Accept `#` line comments where whitespace is allowed during repair. Hashes inside strings stay intact.

## [0.1.0] - 2026-12-21

### Added

- `repair()` and `repairDetailed()`: repair markdown fences, surrounding prose, single/smart/backtick
  quotes, unquoted keys and values, trailing/missing commas, comments, Python/JS literals,
  `NaN`/`Infinity`, raw newlines and unescaped quotes in strings, and truncated output.
- `parse()`, `safeParse()`, `parseAsync()` with built-in schemas or any Standard Schema.
- Built-in schema builder `s` with TypeScript inference and opt-in coercion.
- `ParseError` with JSON-path issues and `toFeedback()` for model retries.

[Unreleased]: https://github.com/z00mggwp/json-salvage/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/z00mggwp/json-salvage/releases/tag/v0.1.0
