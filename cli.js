#!/usr/bin/env node
/* cuefix CLI - checks and repairs subtitle files. No dependencies. */
'use strict';
var fs = require('fs');
var path = require('path');
var Cuefix = require('./app.js');

// Piping output to `head` (or any closed pipe) must end quietly, not with
// an unhandled EPIPE stack trace.
process.stdout.on('error', function (e) {
  if (e && e.code === 'EPIPE') process.exit(0);
});

var VERSION = Cuefix.VERSION;

var HELP = [
  'cuefix ' + VERSION + ' - subtitle timing QA and repair',
  '',
  'Usage: node cli.js <file.srt|vtt|ass> [options]',
  '       node cli.js one.srt two.vtt [options]     # check several files',
  '       cat subs.srt | node cli.js - [options]',
  '',
  'Options:',
  '  --fix                 repair what can be repaired safely',
  '  --out <file>          write the result (fixed when --fix, else converted)',
  '  --format <srt|vtt|ass>  output format (default: input format)',
  '  --shift <ms>          shift every cue, negative values go earlier',
  '  --preset <name>       netflix | broadcast | web | kids (default netflix)',
  '  --cps <n>             max characters per second (default 20)',
  '  --min-dur <ms>        minimum cue duration (default 833)',
  '  --max-dur <ms>        maximum cue duration (default 7000)',
  '  --max-line <n>        characters per line (default 42)',
  '  --max-lines <n>       lines per cue (default 2)',
  '  --min-gap <ms>        minimum gap between cues (default 80)',
  '  --max-chars <n>       maximum characters per cue (default 84)',
  '  --report <file.md>    write a markdown report',
  '  --json                machine readable output',
  '  --fail-on <level>     exit 1 on error|warn|any|none (default error)',
  '  --quiet               only print the summary',
  '  --help, --version',
  '',
  'Exit codes: 0 clean (or below the fail level), 1 issues at the fail level,',
  '2 usage error (bad flag, unreadable file, no cues found).'
].join('\n');

var VALUE_FLAGS = ['--out', '--format', '--shift', '--preset', '--cps', '--min-dur', '--max-dur', '--max-line', '--max-lines', '--min-gap', '--max-chars', '--report', '--fail-on'];
var FLAG_FLAGS = ['--fix', '--json', '--quiet', '--help', '-h', '--version'];

function argValue(argv, name) {
  var i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1];
}

function usageError(message) {
  process.stderr.write('cuefix: ' + message + '\n');
  process.stderr.write('Run `node cli.js --help` for usage.\n');
  return 2;
}

var usageFailed = false;

function parseNumber(argv, name, def, opts) {
  var raw = argValue(argv, name);
  if (raw == null) return def;
  var n = Number(raw);
  if (!isFinite(n)) { usageFailed = true; return usageError(name + ' needs a number, got "' + raw + '"'); }
  if (opts && opts.min != null && n < opts.min) { usageFailed = true; return usageError(name + ' must be at least ' + opts.min + ', got ' + raw); }
  if (opts && opts.integer && Math.floor(n) !== n) { usageFailed = true; return usageError(name + ' must be a whole number, got ' + raw); }
  return n;
}

function main(argv) {
  if (argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1 || !argv.length) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if (argv.indexOf('--version') !== -1) {
    process.stdout.write('cuefix ' + VERSION + '\n');
    return 0;
  }

  // Unknown flags are an error now: silently ignoring a typo like
  // --fromat used to mean the whole run did something else.
  for (var k = 0; k < argv.length; k++) {
    var a = argv[k];
    if (VALUE_FLAGS.indexOf(a) !== -1) { k++; continue; }
    if (FLAG_FLAGS.indexOf(a) !== -1) continue;
    if (a.charAt(0) === '-' && a !== '-') return usageError('unknown option: ' + a);
  }

  var positional = [];
  for (var p = 0; p < argv.length; p++) {
    if (VALUE_FLAGS.indexOf(argv[p]) !== -1) { p++; continue; }
    if (argv[p].charAt(0) !== '-') positional.push(argv[p]);
  }

  var format = argValue(argv, '--format');
  if (format && ['srt', 'vtt', 'ass'].indexOf(format.toLowerCase()) === -1) {
    return usageError('--format must be srt, vtt or ass, got "' + format + '"');
  }
  var failOn = argValue(argv, '--fail-on') || 'error';
  if (['error', 'warn', 'any', 'none'].indexOf(failOn.toLowerCase()) === -1) {
    return usageError('--fail-on must be error, warn, any or none, got "' + failOn + '"');
  }
  failOn = failOn.toLowerCase();

  var presetName = argValue(argv, '--preset');
  var preset = null;
  if (presetName) {
    preset = Cuefix.PRESETS[presetName.toLowerCase()];
    if (!preset) return usageError('--preset must be one of ' + Object.keys(Cuefix.PRESETS).join(', ') + ', got "' + presetName + '"');
  }

  var base = Object.assign({}, Cuefix.DEFAULTS, preset || {});
  var opts = {
    maxCps: parseNumber(argv, '--cps', base.maxCps, { min: 1 }),
    minDur: parseNumber(argv, '--min-dur', base.minDur, { min: 0, integer: true }),
    maxDur: parseNumber(argv, '--max-dur', base.maxDur, { min: 1, integer: true }),
    maxLine: parseNumber(argv, '--max-line', base.maxLine, { min: 1, integer: true }),
    maxLines: parseNumber(argv, '--max-lines', base.maxLines, { min: 1, integer: true }),
    minGap: parseNumber(argv, '--min-gap', base.minGap, { min: 0, integer: true }),
    maxChars: parseNumber(argv, '--max-chars', base.maxChars, { min: 1, integer: true })
  };
  if (usageFailed) return 2;

  var outPath = argValue(argv, '--out');
  var reportPath = argValue(argv, '--report');
  var files = positional.length ? positional : ['-'];
  if (files.length > 1 && (outPath || reportPath)) {
    return usageError('--out and --report need a single input file; got ' + files.length + ' files');
  }

  var shiftMs = parseNumber(argv, '--shift', 0, {});
  if (usageFailed) return 2;
  var wantJson = argv.indexOf('--json') !== -1;
  var quiet = argv.indexOf('--quiet') !== -1;
  var doFix = argv.indexOf('--fix') !== -1;

  var results = [];
  var worst = 0; // 0 ok, 1 fail level hit, 2 usage/parse problem

  files.forEach(function (file) {
    var text;
    if (file === '-') {
      try { text = fs.readFileSync(0, 'utf8'); }
      catch (e) { process.stderr.write('cuefix: could not read stdin: ' + e.message + '\n'); worst = 2; return; }
    } else {
      if (!fs.existsSync(file)) { process.stderr.write('cuefix: no such file: ' + file + '\n'); worst = 2; return; }
      text = fs.readFileSync(file, 'utf8');
    }

    var inputFormat = Cuefix.detectFormat(text);
    var parsed = Cuefix.parseDetailed(text, inputFormat);
    var cues = parsed.cues;
    if (!cues.length) {
      process.stderr.write('cuefix: no cues found in ' + (file === '-' ? 'stdin' : file) + '\n');
      parsed.errors.forEach(function (e) {
        process.stderr.write('cuefix: line ' + e.line + ': ' + e.message + '\n');
      });
      worst = 2;
      return;
    }

    if (shiftMs) cues = Cuefix.shift(cues, shiftMs);

    var result = Cuefix.analyze(cues, opts);
    var outCues = cues;
    var changes = [];
    if (doFix) {
      var fixed = Cuefix.fix(cues, opts);
      outCues = fixed.cues;
      changes = fixed.changes;
      result = Cuefix.analyze(outCues, opts);
    }

    var outFormat = (format || inputFormat).toLowerCase();
    if (outPath) fs.writeFileSync(outPath, Cuefix.serialize(outCues, outFormat), 'utf8');
    if (reportPath) fs.writeFileSync(reportPath, Cuefix.toReportMarkdown(outCues, result, opts, { changes: changes, parseErrors: parsed.errors }), 'utf8');

    var entry = {
      file: file === '-' ? null : file,
      inputFormat: inputFormat,
      outputFormat: outFormat,
      cues: result.stats.cues,
      stats: result.stats,
      issues: result.issues,
      parseErrors: parsed.errors,
      changes: changes,
      output: outPath || null
    };
    results.push(entry);

    if (parsed.errors.length) {
      // Unreadable blocks count as errors for the fail level.
      if (failOn === 'any' || failOn === 'warn' || failOn === 'error') worst = Math.max(worst, 1);
    }
    var failed = failOn === 'none' ? false
      : failOn === 'any' ? (result.issues.length + parsed.errors.length) > 0
      : failOn === 'warn' ? (result.stats.errors + result.stats.warnings + parsed.errors.length) > 0
      : (result.stats.errors + parsed.errors.length) > 0;
    if (failed) worst = Math.max(worst, 1);

    if (wantJson) return; // printed once at the end
    if (quiet) return;
    var lines = [];
    lines.push((file === '-' ? 'stdin' : file) + '  [' + inputFormat + ']  ' + result.stats.cues + ' cues, ' + Cuefix.formatDuration(result.stats.duration) + ' of speech, grade ' + result.stats.grade + ' (' + result.stats.score + '/100)');
    lines.push('  reading speed: avg ' + result.stats.avgCps.toFixed(1) + ' cps, peak ' + result.stats.maxCps.toFixed(1) + ' cps');
    lines.push('  ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings, ' + result.stats.infos + ' notes');
    parsed.errors.forEach(function (e) {
      lines.push('  ERROR      line ' + String(e.line).padStart(3) + '  parse-error: ' + e.message);
    });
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
  });

  if (wantJson) {
    process.stdout.write(JSON.stringify(results.length === 1 ? results[0] : results, null, 2) + '\n');
  }

  return worst;
}

process.exitCode = main(process.argv.slice(2));
