'use strict';
var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var cp = require('child_process');
var C = require('./app.js');

var SRT = [
  '1',
  '00:00:01,000 --> 00:00:04,000',
  'Hello there.',
  '',
  '2',
  '00:00:03,500 --> 00:00:06,000',
  'This overlaps the first cue.',
  ''
].join('\n');

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('parses SRT', function () {
  var cues = C.parse(SRT);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1000);
  assert.equal(cues[0].end, 4000);
  assert.equal(cues[0].text, 'Hello there.');
  assert.equal(cues[1].start, 3500);
});

test('parses VTT with ids, settings and NOTE blocks', function () {
  var vtt = 'WEBVTT\n\nNOTE a comment\n\ncue-1\n00:01.000 --> 00:03.500 line:0 position:50%\nHi\n\n00:00:04.000 --> 00:00:05.000\n<v Sam>Bye</v>\n';
  var cues = C.parse(vtt, 'vtt');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].id, 'cue-1');
  assert.equal(cues[0].start, 1000);
  assert.equal(cues[0].end, 3500);
  assert.equal(cues[1].text, '<v Sam>Bye</v>');
});

test('parses ASS dialogue and strips override tags', function () {
  var ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.00,0:00:04.50,Default,,0,0,0,,{\\i1}Hello,{\\i0} world\\Nsecond line\n';
  var cues = C.parse(ass);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 2000);
  assert.equal(cues[0].end, 4500);
  assert.equal(cues[0].text, 'Hello, world\nsecond line');
});

test('serializes SRT, VTT and ASS', function () {
  var cues = C.parse(SRT);
  var srt = C.serialize(cues, 'srt');
  assert.ok(/^1\n00:00:01,000 --> 00:00:04,000\nHello there\./.test(srt));
  var vtt = C.serialize(cues, 'vtt');
  assert.ok(vtt.indexOf('WEBVTT') === 0);
  assert.ok(vtt.indexOf('00:00:01.000 --> 00:00:04.000') !== -1);
  var ass = C.serialize(cues, 'ass');
  assert.ok(ass.indexOf('[Events]') !== -1);
  assert.ok(ass.indexOf('Dialogue: 0,0:00:01.00,0:00:04.00,Default') !== -1);
});

test('round trips SRT through parse and serialize', function () {
  var cues = C.parse(SRT);
  var again = C.parse(C.serialize(cues, 'srt'));
  assert.deepEqual(again.map(function (c) { return [c.start, c.end, c.text]; }), cues.map(function (c) { return [c.start, c.end, c.text]; }));
});

test('flags overlap, reading speed, long lines and short cues', function () {
  var cues = C.parse([
    '1', '00:00:01,000 --> 00:00:02,000', 'This line is definitely far too long to read in one second flat', '',
    '2', '00:00:01,800 --> 00:00:02,100', 'Fast', ''
  ].join('\n'));
  var r = C.analyze(cues);
  var rules = r.issues.map(function (i) { return i.rule; });
  assert.ok(rules.indexOf('overlap') !== -1, 'overlap');
  assert.ok(rules.indexOf('reading-speed') !== -1, 'reading speed');
  assert.ok(rules.indexOf('line-too-long') !== -1, 'line length');
  assert.ok(rules.indexOf('too-short') !== -1, 'too short');
  assert.ok(r.stats.errors >= 2);
});

test('clean subtitles produce no errors', function () {
  var cues = C.parse('1\n00:00:01,000 --> 00:00:04,000\nA short clean line.\n');
  var r = C.analyze(cues);
  assert.equal(r.stats.errors, 0);
  assert.equal(r.stats.warnings, 0);
});

test('fix sorts, trims overlaps and renumbers', function () {
  var cues = C.parse([
    '1', '00:00:05,000 --> 00:00:08,000', 'Second in time, first in file.', '',
    '2', '00:00:01,000 --> 00:00:04,500', 'First in time.', ''
  ].join('\n'));
  var fixed = C.fix(cues);
  assert.equal(fixed.cues[0].start, 1000);
  assert.equal(fixed.cues[0].index, 1);
  assert.ok(fixed.changes.length >= 1);
});

test('fix trims an overlap so the earlier cue ends before the next starts', function () {
  var cues = C.parse(SRT);
  var fixed = C.fix(cues);
  assert.ok(fixed.cues[0].end <= fixed.cues[1].start - 10);
  var r = C.analyze(fixed.cues);
  assert.equal(r.issues.filter(function (i) { return i.rule === 'overlap'; }).length, 0);
});

test('fix extends very short cues when there is room', function () {
  var cues = C.parse('1\n00:00:01,000 --> 00:00:01,200\nHi\n\n2\n00:00:05,000 --> 00:00:07,000\nBye\n');
  var fixed = C.fix(cues);
  assert.ok(fixed.cues[0].end - fixed.cues[0].start >= C.DEFAULTS.minDur);
});

test('wrapText respects the character limit and keeps every word', function () {
  var text = 'The quick brown fox jumps over the lazy dog and keeps running through the field';
  var lines = C.wrapText(text, 20, 3);
  lines.forEach(function (l) { assert.ok(l.length <= 20, l); });
  assert.equal(lines.join(' '), text);
});

test('wrapText keeps Arabic words intact', function () {
  var text = 'أهلاً بيك في البيت الجديد النهاردة هنتكلم عن حاجة مهمة جداً';
  var lines = C.wrapText(text, 20, 3);
  lines.forEach(function (l) { assert.ok(l.length <= 20, l); });
  assert.equal(lines.join(' '), text);
});

test('shift moves every cue and clamps at zero', function () {
  var cues = C.parse(SRT);
  var moved = C.shift(cues, -2000);
  assert.equal(moved[0].start, 0);
  assert.equal(moved[1].start, 1500);
});

test('parseTime and formatTime agree', function () {
  assert.equal(C.parseTime('01:02:03,456'), 3723456);
  assert.equal(C.parseTime('0:00:01.20'), 1200);
  assert.equal(C.parseTime('00:01.500'), 1500);
  assert.equal(C.formatTime(3723456, 'srt'), '01:02:03,456');
  assert.equal(C.formatTime(3723456, 'vtt'), '01:02:03.456');
  assert.equal(C.formatTime(3723456, 'ass'), '1:02:03.45');
});

test('detectFormat tells the three formats apart', function () {
  assert.equal(C.detectFormat('WEBVTT\n\n00:01.000 --> 00:02.000\nx'), 'vtt');
  assert.equal(C.detectFormat('[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'), 'ass');
  assert.equal(C.detectFormat(SRT), 'srt');
});

test('CLI reports issues as JSON and sets the exit code', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuefix-'));
  var file = path.join(dir, 'in.srt');
  fs.writeFileSync(file, SRT);
  var out = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file, '--json', '--fail-on', 'none'], { encoding: 'utf8' });
  var data = JSON.parse(out);
  assert.equal(data.cues, 2);
  assert.ok(data.issues.length > 0);
  var status = 0;
  try {
    cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file, '--fail-on', 'error'], { stdio: 'pipe' });
  } catch (e) { status = e.status; }
  assert.equal(status, 1);
});

test('CLI fixes a file and writes valid output', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuefix-'));
  var file = path.join(dir, 'in.srt');
  var outFile = path.join(dir, 'out.vtt');
  fs.writeFileSync(file, SRT);
  cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file, '--fix', '--format', 'vtt', '--out', outFile], { stdio: 'pipe' });
  var text = fs.readFileSync(outFile, 'utf8');
  assert.ok(text.indexOf('WEBVTT') === 0);
  var cues = C.parse(text, 'vtt');
  assert.equal(cues.length, 2);
  assert.ok(cues[0].end <= cues[1].start);
});

test('CLI reads stdin', function () {
  var out = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), '-', '--json', '--fail-on', 'none'], { input: SRT, encoding: 'utf8' });
  assert.equal(JSON.parse(out).cues, 2);
});

test('markdown report mentions the issues', function () {
  var cues = C.parse(SRT);
  var r = C.analyze(cues);
  var md = C.toReportMarkdown(cues, r, C.DEFAULTS);
  assert.ok(md.indexOf('# cuefix report') === 0);
  assert.ok(md.indexOf('overlap') !== -1);
});

test('parseTime reads negative timecodes instead of dropping them', function () {
  assert.equal(C.parseTime('-00:00:01,500'), -1500);
  var cues = C.parse('1\n-00:00:01,000 --> 00:00:02,000\nNegative start\n');
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, -1000);
  var r = C.analyze(cues);
  assert.ok(r.issues.some(function (i) { return i.rule === 'negative'; }), 'negative flagged');
  var fixed = C.fix(cues);
  assert.equal(fixed.cues[0].start, 0);
});

test('parses cues that run together without blank lines', function () {
  var cues = C.parse('1\n00:00:01,000 --> 00:00:02,000\nFirst cue\n2\n00:00:03,000 --> 00:00:04,000\nSecond cue\n');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'First cue');
  assert.equal(cues[1].text, 'Second cue');
  assert.equal(cues[1].start, 3000);
});

test('parseDetailed reports a bad timecode instead of dropping the block', function () {
  var d = C.parseDetailed('1\n00:00:01,000 --> sometime later\nBad times\n\n2\n00:00:05,000 --> 00:00:06,000\nGood cue\n');
  assert.equal(d.cues.length, 1);
  assert.equal(d.errors.length, 1);
  assert.equal(d.errors[0].line, 2);
});

test('markup tags do not count towards reading speed or line length', function () {
  var cues = C.parse('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<i>Italic line with markup tags inside it</i>\n', 'vtt');
  assert.equal(C.countChars(cues[0].text), 38);
  var r = C.analyze(cues);
  assert.ok(!r.issues.some(function (i) { return i.rule === 'reading-speed'; }), 'no false fast flag');
  assert.ok(!r.issues.some(function (i) { return i.rule === 'line-too-long'; }), 'no false long-line flag');
  assert.equal(C.stripMarkup('<v Sam>Hi</v>'), 'Hi');
});

test('VTT cue ids survive a round trip', function () {
  var cues = C.parse('WEBVTT\n\nmy-cue-id\n00:00:01.000 --> 00:00:03.000\nHello id\n', 'vtt');
  assert.equal(cues[0].id, 'my-cue-id');
  var out = C.serialize(cues, 'vtt');
  assert.ok(out.indexOf('my-cue-id\n00:00:01.000') !== -1);
  assert.equal(C.parse(out, 'vtt')[0].id, 'my-cue-id');
});

test('ASS output defines every style the cues use', function () {
  var ass = '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Top,,0,0,0,,Styled line\nDialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Plain line\n';
  var cues = C.parse(ass);
  var out = C.serialize(cues, 'ass');
  assert.ok(out.indexOf('Style: Top,') !== -1, 'Top style defined');
  assert.ok(out.indexOf('Style: Default,') !== -1, 'Default style defined');
  assert.equal(C.parse(out).length, 2);
});

test('whitespace is flagged and cleaned by fix', function () {
  var cues = C.parse('1\n00:00:01,000 --> 00:00:04,000\n  Padded line  with  double spaces  \n');
  var r = C.analyze(cues);
  assert.ok(r.issues.some(function (i) { return i.rule === 'whitespace'; }), 'whitespace flagged');
  var fixed = C.fix(cues);
  assert.equal(fixed.cues[0].text, 'Padded line with double spaces');
  assert.equal(C.analyze(fixed.cues).issues.filter(function (i) { return i.rule === 'whitespace'; }).length, 0);
});

test('fix widens a too-small gap when there is room', function () {
  var cues = C.parse('1\n00:00:01,000 --> 00:00:03,000\nFirst\n\n2\n00:00:03,020 --> 00:00:05,000\nSecond\n');
  var fixed = C.fix(cues);
  assert.ok(fixed.cues[1].start - fixed.cues[0].end >= C.DEFAULTS.minGap);
  assert.ok(fixed.changes.some(function (c) { return /gap/.test(c); }), 'gap change recorded');
});

test('fix never shortens a cue just because the gap is small', function () {
  var cues = C.parse('1\n00:00:16,500 --> 00:00:17,000\nShort one\n\n2\n00:00:17,000 --> 00:00:18,000\nNext cue\n');
  var fixed = C.fix(cues);
  assert.equal(fixed.cues[0].end, 17000, 'end untouched: no room to extend, nothing to trim');
});

test('analyze scores the file and grades it A to F', function () {
  var clean = C.analyze(C.parse('1\n00:00:01,000 --> 00:00:04,000\nA short clean line.\n'));
  assert.equal(clean.stats.score, 100);
  assert.equal(clean.stats.grade, 'A');
  var bad = C.analyze(C.parse(SRT));
  assert.ok(bad.stats.score < 100 && bad.stats.score >= 0);
  assert.ok(['B', 'C', 'D', 'F'].indexOf(bad.stats.grade) !== -1);
  assert.equal(C.formatDuration(27000), '00:27');
  assert.equal(C.formatDuration(3723000), '1:02:03');
});

test('presets are shared and sane', function () {
  assert.equal(C.PRESETS.netflix.maxCps, 20);
  assert.equal(C.PRESETS.broadcast.maxLine, 37);
  assert.equal(C.PRESETS.kids.maxCps, 17);
  assert.equal(C.PRESETS.web.maxLine, 45);
  assert.equal(C.VERSION, '2.0.0');
});

test('wrapText balances a two-line result instead of leaving a runt', function () {
  var lines = C.wrapText('Hello world this is a test', 20, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].length >= 6, 'second line is not a runt: ' + lines[1]);
  assert.equal(lines.join(' '), 'Hello world this is a test');
});

test('shift keeps end at or after start', function () {
  var cues = C.parse('1\n00:00:00,100 --> 00:00:00,300\nEarly\n');
  var moved = C.shift(cues, -500);
  assert.equal(moved[0].start, 0);
  assert.ok(moved[0].end >= moved[0].start);
});

test('CLI rejects bad values with exit code 2', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuefix-'));
  var file = path.join(dir, 'in.srt');
  fs.writeFileSync(file, SRT);
  [['--format', 'xyz'], ['--fail-on', 'bogus'], ['--preset', 'bogus'], ['--cps', 'abc'], ['--nonsense']].forEach(function (args) {
    var status = 0;
    try {
      cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file].concat(args), { stdio: 'pipe' });
    } catch (e) { status = e.status; }
    assert.equal(status, 2, args.join(' '));
  });
});

test('CLI checks several files and presets in one run', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuefix-'));
  var a = path.join(dir, 'a.srt');
  var b = path.join(dir, 'b.srt');
  fs.writeFileSync(a, SRT);
  fs.writeFileSync(b, '1\n00:00:01,000 --> 00:00:04,000\nClean line.\n');
  var out = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), a, b, '--json', '--fail-on', 'none'], { encoding: 'utf8' });
  var data = JSON.parse(out);
  assert.ok(Array.isArray(data) && data.length === 2, 'two results');
  assert.equal(data[1].stats.grade, 'A');
  assert.equal(data[1].stats.score, 100);
  var kids = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), b, '--preset', 'kids', '--json', '--fail-on', 'none'], { encoding: 'utf8' });
  assert.equal(JSON.parse(kids).stats.grade, 'A');
});

test('CLI reports parse errors and counts them for --fail-on', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuefix-'));
  var file = path.join(dir, 'bad.srt');
  fs.writeFileSync(file, '1\n00:00:01,000 --> sometime later\nBad times\n\n2\n00:00:05,000 --> 00:00:06,000\nGood cue\n');
  var out = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file, '--json', '--fail-on', 'none'], { encoding: 'utf8' });
  var data = JSON.parse(out);
  assert.equal(data.cues, 1);
  assert.equal(data.parseErrors.length, 1);
  var status = 0;
  try {
    cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), file, '--fail-on', 'error'], { stdio: 'pipe' });
  } catch (e) { status = e.status; }
  assert.equal(status, 1);
});

var failed = 0;
tests.forEach(function (t) {
  try { t[1](); console.log('  ok  ' + t[0]); }
  catch (e) { failed++; console.log('  FAIL ' + t[0] + '\n       ' + e.message); }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
