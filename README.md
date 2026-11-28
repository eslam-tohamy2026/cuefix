# cuefix

**Subtitle timing, checked and fixed.**

[![cuefix](docs/screenshot.png)](https://eslam-tohamy2026.github.io/cuefix/)

- **Live demo:** https://eslam-tohamy2026.github.io/cuefix/ (add `#demo` to grade a broken sample file, `#demo-fixed` to see the same file after fixing)
- **Offline by design:** one HTML page, no network calls (`connect-src 'none'`), no fonts, no analytics, no dependencies
- **Also a CLI:** zero-dependency Node, same rules, same fixes

Subtitles fail in boring, expensive ways: a line flashes for 300 ms, two cues overlap, a sentence is 90 characters on one line, a file is 8 seconds out of sync with the cut. cuefix reads SRT, VTT and ASS, scores every cue against the rules broadcasters actually use, and repairs what can be repaired without changing a word.

![cuefix grading a broken sample file](docs/screenshot.png)

The same file after one click on **Fix what is safe** — grade F 26/100 becomes grade D 62/100, and every repair is listed. The lines that are still too fast stay flagged: fixing timing cannot make 89 characters readable in 2.3 seconds, and cuefix says so instead of pretending otherwise.

![cuefix after fixing the same file](docs/screenshot-fixed.png)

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
| Order, empty cues, duplicates, extra spacing, ALL CAPS | - | Housekeeping that breaks players and QC tools |

The numbers come from the published guides: Netflix's English Timed Text Style Guide (42 characters a line, 20 cps for adult programmes, 17 for children's, 5/6 s minimum, 7 s maximum, 2-frame minimum gap) and the BBC subtitle guidelines (37 characters a line). Presets: **Netflix-style**, **broadcast**, **web/YouTube**, **kids**. Every threshold is editable, in the web app and in the CLI.

Reading speed and line length are measured on the text the viewer sees: `<i>` italics, `<v Sam>` voice tags and other markup are not counted as words. A cue that only looks too fast because of its tags is not flagged.

Every file also gets a **quality score out of 100 and a grade from A to F** (an error costs 8, a warning 3, a note 1), so a whole folder can be compared at a glance and a CI gate can fail on a grade instead of counting issues by hand.

## What it fixes

Only the safe repairs, and it lists each one:

- sorts cues by start time and renumbers them
- trims an overlapping cue's end so the next one can start
- extends a too-short cue into the free space after it
- caps a cue that stays on screen too long
- widens a gap smaller than the minimum, by stretching or trimming the earlier cue when the result still fits the rules
- rewraps long text at word boundaries, keeping every word (Arabic included), and balances two-line results so the second line is not a single runt word
- cleans up leading, trailing and double spaces
- drops empty cues
- shifts the whole file by any number of milliseconds

It never deletes words, never merges cues and never guesses a new timecode out of nothing. If a line is still too fast after fixing, it stays flagged. If a cue cannot be extended because the next cue is in the way, the fix says so ("extended to 720 ms (limited by the next cue)") instead of claiming the minimum was reached.

## Formats

Reads and writes **SRT**, **WebVTT** and **ASS/SSA**. Convert by exporting in another format. Cues that run together without a blank line between them still parse, and a block with an unreadable timecode is reported as a parse error instead of vanishing silently — a negative timecode is flagged and clamped, not dropped. VTT cue ids survive a round trip, and ASS output defines every style the cues use, so it never references a style its own header does not define. ASS override tags are stripped on import (documented, and the reason is simple: the tool edits timing and wrapping, not styling).

## The CLI

```bash
node cli.js subtitles.srt                       # report only
node cli.js subtitles.srt --fix --out fixed.srt # repair and write
node cli.js subs.vtt --format srt --out subs.srt
node cli.js subs.srt --shift -1200 --fix --out synced.srt
node cli.js subs.srt --json --fail-on warn      # CI gate
node cli.js one.srt two.vtt three.ass           # check several files at once
node cli.js subs.srt --preset kids --fix        # children's thresholds
cat subs.srt | node cli.js - --json
```

```
subtitles.srt  [srt]  7 cues, 00:17 of speech, grade D (62/100)
  reading speed: avg 18.9 cps, peak 38.4 cps
  2 errors, 7 warnings, 1 notes
  ERROR cue   1  00:00:00,800  reading-speed: 38.4 characters per second (maximum 20)
  WARN  cue   2  00:00:03,200  too-short: 720 ms on screen (minimum 833 ms)
  fixed:
    - Cue 1: trimmed end to clear the overlap with cue 2
    - Cue 2: extended to 720 ms (limited by the next cue)
```

| Flag | Meaning |
| --- | --- |
| `--fix` | apply the safe repairs |
| `--out <file>` | write the result (fixed when --fix, else converted) |
| `--format <srt\|vtt\|ass>` | output format (default: same as input) |
| `--shift <ms>` | move every cue, negative goes earlier |
| `--preset <netflix\|broadcast\|web\|kids>` | rule preset (default: netflix) |
| `--cps`, `--min-dur`, `--max-dur`, `--max-line`, `--max-lines`, `--min-gap`, `--max-chars` | override a rule |
| `--report <file.md>` | write a markdown report |
| `--json` | machine-readable output |
| `--fail-on <error\|warn\|any\|none>` | exit code 1 when the level is hit |
| `--quiet` | summary only |

Exit codes: `0` clean, `1` issues at the fail level, `2` usage error (unknown flag, bad value, unreadable file, no cues found). A typo such as `--fromat` fails loudly instead of running with the wrong settings.

## Use it as a library

```js
const Cuefix = require('./app.js');
const cues = Cuefix.parse(fs.readFileSync('subs.srt', 'utf8'));
const { issues, stats } = Cuefix.analyze(cues, { maxCps: 17 });
console.log(stats.score, stats.grade); // 88 'B'
const { cues: fixed, changes } = Cuefix.fix(cues);
fs.writeFileSync('fixed.vtt', Cuefix.serialize(fixed, 'vtt'));
```

The same module runs in the browser as `window.Cuefix`. `Cuefix.parseDetailed()` returns `{ cues, errors }` for callers that need to know about unreadable blocks; `Cuefix.PRESETS` holds the four presets both the web app and the CLI use.

## Tests

```bash
node test.js
```

35 tests: parsing all three formats (including cues without blank-line separators and unreadable timecodes), round trips, every rule, the fixer's ordering, clamping, gap widening and never-shortening rule, markup-aware counting, VTT id and ASS style preservation, Arabic wrapping, timecode math, score and grade, presets, and the CLI end to end including exit codes, stdin, multiple files and invalid flags.

## How it compares

| | cuefix | Subtitle Edit | Aegisub | Online subtitle checkers |
| --- | --- | --- | --- | --- |
| Price / install | Free, MIT; web app needs no install, CLI needs only Node | Free, open source; Windows/macOS/Linux app to install | Free, open source; desktop app to install | Free tiers; upload your file to a server |
| Formats | SRT, VTT, ASS | 300+ | Mainly ASS/SSA, plus SRT/VTT | Usually SRT/VTT only |
| QA rules (CPS, duration, lines, gaps, overlaps) | Yes, with score + grade | Yes, plus spell-check | Basic timing checks | Varies, often CPS only |
| One-click safe fixes | Yes | Yes ("Fix Common Errors") | No, manual timing | Rarely |
| Waveform / video preview | No | Yes | Yes, audio waveform | No |
| Spell-check, OCR, translation | No | Yes | No | Sometimes |
| Works offline, files stay local | Yes, always | Yes, desktop app | Yes, desktop app | No, files are uploaded |
| Batch / CI use | CLI, multiple files, `--json`, exit codes | Batch conversion | No | No |

The honest version: if you need waveform timing, spell-checking or 300 formats, Subtitle Edit is the better tool — it is the reference this project learned the rules from. cuefix is for the narrower job of checking a finished subtitle file against broadcast rules and repairing what can be repaired safely, without installing anything and without uploading the file anywhere.

## Limits, said plainly

- It edits timing and line breaks. It does not translate, re-time against a new cut, or detect speakers.
- ASS styling is not preserved through a round trip (the text and timing are).
- The 20 cps / 833 ms defaults are Netflix-style. BBC, EBU and YouTube all differ a little; use the presets or set your own numbers.
- A file with a cue that is simply too dense to read cannot be fixed by timing alone; cuefix flags it and leaves the words to you.

## License

MIT. Do what you want with it.
