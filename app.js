/* cuefix - subtitle timing QA and repair. Zero dependencies, browser + Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Cuefix = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULTS = {
    maxCps: 20,      // characters per second (Netflix adult limit is 20)
    minDur: 833,     // 5/6 s minimum on screen
    maxDur: 7000,    // 7 s maximum on screen
    maxLine: 42,     // characters per line
    maxLines: 2,
    minGap: 80,      // ms of clear air between cues
    maxChars: 84
  };

  var RULES = {
    'empty': ['error', 'No text'],
    'negative': ['error', 'Negative timecode'],
    'zero-duration': ['error', 'Ends before it starts'],
    'overlap': ['error', 'Overlaps the previous cue'],
    'out-of-order': ['error', 'Out of chronological order'],
    'reading-speed': ['error', 'Too fast to read'],
    'too-short': ['warn', 'Too short on screen'],
    'too-long': ['warn', 'Too long on screen'],
    'too-many-chars': ['warn', 'Too much text for one cue'],
    'too-many-lines': ['warn', 'More than two lines'],
    'line-too-long': ['warn', 'Line longer than 42 characters'],
    'duplicate': ['warn', 'Duplicate of the previous cue'],
    'small-gap': ['info', 'Tiny gap between cues'],
    'shouting': ['info', 'ALL CAPS text']
  };

  function pad(n, w) {
    var s = String(Math.floor(Math.abs(n)));
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }

  function parseTime(value) {
    if (value == null) return null;
    var s = String(value).trim().replace(/^\+/, '');
    var m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
    if (!m) return null;
    var h = m[1] ? parseInt(m[1], 10) : 0;
    var mi = parseInt(m[2], 10);
    var sec = parseInt(m[3], 10);
    var frac = m[4];
    var ms = frac.length === 1 ? parseInt(frac, 10) * 100
           : frac.length === 2 ? parseInt(frac, 10) * 10
           : parseInt(frac, 10);
    return ((h * 60 + mi) * 60 + sec) * 1000 + ms;
  }

  function formatTime(ms, format) {
    if (ms < 0) ms = 0;
    var h = Math.floor(ms / 3600000);
    var m = Math.floor(ms / 60000) % 60;
    var s = Math.floor(ms / 1000) % 60;
    var milli = Math.floor(ms % 1000);
    if (format === 'ass') return h + ':' + pad(m) + ':' + pad(s) + '.' + pad(Math.floor(milli / 10));
    if (format === 'vtt') return pad(h) + ':' + pad(m) + ':' + pad(s) + '.' + pad(milli, 3);
    return pad(h) + ':' + pad(m) + ':' + pad(s) + ',' + pad(milli, 3);
  }

  function detectFormat(text) {
    var t = String(text || '');
    if (/^\uFEFF?WEBVTT/.test(t)) return 'vtt';
    if (/\[Events\]/i.test(t) || /^\s*Dialogue:/im.test(t)) return 'ass';
    return 'srt';
  }

  function splitBlocks(text) {
    return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  }

  function parseSrtLike(text, isVtt) {
    var blocks = splitBlocks(text);
    var cues = [];
    var headerSeen = false;
    blocks.forEach(function (block) {
      var lines = block.split('\n');
      while (lines.length && lines[0].trim() === '') lines.shift();
      if (!lines.length) return;
      var head = lines[0].trim();
      if (isVtt && !headerSeen) {
        headerSeen = true;
        if (/^WEBVTT/.test(head)) {
          lines.shift();
          if (!lines.length) return;
          head = lines[0].trim();
        }
      }
      if (/^(NOTE|STYLE|REGION)\b/.test(head)) return;
      var timingAt = -1;
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].indexOf('-->') !== -1) { timingAt = i; break; }
      }
      if (timingAt === -1) return;
      var parts = lines[timingAt].split('-->');
      var start = parseTime(parts[0]);
      var end = parseTime(String(parts[1] || '').trim().split(/\s+/)[0]);
      if (start == null || end == null) return;
      var label = timingAt > 0 ? lines[0].trim() : '';
      var body = lines.slice(timingAt + 1).join('\n').replace(/\s+$/g, '');
      cues.push({
        index: cues.length + 1,
        id: label && !/^\d+$/.test(label) ? label : null,
        start: start,
        end: end,
        text: body
      });
    });
    return cues;
  }

  function parseAss(text) {
    var lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    var inEvents = false;
    var fields = null;
    var cues = [];
    lines.forEach(function (raw) {
      var line = raw.trim();
      if (/^\[Events\]/i.test(line)) { inEvents = true; return; }
      if (/^\[/.test(line)) { inEvents = false; return; }
      if (!inEvents) return;
      if (/^Format:/i.test(line)) {
        fields = line.slice(7).split(',').map(function (f) { return f.trim().toLowerCase(); });
        return;
      }
      if (!/^Dialogue:/i.test(line)) return;
      var rest = line.slice(9).trim();
      var names = fields || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
      var values = [];
      var cursor = rest;
      for (var i = 0; i < names.length - 1; i++) {
        var comma = cursor.indexOf(',');
        if (comma === -1) break;
        values.push(cursor.slice(0, comma));
        cursor = cursor.slice(comma + 1);
      }
      values.push(cursor);
      var obj = {};
      names.forEach(function (name, i) { obj[name] = values[i]; });
      var start = parseTime(obj.start);
      var end = parseTime(obj.end);
      if (start == null || end == null) return;
      var body = String(obj.text || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      cues.push({ index: cues.length + 1, id: null, start: start, end: end, text: body, style: obj.style || 'Default' });
    });
    return cues;
  }

  function parse(text, format) {
    var fmt = (format || detectFormat(text)).toLowerCase();
    if (fmt === 'ass' || fmt === 'ssa') return parseAss(text);
    if (fmt === 'vtt') return parseSrtLike(text, true);
    return parseSrtLike(text, false);
  }

  var ASS_HEADER = [
    '[Script Info]',
    'Title: cuefix',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,60,60,60,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ].join('\n');

  function serialize(cues, format) {
    var fmt = (format || 'srt').toLowerCase();
    if (fmt === 'vtt') {
      return 'WEBVTT\n\n' + cues.map(function (c) {
        return formatTime(c.start, 'vtt') + ' --> ' + formatTime(c.end, 'vtt') + '\n' + c.text;
      }).join('\n\n') + '\n';
    }
    if (fmt === 'ass' || fmt === 'ssa') {
      var body = cues.map(function (c) {
        var text = String(c.text).replace(/\n/g, '\\N');
        return 'Dialogue: 0,' + formatTime(c.start, 'ass') + ',' + formatTime(c.end, 'ass') + ',' + (c.style || 'Default') + ',,0,0,0,,' + text;
      }).join('\n');
      return ASS_HEADER + '\n' + body + '\n';
    }
    return cues.map(function (c, i) {
      return (i + 1) + '\n' + formatTime(c.start, 'srt') + ' --> ' + formatTime(c.end, 'srt') + '\n' + c.text;
    }).join('\n\n') + '\n';
  }

  function countChars(text) {
    return String(text || '').replace(/\n/g, '').length;
  }

  function wrapText(text, maxLine, maxLines) {
    var limit = maxLine || DEFAULTS.maxLine;
    var lines = String(text).split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l !== ''; });
    var words = lines.join(' ').split(/\s+/).filter(Boolean);
    var out = [];
    var current = '';
    words.forEach(function (word) {
      if (!current) { current = word; return; }
      if ((current + ' ' + word).length <= limit) current += ' ' + word;
      else { out.push(current); current = word; }
    });
    if (current) out.push(current);
    if (out.length > (maxLines || DEFAULTS.maxLines)) {
      // keep the extra lines: dropping words would change what is said
      return out;
    }
    return out;
  }

  function analyze(cues, options) {
    var o = Object.assign({}, DEFAULTS, options || {});
    var issues = [];
    var stats = {
      cues: cues.length,
      chars: 0,
      speechMs: 0,
      maxCps: 0,
      cpsSum: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
      duration: 0
    };

    function add(cue, rule, message, value) {
      var sev = (RULES[rule] || ['warn'])[0];
      issues.push({ cueIndex: cue.index, start: cue.start, end: cue.end, rule: rule, severity: sev, message: message, value: value });
      if (sev === 'error') stats.errors++;
      else if (sev === 'warn') stats.warnings++;
      else stats.infos++;
    }

    cues.forEach(function (cue) {
      var dur = cue.end - cue.start;
      var chars = countChars(cue.text);
      var cps = dur > 0 ? chars / (dur / 1000) : Infinity;
      stats.chars += chars;
      stats.speechMs += Math.max(0, dur);
      if (isFinite(cps)) { stats.cpsSum += cps; stats.maxCps = Math.max(stats.maxCps, cps); }

      if (!String(cue.text).trim()) add(cue, 'empty', 'Cue ' + cue.index + ' has no text');
      if (cue.start < 0 || cue.end < 0) add(cue, 'negative', 'Cue ' + cue.index + ' has a negative timecode');
      if (cue.end <= cue.start) add(cue, 'zero-duration', 'Cue ' + cue.index + ' ends at or before its start');
      if (dur > 0 && dur < o.minDur) add(cue, 'too-short', Math.round(dur) + ' ms on screen (minimum ' + o.minDur + ' ms)', dur);
      if (dur > o.maxDur) add(cue, 'too-long', (dur / 1000).toFixed(1) + ' s on screen (maximum ' + (o.maxDur / 1000).toFixed(1) + ' s)', dur);
      if (chars > o.maxChars) add(cue, 'too-many-chars', chars + ' characters (maximum ' + o.maxChars + ')', chars);
      if (dur > 0 && isFinite(cps) && cps > o.maxCps) add(cue, 'reading-speed', cps.toFixed(1) + ' characters per second (maximum ' + o.maxCps + ')', cps);

      var lines = String(cue.text).split('\n');
      if (lines.length > o.maxLines) add(cue, 'too-many-lines', lines.length + ' lines (maximum ' + o.maxLines + ')', lines.length);
      lines.forEach(function (line) {
        if (line.length > o.maxLine) {
          add(cue, 'line-too-long', 'Line of ' + line.length + ' characters (maximum ' + o.maxLine + '): "' + line.slice(0, 46) + (line.length > 46 ? '...' : '') + '"', line.length);
        }
      });
      var letters = String(cue.text).replace(/[^A-Za-z\u0600-\u06FF]/g, '');
      if (letters.length > 8 && letters === letters.toUpperCase() && /[A-Z]/.test(letters)) {
        add(cue, 'shouting', 'Cue ' + cue.index + ' is in ALL CAPS');
      }
    });

    var sorted = cues.slice().sort(function (a, b) { return a.start - b.start; });
    var previous = null;
    sorted.forEach(function (cue) {
      if (previous) {
        if (cue.start < previous.end) {
          add(cue, 'overlap', 'Overlaps cue ' + previous.index + ' by ' + (previous.end - cue.start) + ' ms', previous.end - cue.start);
        } else if (cue.start - previous.end < o.minGap) {
          add(cue, 'small-gap', 'Only ' + (cue.start - previous.end) + ' ms between cue ' + previous.index + ' and cue ' + cue.index, cue.start - previous.end);
        }
        if (String(previous.text).trim() && String(previous.text).trim() === String(cue.text).trim()) {
          add(cue, 'duplicate', 'Cue ' + cue.index + ' repeats the text of cue ' + previous.index);
        }
      }
      previous = cue;
    });

    cues.forEach(function (cue, i) {
      if (i > 0 && cue.start < cues[i - 1].start) {
        add(cue, 'out-of-order', 'Cue ' + cue.index + ' starts before the cue above it');
      }
    });

    stats.avgCps = cues.length ? stats.cpsSum / cues.length : 0;
    if (cues.length) {
      var min = Math.min.apply(null, cues.map(function (c) { return c.start; }));
      var max = Math.max.apply(null, cues.map(function (c) { return c.end; }));
      stats.duration = Math.max(0, max - min);
    }
    issues.sort(function (a, b) { return a.start - b.start || a.cueIndex - b.cueIndex; });
    return { issues: issues, stats: stats, options: o };
  }

  function fix(cues, options) {
    var o = Object.assign({}, DEFAULTS, options || {});
    var changes = [];
    var list = cues.map(function (c) {
      return { index: c.index, id: c.id, start: c.start, end: c.end, text: c.text, style: c.style };
    });

    var before = list.map(function (c) { return c.start; }).join(',');
    list.sort(function (a, b) { return a.start - b.start; });
    if (list.map(function (c) { return c.start; }).join(',') !== before) changes.push('Sorted cues by start time');

    var kept = list.filter(function (c) { return String(c.text).trim() !== ''; });
    if (kept.length !== list.length) changes.push('Removed ' + (list.length - kept.length) + ' empty cue(s)');
    list = kept;

    list.forEach(function (c) {
      if (c.start < 0) { changes.push('Cue ' + c.index + ': negative start clamped to 0'); c.start = 0; }
      if (c.end <= c.start) { c.end = c.start + Math.max(1, o.minDur); changes.push('Cue ' + c.index + ': end pushed past start'); }
    });

    for (var i = 1; i < list.length; i++) {
      var prev = list[i - 1];
      var cur = list[i];
      if (cur.start < prev.end) {
        var newEnd = cur.start - o.minGap;
        if (newEnd - prev.start < 250) newEnd = Math.max(prev.start + 1, cur.start - 10);
        prev.end = Math.max(prev.start + 1, newEnd);
        changes.push('Cue ' + prev.index + ': trimmed end to clear the overlap with cue ' + cur.index);
      }
    }

    for (var j = 0; j < list.length; j++) {
      var cue = list[j];
      var dur = cue.end - cue.start;
      if (dur > o.maxDur) {
        cue.end = cue.start + o.maxDur;
        changes.push('Cue ' + cue.index + ': capped at ' + (o.maxDur / 1000).toFixed(1) + ' s');
        dur = cue.end - cue.start;
      }
      if (dur < o.minDur) {
        var target = cue.start + o.minDur;
        var next = list[j + 1];
        var ceiling = next ? next.start - o.minGap : Infinity;
        if (target <= ceiling) {
          cue.end = target;
          changes.push('Cue ' + cue.index + ': extended to the ' + o.minDur + ' ms minimum');
        }
      }
      var wrapped = wrapText(cue.text, o.maxLine, o.maxLines);
      var newText = wrapped.join('\n');
      if (newText !== cue.text) {
        cue.text = newText;
        changes.push('Cue ' + cue.index + ': rewrapped to ' + o.maxLine + ' characters per line');
      }
    }

    list.forEach(function (c, i) { c.index = i + 1; });
    return { cues: list, changes: changes };
  }

  function shift(cues, ms) {
    return cues.map(function (c) {
      return { index: c.index, id: c.id, start: Math.max(0, c.start + ms), end: Math.max(0, c.end + ms), text: c.text, style: c.style };
    });
  }

  function toReportMarkdown(cues, result, opts) {
    var issues = result.issues;
    var stats = result.stats;
    var lines = [];
    lines.push('# cuefix report');
    lines.push('');
    lines.push('- Cues: ' + stats.cues);
    lines.push('- Duration: ' + formatTime(stats.duration, 'srt').slice(0, 12));
    lines.push('- Characters: ' + stats.chars);
    lines.push('- Average reading speed: ' + stats.avgCps.toFixed(1) + ' cps');
    lines.push('- Peak reading speed: ' + stats.maxCps.toFixed(1) + ' cps');
    lines.push('- Errors: ' + stats.errors + ', warnings: ' + stats.warnings + ', notes: ' + stats.infos);
    lines.push('');
    lines.push('## Issues');
    lines.push('');
    if (!issues.length) lines.push('No issues found.');
    else {
      lines.push('| Cue | Time | Severity | Rule | Detail |');
      lines.push('| --- | --- | --- | --- | --- |');
      issues.forEach(function (i) {
        lines.push('| ' + i.cueIndex + ' | ' + formatTime(i.start, 'srt') + ' | ' + i.severity + ' | ' + i.rule + ' | ' + String(i.message).replace(/\|/g, '/') + ' |');
      });
    }
    lines.push('');
    lines.push('Checked against: max ' + opts.maxCps + ' cps, ' + opts.minDur + '-' + opts.maxDur + ' ms per cue, ' + opts.maxLine + ' characters per line, ' + opts.maxLines + ' lines.');
    return lines.join('\n') + '\n';
  }

  return {
    DEFAULTS: DEFAULTS,
    RULES: RULES,
    parse: parse,
    serialize: serialize,
    detectFormat: detectFormat,
    parseTime: parseTime,
    formatTime: formatTime,
    analyze: analyze,
    fix: fix,
    shift: shift,
    wrapText: wrapText,
    countChars: countChars,
    toReportMarkdown: toReportMarkdown
  };
});
