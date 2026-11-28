# Changelog

## 2.0.0 — 2026-11-28

A correctness release: several v1 behaviours silently lost or misread data, and the CLI accepted bad input without complaint. Those are fixed, and the tool now grades every file.

### Fixed

- **Cues with a negative timecode no longer vanish.** They are parsed, flagged as an error, and clamped to zero by `--fix`.
- **Cues without a blank line between them now parse.** v1 merged them into one cue and mangled the text.
- **A block with an unreadable timecode is reported, not dropped.** `parseDetailed()` returns it in `errors`; the CLI prints it, counts it for `--fail-on`, and the web app shows it in the issue list.
- **Markup no longer counts as words.** `<i>`, `<v Sam>` and other tags are excluded from reading speed, line length and character counts, so tagged cues stop getting false "too fast" errors.
- **VTT cue ids survive a round trip.** v1 dropped them on export.
- **ASS output defines every style the cues use.** v1 referenced styles (such as `Top`) that its own header never defined.
- **The fixer never shortens a cue on its own.** v1 could trim a short cue's end while trying to extend it when the next cue left no room; the cue now stays untouched and stays flagged.
- **CLI duration display.** The summary used to read `00:27,00 of speech`; it now reads `00:27`.
- **Piping CLI output to `head` no longer crashes** with an EPIPE stack trace.
- **Timeline map in the web app** now positions cues against the real span of the file.

### Added

- **Quality score (0–100) and grade (A–F)** for every file, in the web app, the CLI summary, `--json` output and the markdown report. An error costs 8, a warning 3, a note 1.
- **Gap repair.** The fixer widens a gap smaller than the minimum — stretching the earlier cue into free space, or trimming it back when it runs too close — and says which one it did. If neither is possible, the cue stays flagged.
- **Whitespace rule and fix.** Leading, trailing and double spaces are flagged and cleaned up.
- **Balanced wrapping.** A two-line result is rebalanced so the second line is not a single runt word.
- **CLI presets** (`--preset netflix|broadcast|web|kids`), **`--min-gap` and `--max-chars` overrides**, and **multiple input files** in one run (`--json` returns an array).
- **Strict CLI validation.** Unknown flags, bad `--format` / `--fail-on` / `--preset` values and non-numeric numbers now fail with exit code 2 and a plain message instead of being silently ignored.
- **`package.json`** (name, version, `bin`, `npm test`), **`Cuefix.parseDetailed()`**, **`Cuefix.PRESETS`** shared by the web app and the CLI, and **`Cuefix.formatDuration()`**.
- **New screenshots** of the web app before and after fixing the broken sample, and a `#demo-fixed` link that opens the fixed view directly.

### Changed

- Version is 2.0.0 because v1 behaviours change in ways that affect scripts: invalid CLI input that used to pass silently now exits 2, and files that used to parse cleanly can now report parse errors and different issue counts.
- Tests grew from 19 to 35, covering the new parser, the new rules, the fixer edge cases and the stricter CLI.

## 1.0.0 — 2026-11-28

- Initial release: SRT/VTT/ASS parsing and conversion, 14 QA rules, safe fixer, offline web app with drag-and-drop and timeline map, zero-dependency CLI with `--fix`, `--shift`, `--json` and `--fail-on`, markdown reports, 19 tests.
