// JavaScript port of analyzer.py + forest.py, so the site runs on any browser (no Python engine).
import { parser } from '@lezer/python';

const CONTROL = new Set(['IfStatement', 'ForStatement', 'WhileStatement', 'WithStatement', 'TryStatement']);
const COMPREHENSIONS = new Set(['ArrayComprehensionExpression', 'SetComprehensionExpression',
  'DictionaryComprehensionExpression', 'ComprehensionExpression']);
const isComp = (n) => COMPREHENSIONS.has(n.name) || (n.name === 'ArgList' && kids(n).some((c) => c.name === 'for'));
const UNPACK = new Set(['TupleExpression', 'ParenthesizedExpression', 'ArrayExpression']);

// Python's str.splitlines() line breaks.
const LINE_BREAKS = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
const splitLines = (s) => {
  const parts = s.split(LINE_BREAKS);
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
};
const pyStrip = (s) => s.replace(/^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/g, '');

// Python round(x, 1): exact value of the double, ties to even.
export function pyRound1(x) {
  if (!isFinite(x)) return x;
  const neg = x < 0;
  const s = Math.abs(x).toFixed(80);
  const [ip, fp] = s.split('.');
  const rest = fp.slice(1).replace(/0+$/, '');
  let tenths = Number(ip) * 10 + Number(fp[0]);
  const next = rest[0] || '0';
  if (next > '5' || (next === '5' && rest.length > 1)) tenths += 1;
  else if (next === '5' && tenths % 2 === 1) tenths += 1;
  const v = tenths / 10;
  return neg ? -v : v;
}

function kids(node) {
  const out = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}

export function parse(source) {
  const tree = parser.parse(source);
  let err = null;
  tree.iterate({ enter: (n) => { if (!err && n.type.isError) err = n.from; } });
  return { root: tree.topNode, err };
}

function lineOf(lineStarts, pos) {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

// End of the last real (non-comment) piece of a node, like Python's end_lineno.
function codeEnd(node) {
  const ch = kids(node).filter((c) => c.name !== 'Comment');
  if (!ch.length) return node.to;
  return codeEnd(ch[ch.length - 1]);
}

function walkAll(node, fn) { fn(node); for (const c of kids(node)) walkAll(c, fn); }

function maxNesting(root) {
  let max = 0;
  const walk = (node, depth) => {
    if (node.name === 'IfStatement') {
      let cur = depth + 1;
      max = Math.max(max, cur);
      for (const c of kids(node)) {
        if (c.name === 'elif') { cur += 1; max = Math.max(max, cur); continue; }
        walk(c, cur);
      }
      return;
    }
    const d = CONTROL.has(node.name) ? depth + 1 : depth;
    max = Math.max(max, d);
    for (const c of kids(node)) walk(c, d);
  };
  walk(root, 0);
  return max;
}

function cyclomatic(root) {
  let decisions = 0;
  walkAll(root, (n) => {
    const name = n.name;
    if (name === 'IfStatement') decisions += 1 + kids(n).filter((c) => c.name === 'elif').length;
    else if (name === 'ForStatement' || name === 'WhileStatement' || name === 'ConditionalExpression') decisions += 1;
    else if (name === 'TryStatement') decisions += kids(n).filter((c) => c.name === 'except').length;
    else if (name === 'and' || name === 'or') { if (n.parent && n.parent.name === 'BinaryExpression') decisions += 1; }
    else if (isComp(n)) decisions += kids(n).filter((c) => c.name === 'for' || c.name === 'if').length;
  });
  return 1 + decisions;
}

function duplicateLines(source) {
  const counts = new Map();
  for (const raw of splitLines(source)) {
    const line = pyStrip(raw).replace(/\s+/g, ' ');
    if (!line || line.startsWith('#')) continue;
    counts.set(line, (counts.get(line) || 0) + 1);
  }
  let dup = 0;
  for (const [line, n] of counts) if (n > 1 && [...line].length >= 12) dup += 1;
  return dup;
}

// Python ast.Name contexts: which VariableName nodes are stores, loads, or not names at all.
function unusedVariables(root, src, extraStores = []) {
  const assigned = [...extraStores];
  const used = new Set();
  const store = new Set();   // node.from of stored names
  const skip = new Set();    // node.from of identifiers that are not ast.Name
  const text = (n) => src.slice(n.from, n.to);

  const markStore = (n) => {
    if (n.name === 'VariableName') store.add(n.from);
    else if (UNPACK.has(n.name)) kids(n).forEach(markStore);
  };

  walkAll(root, (n) => {
    const ch = kids(n);
    if (n.name === 'ForStatement' || isComp(n)) {
      let inTarget = false;
      for (const c of ch) {
        if (c.name === 'for') inTarget = true;
        else if (c.name === 'in') inTarget = false;
        else if (inTarget) markStore(c);
      }
    }
    switch (n.name) {
      case 'AssignStatement': {
        const segs = [[]];
        for (const c of ch) { if (c.name === 'AssignOp') segs.push([]); else segs[segs.length - 1].push(c); }
        const targets = segs.length > 1 ? segs.slice(0, -1) : [segs[0]];
        for (const seg of targets) for (const c of seg) if (c.name !== 'TypeDef') markStore(c);
        break;
      }
      case 'UpdateStatement': if (ch[0]) markStore(ch[0]); break;
      case 'NamedExpression': if (ch[0]) markStore(ch[0]); break;
      case 'WithStatement':
        for (let i = 0; i < ch.length - 1; i++) if (ch[i].name === 'as') markStore(ch[i + 1]);
        break;
      case 'FunctionDefinition': case 'ClassDefinition': {
        const nameNode = ch.find((c) => c.name === 'VariableName');
        if (nameNode) skip.add(nameNode.from);
        if (n.name === 'FunctionDefinition') {
          const pl = ch.find((c) => c.name === 'ParamList');
          if (pl) {
            let starred = false, prevEnd = pl.from, prev = null;
            const pk = kids(pl);
            const slashAt = pk.findIndex((c, i) => src.slice(i ? pk[i - 1].to : pl.from, c.from).includes('/'));
            pk.forEach((c, i) => {
              if (c.name === '*' || c.name === '**') starred = true;
              if (c.name === 'VariableName' && !(prev && prev.name === 'AssignOp')) {
                skip.add(c.from);
                const posOnly = slashAt !== -1 && i < slashAt;
                if (!starred && !posOnly) used.add(text(c));
              }
              prev = c; prevEnd = c.to;
            });
          }
        }
        break;
      }
      case 'LambdaExpression': {
        const pl = ch.find((c) => c.name === 'ParamList');
        if (pl) { let prev = null; for (const c of kids(pl)) { if (c.name === 'VariableName' && !(prev && prev.name === 'AssignOp')) skip.add(c.from); prev = c; } }
        break;
      }
      case 'ArgList': {
        ch.forEach((c, i) => { if (c.name === 'VariableName' && ch[i + 1] && ch[i + 1].name === 'AssignOp') skip.add(c.from); });
        break;
      }
      case 'ImportStatement': case 'ScopeStatement': case 'DeleteStatement':
        walkAll(n, (d) => { if (d.name === 'VariableName') skip.add(d.from); });
        if (n.name === 'DeleteStatement') walkAll(n, (d) => { if (d.name === 'VariableName' && d.parent && d.parent.name !== 'DeleteStatement' && !UNPACK.has(d.parent.name)) skip.delete(d.from); });
        break;
      case 'TryStatement':
        for (let i = 0; i < ch.length - 1; i++) if (ch[i].name === 'as' && ch[i + 1].name === 'VariableName') skip.add(ch[i + 1].from);
        break;
      case 'CapturePattern': case 'KeywordPattern': case 'AsPattern': case 'StarPattern': case 'MappingPattern':
        for (const c of ch) if (c.name === 'VariableName') skip.add(c.from);
        break;
    }
  });

  walkAll(root, (n) => {
    if (n.name !== 'VariableName' || skip.has(n.from)) return;
    const id = text(n);
    if (store.has(n.from)) assigned.push(id); else used.add(id);
  });
  return [...new Set(assigned.filter((x) => !used.has(x) && !x.startsWith('_')))].sort();
}

// `with x as (a, b):` is valid Python that Lezer rejects. Swap the target for a same-length
// placeholder name (offsets and lines stay put) and remember the real target names.
function bracketWithTargets(src, extraStores) {
  const chars = src.split('');
  const re = /\bas\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < chars.length; i++) {
      if (chars[i] === '(') depth++;
      else if (chars[i] === ')' && --depth === 0) {
        const inner = src.slice(open + 1, i);
        if (/[\r\n]/.test(inner) || !/^\s*[:,]/.test(src.slice(i + 1))) break;
        for (const id of inner.match(/[A-Za-z_\u00c0-\uffff][\w\u00c0-\uffff]*/g) || []) extraStores.push(id);
        chars[open] = '_';
        for (let k = open + 1; k <= i; k++) chars[k] = ' ';
        break;
      }
    }
  }
  return chars.join('');
}


// Python's indentation rules (the tokenizer's INDENT/DEDENT checks). Returns the bad line number or null.
export function indentationError(src) {
  let i = 0, line = 1, depth = 0, quote = null, triple = false;
  const stack = [0];
  let expectIndent = false, lastSig = '', atLineStart = true, continued = false;
  const n = src.length;
  while (i <= n) {
    if (atLineStart && (quote || depth > 0 || continued)) { atLineStart = false; continued = false; }
    if (atLineStart) {
      let col = 0, j = i;
      while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\f')) { col = src[j] === '\t' ? (Math.floor(col / 8) + 1) * 8 : src[j] === '\f' ? 0 : col + 1; j++; }
      const ch = src[j];
      const blank = j >= n || ch === '\n' || ch === '\r' || ch === '#';
      if (!blank) {
        const top = stack[stack.length - 1];
        if (expectIndent) {
          if (col <= top) return line;
          stack.push(col);
        } else if (col > top) return line;
        else if (col < top) {
          while (stack.length > 1 && stack[stack.length - 1] > col) stack.pop();
          if (stack[stack.length - 1] !== col) return line;
        }
        expectIndent = false;
      }
      i = j;
      atLineStart = false;
      continue;
    }
    if (i >= n) break;
    const c = src[i];
    if (quote) {
      if (c === '\\') { if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (triple ? src.startsWith(quote.repeat(3), i) : c === quote) { i += triple ? 3 : 1; quote = null; lastSig = 'x'; continue; }
      if (c === '\n') { line++; if (!triple) { quote = null; atLineStart = true; continued = false; } }
      i++;
      continue;
    }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) { continued = true; i += src[i + 1] === '\r' ? 3 : 2; line++; atLineStart = true; continue; }
    if (c === '\n') {
      line++; i++;
      if (depth === 0) { if (lastSig === ':') expectIndent = true; lastSig = ''; }
      atLineStart = true; continued = false;
      continue;
    }
    if (c === '"' || c === "'") {
      triple = src.startsWith(c.repeat(3), i);
      quote = c; i += triple ? 3 : 1; continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    if (!/\s/.test(c)) lastSig = c;
    i++;
  }
  if (expectIndent) return line;
  return null;
}

export function analyzeCode(original) {
  if (!original || !pyStrip(original)) return { valid: false, error: 'Please provide Python source code.' };
  let extraStores = [];
  let source = original
    .replace(/\byield(?=[ \t]*(?:[)\]};#\r\n]|$))/g, 'yield 0')
    .replace(/(^|[^\w.])(\d+)\.(?=[^\w.]|$)/gm, '$1$2.0')
    .replace(/(\bcase\s+[\w.]+)\(\s*\)/g, '$1(_)');

  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\n' || (c === '\r' && source[i + 1] !== '\n')) lineStarts.push(i + 1);
  }

  let { root, err } = parse(source);
  if (err !== null && /\bas\s*\(/.test(source)) {
    const stores = [];
    const alt = bracketWithTargets(source, stores);
    const p2 = parse(alt);
    if (p2.err === null) { source = alt; root = p2.root; err = null; extraStores = stores; }
  }
  const badIndent = indentationError(original);
  if (err !== null || badIndent !== null) {
    let ln = err !== null ? lineOf(lineStarts, Math.min(err, Math.max(0, source.length - 1))) : badIndent;
    if (badIndent !== null && badIndent < ln) ln = badIndent;
    return {
      valid: false,
      error: `Syntax error on line ${ln}: invalid syntax`,
      metrics: null,
      issues: [{ severity: 'High', title: 'Invalid Python syntax', detail: `invalid syntax (line ${ln})` }],
    };
  }

  const lines = splitLines(original);
  const codeLines = lines.filter((l) => pyStrip(l) && !pyStrip(l).startsWith('#'));
  const functions = [], classes = [], imports = [];
  // Breadth-first, like Python's ast.walk, so lists come out in the same order.
  const walkBfs = (start, fn) => { const q = [start]; for (let k = 0; k < q.length; k++) { fn(q[k]); q.push(...kids(q[k])); } };
  walkBfs(root, (n) => {
    if (n.name === 'FunctionDefinition') functions.push(n);
    else if (n.name === 'ClassDefinition') classes.push(n);
    else if (n.name === 'ImportStatement') imports.push(n);
  });
  const lengths = [], longFunctions = [];
  for (const fn of functions) {
    const start = lineOf(lineStarts, fn.from);
    const end = lineOf(lineStarts, Math.max(fn.from, codeEnd(fn) - 1));
    const len = end - start + 1;
    lengths.push(len);
    if (len > 30) {
      const nm = kids(fn).find((c) => c.name === 'VariableName');
      longFunctions.push({ name: nm ? source.slice(nm.from, nm.to) : '?', lines: len });
    }
  }
  const complexity = cyclomatic(root);
  const duplication = duplicateLines(original);
  const unused = unusedVariables(root, source, extraStores);
  const nesting = maxNesting(root);
  const avgLen = lengths.length ? pyRound1(lengths.reduce((a, b) => a + b, 0) / lengths.length) : 0.0;

  const issues = [];
  if (complexity > 10) issues.push({ severity: 'High', title: 'High cyclomatic complexity', detail: `Approximate complexity is ${complexity}; consider simplifying conditional logic.` });
  else if (complexity > 6) issues.push({ severity: 'Medium', title: 'Moderate cyclomatic complexity', detail: `Approximate complexity is ${complexity}; consider breaking complex logic into smaller functions.` });
  if (duplication) issues.push({ severity: 'Medium', title: 'Repeated code detected', detail: `${duplication} repeated meaningful line pattern(s) were detected.` });
  if (longFunctions.length) issues.push({ severity: 'Medium', title: 'Long function detected', detail: `Function(s) over 30 lines: ${longFunctions.slice(0, 5).map((x) => x.name).join(', ')}.` });
  if (unused.length) issues.push({ severity: 'Low', title: 'Potentially unused variables', detail: `Review: ${unused.slice(0, 8).join(', ')}.` });
  if (nesting > 4) issues.push({ severity: 'High', title: 'Deep nesting', detail: `Maximum control-flow nesting is approximately ${nesting} levels.` });
  else if (nesting > 2) issues.push({ severity: 'Medium', title: 'Nested control flow', detail: `Maximum control-flow nesting is approximately ${nesting} levels.` });
  if (!issues.length) issues.push({ severity: 'Good', title: 'No major static issues detected', detail: 'The selected checks did not identify a major maintainability warning.' });

  let score = 100;
  score -= Math.max(0, complexity - 5) * 3;
  score -= duplication * 4;
  score -= longFunctions.length * 5;
  score -= unused.length * 2;
  score -= Math.max(0, nesting - 2) * 5;
  score = Math.max(0, Math.min(100, score));

  const metrics = {
    lines_of_code: codeLines.length, total_lines: lines.length, functions: functions.length,
    classes: classes.length, imports: imports.length, cyclomatic_complexity: complexity,
    code_duplication: duplication, unused_variables: unused.length, max_nesting: nesting,
    avg_function_length: avgLen, long_functions: longFunctions.length, health_score: score,
  };
  const features = {
    cyclomatic_complexity: complexity, code_duplication: duplication, unused_variables: unused.length,
    max_nesting: nesting, avg_function_length: avgLen, long_functions: longFunctions.length,
    lines_of_code: codeLines.length, functions: functions.length, classes: classes.length,
  };

  const recommendations = [];
  if (complexity > 6) recommendations.push('Reduce conditional complexity by extracting smaller functions or simplifying branches.');
  if (duplication) recommendations.push('Refactor repeated logic into reusable functions or modules.');
  if (longFunctions.length) recommendations.push('Break long functions into focused units with clear responsibilities.');
  if (unused.length) recommendations.push('Remove unused variables or confirm that they are intentionally retained.');
  if (nesting > 3) recommendations.push('Use guard clauses or helper functions to reduce deep nesting.');
  if (!recommendations.length) recommendations.push('Continue using clear naming, modular functions, and automated testing as the codebase evolves.');

  return { valid: true, metrics, features, issues, recommendations, unused_variables: unused, long_functions: longFunctions };
}

export class Forest {
  constructor(data) { this.features = data.features; this.classes = data.classes; this.trees = data.trees; }
  predict(features) {
    const x = this.features.map((f) => features[f]);
    const total = this.classes.map(() => 0);
    for (const t of this.trees) {
      let node = 0;
      while (t.left[node] !== -1) node = x[t.feature[node]] <= t.threshold[node] ? t.left[node] : t.right[node];
      t.proba[node].forEach((p, i) => { total[i] += p; });
    }
    const avg = total.map((v) => v / this.trees.length);
    let best = 0;
    for (let i = 1; i < avg.length; i++) if (avg[i] > avg[best]) best = i;
    const cls = this.classes[best];
    return { class: cls, label: cls === 0 ? 'Healthy' : 'Potentially Problematic', confidence: pyRound1(avg[best] * 100) };
  }
}

export function run(source, forest) {
  const result = analyzeCode(source);
  if (result.valid) result.ai = forest.predict(result.features);
  return result;
}
