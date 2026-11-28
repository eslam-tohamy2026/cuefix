/* cuefix - subtitle timing QA and repair. Zero dependencies, browser + Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Cuefix = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '2.0.0';

  var DEFAULTS = {
    maxCps: 20,      // characters per second (Netflix adult limit is 20)
    minDur: 833,     // 5/6 s minimum on screen
    maxDur: 7000,    // 7 s maximum on screen
    maxLine: 42,     // characters per line
    maxLines: 2,
    minGap: 80,      // ms of clear air between cues
    maxChars: 84
  };

  // Same presets in the web app and the CLI. Figures follow the published
  // style guides: Netflix (English, adult) 20 cps / 42 chars; BBC 37 chars
  // and ~160-180 wpm; children's guides drop to 17 cps.
  var PRESETS = {
    netflix:   { maxCps: 20, minDur: 833,  maxDur: 7000, maxLine: 42, maxLines: 2, minGap: 80 },
    broadcast: { maxCps: 17, minDur: 1000, maxDur: 6000, maxLine: 37, maxLines: 2, minGap: 80 },
    web:       { maxCps: 21, minDur: 1000, maxDur: 7000, maxLine: 45, maxLines: 2, minGap: 80 },
    kids:      { maxCps: 17, minDur: 1200, maxDur: 6000, maxLine: 37, maxLines: 2, minGap: 80 }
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
    'whitespace': ['warn', 'Extra spacing'],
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
    var m = s.match(/^(-)?(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
    if (!m) return null;
    var h = m[2] ? parseInt(m[2], 10) : 0;
    var mi = parseInt(m[3], 10);
    var sec = parseInt(m[4], 10);
    var frac = m[5];
    var ms = frac.length === 1 ? parseInt(frac, 10) * 100
           : frac.length === 2 ? parseInt(frac, 10) * 10
           : parseInt(frac, 10);
    var total = ((h * 60 + mi) * 60 + sec) * 1000 + ms;
    return m[1] ? -total : total;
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

  // "MM:SS" or "H:MM:SS" for the spoken length of a file.
  function formatDuration(ms) {
    ms = Math.max(0, Math.round(ms || 0));
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor(s / 60) % 60;
    var sec = s % 60;
    return h ? h + ':' + pad(m) + ':' + pad(sec) : pad(m) + ':' + pad(sec);
  }

  function detectFormat(text) {
    var t = String(text || '');
    if (/^\uFEFF?WEBVTT/.test(t)) return 'vtt';
    if (/\[Events\]/i.test(t) || /^\s*Dialogue:/im.test(t)) return 'ass';
    return 'srt';
  }

  // Text as the viewer sees it: markup tags (<i>, <v Sam>, <c.red>) and
  // entities are not words, so they must not count towards reading speed
  // or line length. The original text is never changed by this.
  function stripMarkup(text) {
    return String(text || '')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
  }

  function visibleLength(text) {
    return stripMarkup(text).length;
  }

  // One timecode pair, either "HH:MM:SS,mmm --> HH:MM:SS,mmm" (SRT/ASS
  // style) or "MM:SS.mmm --> MM:SS.mmm" (WebVTT short form).
  var TIMING_RE = /(?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/;

  function isNumeric(s) { return /^\d+$/.test(s); }
  // A plausible cue id: one token, no spaces, no sentence punctuation.
  function looksLikeId(s) { return /^[A-Za-z0-9._-]+$/.test(s) && !/[.!?,;:]$/.test(s); }

  // Line-by-line parser for SRT/WebVTT. Blank lines are the usual cue
  // separator, but a file that runs cues together without them still parses:
  // a number (or, for VTT, an id-like token) directly above a timing line
  // belongs to the next cue, not to the previous cue's text. Blocks that
  // look like cues but have an unreadable timecode are reported in
  // `errors` instead of being silently dropped.
  function parseSrtLikeDetailed(text, isVtt) {
    var raw = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    var lines = raw.split('\n');
    var cues = [];
    var errors = [];
    var headerSeen = false;
    var inHeaderMeta = false;
    var skipBlock = false; // inside a VTT NOTE / STYLE / REGION block
    var pending = [];      // lines seen since the last cue boundary
    var current = null;    // cue being built

    function flush() {
      if (current) {
        current.text = current.textLines.join('\n').replace(/\s+$/g, '');
        delete current.textLines;
        cues.push(current);
        current = null;
      }
      pending = [];
    }

    for (var ln = 0; ln < lines.length; ln++) {
      var lineNo = ln + 1;
      var rawLine = lines[ln];
      var line = rawLine.trim();

      if (skipBlock) { if (line === '') skipBlock = false; continue; }
      if (line === '') { inHeaderMeta = false; flush(); continue; }
      if (isVtt && !headerSeen) {
        headerSeen = true;
        if (/^WEBVTT/.test(line)) { inHeaderMeta = true; continue; }
      }
      if (inHeaderMeta) continue;
      if (isVtt && !current && /^(NOTE|STYLE|REGION)\b/.test(line)) { skipBlock = true; continue; }

      if (line.indexOf('-->') !== -1) {
        if (!TIMING_RE.test(line)) {
          errors.push({ line: lineNo, message: 'Could not read the timecode: "' + line.slice(0, 80) + '"' });
          flush();
          continue;
        }
        var parts = line.split('-->');
        var start = parseTime(parts[0]);
        var end = parseTime(String(parts[1] || '').trim().split(/\s+/)[0]);
        if (start == null || end == null) {
          errors.push({ line: lineNo, message: 'Could not read the timecode: "' + line.slice(0, 80) + '"' });
          flush();
          continue;
        }
        // The id is the last pending line, when it is one: a lone non-number
        // line above the timing line. Inside a running cue (no blank line
        // between cues) only an id-shaped token counts, so a one-word line
        // of dialogue is never mistaken for an id.
        var hadCurrent = !!current;
        var id = null;
        if (pending.length) {
          var last = pending[pending.length - 1].text;
          if (!isNumeric(last) && (!hadCurrent || looksLikeId(last))) id = last;
        }
        flush();
        current = { index: cues.length + 1, id: id, start: start, end: end, textLines: [] };
        continue;
      }

      if (current) {
        // A header line for the next cue, with no blank line in between.
        if (isNumeric(line) || (isVtt && looksLikeId(line))) {
          var nxt = lines[ln + 1] || '';
          if (nxt.indexOf('-->') !== -1 && TIMING_RE.test(nxt)) {
            flush();
            pending.push({ text: line, line: lineNo });
            continue;
          }
        }
        current.textLines.push(rawLine);
      } else {
        pending.push({ text: line, line: lineNo });
      }
    }
    flush();
    cues.forEach(function (c, i) { c.index = i + 1; });
    return { cues: cues, errors: errors };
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
    if (fmt === 'vtt') return parseSrtLikeDetailed(text, true).cues;
    return parseSrtLikeDetailed(text, false).cues;
  }

  // Same as parse(), plus the blocks that could not be read. Callers that
  // care about silent data loss (the CLI, the web app) use this one.
  function parseDetailed(text, format) {
    var fmt = (format || detectFormat(text)).toLowerCase();
    if (fmt === 'ass' || fmt === 'ssa') return { cues: parseAss(text), errors: [] };
    if (fmt === 'vtt') return parseSrtLikeDetailed(text, true);
    return parseSrtLikeDetailed(text, false);
  }

  var ASS_STYLE_LINE = 'Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,60,60,60,1';

  function assHeader(extraStyles) {
    var lines = [
      '[Script Info]',
      'Title: cuefix',
      'ScriptType: v4.00+',
      'WrapStyle: 0',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      ASS_STYLE_LINE
    ];
    (extraStyles || []).forEach(function (name) {
      lines.push(ASS_STYLE_LINE.replace('Style: Default,', 'Style: ' + name + ','));
    });
    lines.push(
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
    );
    return lines.join('\n');
  }

  function serialize(cues, format) {
    var fmt = (format || 'srt').toLowerCase();
    if (fmt === 'vtt') {
      return 'WEBVTT\n\n' + cues.map(function (c) {
        var head = (c.id && String(c.id).indexOf('\n') === -1) ? String(c.id) + '\n' : '';
        return head + formatTime(c.start, 'vtt') + ' --> ' + formatTime(c.end, 'vtt') + '\n' + c.text;
      }).join('\n\n') + '\n';
    }
    if (fmt === 'ass' || fmt === 'ssa') {
      // Every style the cues use gets a Style line, so the output never
      // references a style the header does not define.
      var styles = [];
      cues.forEach(function (c) {
        var s = c.style || 'Default';
        if (styles.indexOf(s) === -1) styles.push(s);
      });
      var extra = styles.filter(function (s) { return s !== 'Default'; });
      var body = cues.map(function (c) {
        var text = String(c.text).replace(/\n/g, '\\N');
        return 'Dialogue: 0,' + formatTime(c.start, 'ass') + ',' + formatTime(c.end, 'ass') + ',' + (c.style || 'Default') + ',,0,0,0,,' + text;
      }).join('\n');
      return assHeader(extra) + '\n' + body + '\n';
    }
    return cues.map(function (c, i) {
      return (i + 1) + '\n' + formatTime(c.start, 'srt') + ' --> ' + formatTime(c.end, 'srt') + '\n' + c.text;
    }).join('\n\n') + '\n';
  }

  function countChars(text) {
    return stripMarkup(text).replace(/\n/g, '').length;
  }

  // Greedy word wrap on the visible length (markup does not take up room),
  // then rebalance two-line results so the second line is not a runt:
  // words move down while both lines stay inside the limit and the lower
  // line does not overtake the upper one.
  function wrapText(text, maxLine, maxLines) {
    var limit = maxLine || DEFAULTS.maxLine;
    var lines = String(text).split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l !== ''; });
    var words = lines.join(' ').split(/\s+/).filter(Boolean);
    var out = [];
    var current = '';
    words.forEach(function (word) {
      if (!current) { current = word; return; }
      if (visibleLength(current + ' ' + word) <= limit) current += ' ' + word;
      else { out.push(current); current = word; }
    });
    if (current) out.push(current);
    if (out.length === 2) {
      var first = out[0].split(/\s+/);
      var second = out[1];
      while (first.length > 1) {
        var word = first[first.length - 1];
        var newSecond = word + ' ' + second;
        var newFirst = first.slice(0, -1).join(' ');
        if (visibleLength(newSecond) <= limit && visibleLength(newSecond) <= visibleLength(newFirst)) {
          first.pop();
          second = newSecond;
        } else break;
      }
      out = [first.join(' '), second];
    }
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
      duration: 0,
      score: 100,
      grade: 'A'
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
        if (visibleLength(line) > o.maxLine) {
          var vis = stripMarkup(line);
          add(cue, 'line-too-long', 'Line of ' + vis.length + ' characters (maximum ' + o.maxLine + '): "' + vis.slice(0, 46) + (vis.length > 46 ? '...' : '') + '"', vis.length);
        }
      });
      var hasWhitespace = lines.some(function (line) {
        return /^[ \t]|[ \t]$/.test(line) || /  /.test(stripMarkup(line));
      });
      if (hasWhitespace) add(cue, 'whitespace', 'Cue ' + cue.index + ' has leading, trailing or double spaces');
      var letters = stripMarkup(cue.text).replace(/[^A-Za-z\u0600-\u06FF]/g, '');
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
    // One number for the whole file: an error costs 8, a warning 3, a note 1.
    stats.score = Math.max(0, 100 - (stats.errors * 8 + stats.warnings * 3 + stats.infos));
    stats.grade = stats.score >= 95 ? 'A' : stats.score >= 85 ? 'B' : stats.score >= 70 ? 'C' : stats.score >= 50 ? 'D' : 'F';
    issues.sort(function (a, b) { return a.start - b.start || a.cueIndex - b.cueIndex; });
    return { issues: issues, stats: stats, options: o };
  }

  function cleanSpacing(text) {
    return String(text).split('\n').map(function (line) {
      return line.replace(/[ \t]+/g, ' ').replace(/^ | $/g, '');
    }).filter(function (line) { return line !== ''; }).join('\n');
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

    list.forEach(function (c) {
      var cleaned = cleanSpacing(c.text);
      if (cleaned !== c.text) {
        c.text = cleaned;
        changes.push('Cue ' + c.index + ': cleaned up extra spacing');
      }
    });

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
      var next = list[j + 1] || null;
      var ceiling = next ? next.start - o.minGap : Infinity;
      var dur = cue.end - cue.start;
      var target = cue.end;
      var reason = null;
      if (dur > o.maxDur) {
        target = cue.start + o.maxDur;
        reason = 'capped at ' + (o.maxDur / 1000).toFixed(1) + ' s';
      } else {
        if (dur < o.minDur) {
          target = Math.max(target, cue.start + o.minDur);
          reason = 'extended to the ' + o.minDur + ' ms minimum';
        }
        if (next) {
          // Leave at least the minimum gap before the next cue. When the
          // end is early, stretch into the gap; when it is late, trim it
          // back, as long as the cue still meets its minimum duration.
          var gapEnd = next.start - o.minGap;
          if (gapEnd > target) {
            if (gapEnd - cue.start <= o.maxDur) {
              target = gapEnd;
              if (!reason) reason = 'extended to leave a ' + o.minGap + ' ms gap before the next cue';
            }
          } else if (gapEnd < target && gapEnd - cue.start >= o.minDur) {
            target = gapEnd;
            reason = reason
              ? reason + ' and trimmed to leave a ' + o.minGap + ' ms gap before the next cue'
              : 'trimmed end to leave a ' + o.minGap + ' ms gap before the next cue';
          }
        }
      }
      // Apply the target end. The ceiling (next cue minus the minimum gap)
      // can stop an extension, but it must never shorten a cue on its own:
      // only an explicit trim (too long, or gap too small) shortens one.
      if (target > cue.end) {
        var extendedEnd = Math.min(target, cue.start + o.maxDur, ceiling);
        if (extendedEnd > cue.end) {
          cue.end = extendedEnd;
          if (reason && extendedEnd >= target) changes.push('Cue ' + cue.index + ': ' + reason);
          else changes.push('Cue ' + cue.index + ': extended to ' + (extendedEnd - cue.start) + ' ms (limited by the next cue)');
        }
      } else if (target < cue.end) {
        cue.end = Math.max(cue.start + 1, Math.min(target, ceiling));
        if (reason) changes.push('Cue ' + cue.index + ': ' + reason);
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
      var start = Math.max(0, c.start + ms);
      var end = Math.max(start, Math.max(0, c.end + ms));
      return { index: c.index, id: c.id, start: start, end: end, text: c.text, style: c.style };
    });
  }

  function toReportMarkdown(cues, result, opts, extra) {
    var issues = result.issues;
    var stats = result.stats;
    var lines = [];
    lines.push('# cuefix report');
    lines.push('');
    lines.push('- Cues: ' + stats.cues);
    lines.push('- Duration: ' + formatDuration(stats.duration));
    lines.push('- Characters: ' + stats.chars);
    lines.push('- Average reading speed: ' + stats.avgCps.toFixed(1) + ' cps');
    lines.push('- Peak reading speed: ' + stats.maxCps.toFixed(1) + ' cps');
    lines.push('- Quality score: ' + stats.score + '/100 (grade ' + stats.grade + ')');
    lines.push('- Errors: ' + stats.errors + ', warnings: ' + stats.warnings + ', notes: ' + stats.infos);
    if (extra && extra.parseErrors && extra.parseErrors.length) {
      lines.push('');
      lines.push('## Parse errors');
      lines.push('');
      extra.parseErrors.forEach(function (e) {
        lines.push('- Line ' + e.line + ': ' + e.message);
      });
    }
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
    if (extra && extra.changes && extra.changes.length) {
      lines.push('');
      lines.push('## Fixes applied');
      lines.push('');
      extra.changes.forEach(function (c) { lines.push('- ' + c); });
    }
    lines.push('');
    lines.push('Checked against: max ' + opts.maxCps + ' cps, ' + opts.minDur + '-' + opts.maxDur + ' ms per cue, ' + opts.maxLine + ' characters per line, ' + opts.maxLines + ' lines.');
    return lines.join('\n') + '\n';
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    PRESETS: PRESETS,
    RULES: RULES,
    parse: parse,
    parseDetailed: parseDetailed,
    serialize: serialize,
    detectFormat: detectFormat,
    parseTime: parseTime,
    formatTime: formatTime,
    formatDuration: formatDuration,
    analyze: analyze,
    fix: fix,
    shift: shift,
    wrapText: wrapText,
    countChars: countChars,
    stripMarkup: stripMarkup,
    toReportMarkdown: toReportMarkdown
  };
});
