# cuefix

**Subtitle timing, checked and fixed.**

[![cuefix](docs/screenshot.png)](https://eslam-tohamy2026.github.io/cuefix/)

- **Live demo:** https://eslam-tohamy2026.github.io/cuefix/ (add `#demo` to grade a broken sample file)
- **Offline by design:** one HTML page, no network calls (`connect-src 'none'`), no fonts, no analytics, no dependencies
- **Also a CLI:** zero-dependency Node, same rules, same fixes

Subtitles fail in boring, expensive ways: a line flashes for 300 ms, two cues overlap, a sentence is 90 characters on one line, a file is 8 seconds out of sync with the cut. cuefix reads SRT, VTT and ASS, scores every cue against the rules broadcasters actually use, and repairs what can be repaired without changing a word.

## What it checks

| Rule | Default | Why it matters |
| --- | --- | --- |
| Reading speed | 20 characters/second | Faster than that and nobody finishes the line |
| Minimum duration | 833 ms | Shorter cues flash and get missed |
| Maximum duration | 7 s | Long cues drift out of sync with the action |
| Characters per line | 42 | Wider lines get cut off or shrink on phones |
| Lines per cue | 2 | Three lines cover the picture |
| Overlaps | 0 ms | Two cues on screen at once is a bug, not a style |
| Gaps | 80 ms | Back-to-back cues read as one block |
| Order, empty cues, duplicates, ALL CAPS | - | Housekeeping that breaks players and QC tools |

Presets: **Netflix-style**, **broadcast**, **web/YouTube**, **kids**. Every threshold is editable.

## What it fixes

Only the safe repairs, and it lists each one:

- sorts cues by start time and renumbers them
- trims an overlapping cue's end so the next one can start
- extends a too-short cue into the free space after it
- caps a cue that stays on screen too long
- rewraps long text at word boundaries, keeping every word (Arabic included)
- drops empty cues
- shifts the whole file by any number of milliseconds

It never deletes words, never merges cues and never guesses a new timecode out of nothing. If a line is still too fast after fixing, it stays flagged.

## Formats

Reads and writes **SRT**, **WebVTT** and **ASS/SSA**. Convert by exporting in another format. ASS output carries a clean standard style block; override tags are stripped on import (documented, and the reason is simple: the tool edits timing and wrapping, not styling).

## The CLI

```bash
node cli.js subtitles.srt                       # report only
node cli.js subtitles.srt --fix --out fixed.srt # repair and write
node cli.js subs.vtt --format srt --out subs.srt
node cli.js subs.srt --shift -1200 --fix --out synced.srt
node cli.js subs.srt --json --fail-on warn      # CI gate
cat subs.srt | node cli.js - --json
```

| Flag | Meaning |
| --- | --- |
| `--fix` | apply the safe repairs |
| `--out <file>` | write the result |
| `--format <srt\|vtt\|ass>` | output format (default: same as input) |
| `--shift <ms>` | move every cue, negative goes earlier |
| `--cps`, `--min-dur`, `--max-dur`, `--max-line`, `--max-lines` | override a rule |
| `--report <file.md>` | write a markdown report |
| `--json` | machine-readable output |
| `--fail-on <error\|warn\|any\|none>` | exit code 1 when the level is hit |
| `--quiet` | summary only |

Exit codes: `0` clean, `1` issues at the fail level, `2` usage error.

## Use it as a library

```js
const Cuefix = require('./app.js');
const cues = Cuefix.parse(fs.readFileSync('subs.srt', 'utf8'));
const { issues, stats } = Cuefix.analyze(cues, { maxCps: 17 });
const { cues: fixed, changes } = Cuefix.fix(cues);
fs.writeFileSync('fixed.vtt', Cuefix.serialize(fixed, 'vtt'));
```

The same module runs in the browser as `window.Cuefix`.

## Tests

```bash
node test.js
```

19 tests: parsing all three formats, round trips, every rule, the fixer's ordering and clamping, Arabic wrapping, timecode math, and the CLI end to end including exit codes and stdin.

## Limits, said plainly

- It edits timing and line breaks. It does not translate, re-time against a new cut, or detect speakers.
- ASS styling is not preserved through a round trip (the text and timing are).
- The 20 cps / 833 ms defaults are Netflix-style. BBC, EBU and YouTube all differ a little; use the presets or set your own numbers.

## License

MIT. Do what you want with it.
