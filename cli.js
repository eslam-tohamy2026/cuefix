#!/usr/bin/env node
/* cuefix CLI - checks and repairs subtitle files. No dependencies. */
'use strict';
var fs = require('fs');
var path = require('path');
var Cuefix = require('./app.js');

var HELP = [
  'cuefix - subtitle timing QA and repair',
  '',
  'Usage: node cli.js <file.srt|vtt|ass> [options]',
  '       cat subs.srt | node cli.js - [options]',
  '',
  'Options:',
  '  --fix                 repair what can be repaired safely',
  '  --out <file>          write the result (fixed when --fix, else converted)',
  '  --format <srt|vtt|ass>  output format (default: input format)',
  '  --shift <ms>          shift every cue, negative values go earlier',
  '  --cps <n>             max characters per second (default 20)',
  '  --min-dur <ms>        minimum cue duration (default 833)',
  '  --max-dur <ms>        maximum cue duration (default 7000)',
  '  --max-line <n>        characters per line (default 42)',
  '  --max-lines <n>       lines per cue (default 2)',
  '  --report <file.md>    write a markdown report',
  '  --json                machine readable output',
  '  --fail-on <level>     exit 1 on error|warn|any|none (default error)',
  '  --quiet               only print the summary',
  '  --help, --version',
  '',
  'Exit codes: 0 clean (or below the fail level), 1 issues at the fail level, 2 usage error.'
].join('\n');

function argValue(argv, name) {
  var i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1];
}

function main(argv) {
  if (argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1 || !argv.length) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if (argv.indexOf('--version') !== -1) {
    process.stdout.write('cuefix 1.0.0\n');
    return 0;
  }

  var takesValue = ['--out', '--format', '--shift', '--cps', '--min-dur', '--max-dur', '--max-line', '--max-lines', '--report', '--fail-on'];
  var positional = [];
  for (var k = 0; k < argv.length; k++) {
    if (takesValue.indexOf(argv[k]) !== -1) { k++; continue; }
    if (argv[k].charAt(0) !== '-') positional.push(argv[k]);
  }
  var file = positional[0];
  var text;
  if (!file || file === '-') text = fs.readFileSync(0, 'utf8');
  else {
    if (!fs.existsSync(file)) { process.stderr.write('cuefix: no such file: ' + file + '\n'); return 2; }
    text = fs.readFileSync(file, 'utf8');
  }

  var opts = {
    maxCps: Number(argValue(argv, '--cps')) || Cuefix.DEFAULTS.maxCps,
    minDur: Number(argValue(argv, '--min-dur')) || Cuefix.DEFAULTS.minDur,
    maxDur: Number(argValue(argv, '--max-dur')) || Cuefix.DEFAULTS.maxDur,
    maxLine: Number(argValue(argv, '--max-line')) || Cuefix.DEFAULTS.maxLine,
    maxLines: Number(argValue(argv, '--max-lines')) || Cuefix.DEFAULTS.maxLines
  };

  var inputFormat = Cuefix.detectFormat(text);
  var cues = Cuefix.parse(text, inputFormat);
  if (!cues.length) {
    process.stderr.write('cuefix: no cues found in ' + (file || 'stdin') + '\n');
    return 2;
  }

  var shiftMs = Number(argValue(argv, '--shift')) || 0;
  if (shiftMs) cues = Cuefix.shift(cues, shiftMs);

  var result = Cuefix.analyze(cues, opts);
  var outCues = cues;
  var changes = [];
  if (argv.indexOf('--fix') !== -1) {
    var fixed = Cuefix.fix(cues, opts);
    outCues = fixed.cues;
    changes = fixed.changes;
    result = Cuefix.analyze(outCues, opts);
  }

  var outFormat = argValue(argv, '--format') || inputFormat;
  var outPath = argValue(argv, '--out');
  if (outPath) fs.writeFileSync(outPath, Cuefix.serialize(outCues, outFormat), 'utf8');

  var reportPath = argValue(argv, '--report');
  if (reportPath) fs.writeFileSync(reportPath, Cuefix.toReportMarkdown(outCues, result, opts), 'utf8');

  var wantJson = argv.indexOf('--json') !== -1;
  if (wantJson) {
    process.stdout.write(JSON.stringify({
      file: file || null,
      inputFormat: inputFormat,
      outputFormat: outFormat,
      cues: result.stats.cues,
      stats: result.stats,
      issues: result.issues,
      changes: changes,
      output: outPath || null
    }, null, 2) + '\n');
  } else if (argv.indexOf('--quiet') === -1) {
    var lines = [];
    lines.push((file || 'stdin') + '  [' + inputFormat + ']  ' + result.stats.cues + ' cues, ' + Cuefix.formatTime(result.stats.duration, 'srt').slice(3, 11) + ' of speech');
    lines.push('  reading speed: avg ' + result.stats.avgCps.toFixed(1) + ' cps, peak ' + result.stats.maxCps.toFixed(1) + ' cps');
    lines.push('  ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings, ' + result.stats.infos + ' notes');
    result.issues.slice(0, 40).forEach(function (i) {
      lines.push('  ' + i.severity.toUpperCase().padEnd(5) + ' cue ' + String(i.cueIndex).padStart(3) + '  ' + Cuefix.formatTime(i.start, 'srt') + '  ' + i.rule + ': ' + i.message);
    });
    if (result.issues.length > 40) lines.push('  ... and ' + (result.issues.length - 40) + ' more');
    if (changes.length) {
      lines.push('  fixed:');
      changes.slice(0, 20).forEach(function (c) { lines.push('    - ' + c); });
      if (changes.length > 20) lines.push('    ... and ' + (changes.length - 20) + ' more');
    }
    if (outPath) lines.push('  wrote ' + outPath + ' [' + outFormat + ']');
    process.stdout.write(lines.join('\n') + '\n');
  }

  var failOn = argValue(argv, '--fail-on') || 'error';
  var failed = failOn === 'none' ? false
    : failOn === 'any' ? result.issues.length > 0
    : failOn === 'warn' ? result.stats.errors + result.stats.warnings > 0
    : result.stats.errors > 0;
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
