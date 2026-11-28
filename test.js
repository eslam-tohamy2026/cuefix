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

var failed = 0;
tests.forEach(function (t) {
  try { t[1](); console.log('  ok  ' + t[0]); }
  catch (e) { failed++; console.log('  FAIL ' + t[0] + '\n       ' + e.message); }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
