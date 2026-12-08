/*
 * Small Python interpreter used by the WE-Forces judge.
 *
 * It really runs a small, documented subset of Python 3 in the browser, so a challenge can be
 * checked honestly without a server. It is not CPython: anything outside the subset returns
 * status "unsupported" with the line that stopped it, and the page tells the student to run the
 * code in a real Python environment.
 *
 * Supported: variables, input(), print(), int()/float()/str()/len()/range()/abs()/min()/max()/sum(),
 * arithmetic (+ - * / // % **), comparisons, and/or/not, if/elif/else, for-in over range()/lists,
 * while, break, continue, pass, lists with indexing and .append(), text with .split()/.strip()/
 * .upper()/.lower(), and # comments. One statement per line, blocks by indentation.
 *
 * Every run is bounded by a step budget, so no program can hang the page.
 */
(function (global) {
  'use strict';

  const STEP_LIMIT = 400000;
  const KEYWORDS = new Set([
    'if', 'elif', 'else', 'for', 'while', 'in', 'break', 'continue', 'pass',
    'and', 'or', 'not', 'True', 'False', 'None',
    'def', 'class', 'import', 'from', 'lambda', 'try', 'except', 'finally',
    'with', 'return', 'yield', 'global', 'nonlocal', 'assert', 'del', 'raise', 'async', 'await',
  ]);

  class PyError extends Error {
    constructor(kind, message, line) {
      super(message);
      this.kind = kind;
      this.line = line || 0;
    }
  }
  class BreakSignal {}
  class ContinueSignal {}

  function RangeValue(start, stop, step) {
    this.start = start;
    this.stop = stop;
    this.step = step;
    this.length = step > 0 ? Math.max(0, Math.ceil((stop - start) / step)) : Math.max(0, Math.ceil((start - stop) / -step));
  }
  RangeValue.prototype.at = function (i) { return this.start + i * this.step; };

  /* ---------------- tokenizer ---------------- */

  const OPS = ['**', '//', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=',
    '+', '-', '*', '/', '%', '(', ')', '[', ']', '{', '}', ',', ':', '.', '<', '>', '='];

  function stripComment(line) {
    let out = '';
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        out += ch;
        if (ch === '\\' && i + 1 < line.length) { out += line[i + 1]; i += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '#') break;
      if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
      out += ch;
    }
    if (quote) throw new PyError('unsupported', 'unterminated string literal', 0);
    return out;
  }

  function tokenizeLine(text, lineNo, toks) {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === ' ' || ch === '\t') { i += 1; continue; }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let value = '';
        let j = i + 1;
        let closed = false;
        while (j < text.length) {
          const c = text[j];
          if (c === '\\') {
            const n = text[j + 1];
            const map = { n: '\n', t: '\t', '\\': '\\', '"': '"', "'": "'" };
            value += Object.prototype.hasOwnProperty.call(map, n) ? map[n] : n;
            j += 2;
            continue;
          }
          if (c === quote) { closed = true; j += 1; break; }
          value += c;
          j += 1;
        }
        if (!closed) throw new PyError('unsupported', 'unterminated string literal', lineNo);
        toks.push({ t: 'str', v: value, line: lineNo });
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] || ''))) {
        let j = i;
        while (j < text.length && /[0-9._]/.test(text[j])) j += 1;
        const raw = text.slice(i, j).replace(/_/g, '');
        const num = Number(raw);
        if (!isFinite(num)) throw new PyError('unsupported', 'bad number "' + raw + '"', lineNo);
        toks.push({ t: 'num', v: num, line: lineNo });
        i = j;
        continue;
      }
      if (/[A-Za-z_\u0600-\u06FF]/.test(ch)) {
        let j = i;
        while (j < text.length && /[A-Za-z0-9_\u0600-\u06FF]/.test(text[j])) j += 1;
        toks.push({ t: 'name', v: text.slice(i, j), line: lineNo });
        i = j;
        continue;
      }
      let matched = null;
      for (let k = 0; k < OPS.length; k++) {
        if (text.startsWith(OPS[k], i)) { matched = OPS[k]; break; }
      }
      if (!matched) throw new PyError('unsupported', 'unexpected character "' + ch + '"', lineNo);
      toks.push({ t: 'op', v: matched, line: lineNo });
      i += matched.length;
    }
  }

  function lex(src) {
    const toks = [];
    const indents = [0];
    const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
    for (let n = 0; n < lines.length; n++) {
      const lineNo = n + 1;
      let text = stripComment(lines[n]).replace(/\s+$/, '');
      if (!text.trim()) continue;
      let width = 0;
      let k = 0;
      while (k < text.length && (text[k] === ' ' || text[k] === '\t')) {
        width += text[k] === '\t' ? 4 : 1;
        k += 1;
      }
      const body = text.slice(k);
      if (width > indents[indents.length - 1]) {
        indents.push(width);
        toks.push({ t: 'indent', v: width, line: lineNo });
      } else {
        while (width < indents[indents.length - 1]) {
          indents.pop();
          toks.push({ t: 'dedent', v: width, line: lineNo });
        }
        if (width !== indents[indents.length - 1]) {
          throw new PyError('unsupported', 'this line is indented to a level no block opened', lineNo);
        }
      }
      tokenizeLine(body, lineNo, toks);
      toks.push({ t: 'nl', v: '\n', line: lineNo });
    }
    while (indents.length > 1) { indents.pop(); toks.push({ t: 'dedent', v: 0, line: lines.length }); }
    toks.push({ t: 'end', v: '', line: lines.length });
    return toks;
  }

  /* ---------------- parser ---------------- */

  const BLOCKED = {
    def: 'def is outside the supported subset; keep the program at the top level',
    class: 'class is outside the supported subset',
    import: 'import is outside the supported subset',
    from: 'import is outside the supported subset',
    lambda: 'lambda is outside the supported subset',
    try: 'try/except is outside the supported subset',
    with: 'with is outside the supported subset',
    return: 'return is outside the supported subset; keep the program at the top level',
    yield: 'yield is outside the supported subset',
    global: 'global is outside the supported subset',
    assert: 'assert is outside the supported subset',
    del: 'del is outside the supported subset',
    raise: 'raise is outside the supported subset',
  };

  function parse(toks) {
    let p = 0;
    const peek = (o = 0) => toks[p + (o || 0)] || toks[toks.length - 1];
    const atOp = (v, o = 0) => peek(o).t === 'op' && peek(o).v === v;
    const atKw = (v, o = 0) => peek(o).t === 'name' && peek(o).v === v;
    const fail = (msg, tok) => { throw new PyError('unsupported', msg, (tok || peek()).line); };
    const eatOp = (v) => { if (atOp(v)) { p += 1; return true; } return false; };
    const eatKw = (v) => { if (atKw(v)) { p += 1; return true; } return false; };
    const expectOp = (v) => { if (!atOp(v)) fail('expected "' + v + '" but found "' + (peek().v || 'end of code') + '"'); p += 1; };
    const skipNl = () => { while (peek().t === 'nl') p += 1; };

    function parseProgram() {
      const body = [];
      skipNl();
      while (peek().t !== 'end') {
        if (peek().t === 'indent') fail('unexpected indent');
        body.push(parseStmt());
        skipNl();
      }
      return body;
    }

    function parseBlock() {
      if (peek().t !== 'nl') fail('expected a new line after ":"');
      skipNl();
      if (peek().t !== 'indent') fail('expected an indented block');
      p += 1;
      const body = [];
      skipNl();
      while (peek().t !== 'dedent' && peek().t !== 'end') {
        body.push(parseStmt());
        skipNl();
      }
      if (peek().t === 'dedent') p += 1;
      return body;
    }

    function parseStmt() {
      const tok = peek();
      if (tok.t === 'name' && Object.prototype.hasOwnProperty.call(BLOCKED, tok.v)) fail(BLOCKED[tok.v], tok);
      if (atKw('if')) return parseIf();
      if (atKw('while')) return parseWhile();
      if (atKw('for')) return parseFor();
      if (atKw('break')) { p += 1; endStmt(); return { k: 'break', line: tok.line }; }
      if (atKw('continue')) { p += 1; endStmt(); return { k: 'continue', line: tok.line }; }
      if (atKw('pass')) { p += 1; endStmt(); return { k: 'pass', line: tok.line }; }
      if (atKw('elif') || atKw('else')) fail('"' + tok.v + '" without a matching if', tok);
      return parseSimple();
    }

    function endStmt() {
      if (peek().t === 'nl') { p += 1; return; }
      if (peek().t === 'end' || peek().t === 'dedent') return;
      fail('unexpected "' + (peek().v || 'end of code') + '" after the statement');
    }

    function parseIf() {
      const line = peek().line;
      p += 1;
      const branches = [];
      let cond = parseExpr();
      expectOp(':');
      branches.push({ cond: cond, body: parseBlock() });
      let elseBody = null;
      while (atKw('elif')) {
        p += 1;
        cond = parseExpr();
        expectOp(':');
        branches.push({ cond: cond, body: parseBlock() });
      }
      if (atKw('else')) {
        p += 1;
        expectOp(':');
        elseBody = parseBlock();
      }
      return { k: 'if', branches: branches, elseBody: elseBody, line: line };
    }

    function parseWhile() {
      const line = peek().line;
      p += 1;
      const cond = parseExpr();
      expectOp(':');
      return { k: 'while', cond: cond, body: parseBlock(), line: line };
    }

    function parseFor() {
      const line = peek().line;
      p += 1;
      if (peek().t !== 'name' || KEYWORDS.has(peek().v)) fail('expected a loop variable after for');
      const name = peek().v;
      p += 1;
      if (!eatKw('in')) fail('expected "in" after the loop variable');
      const iter = parseExpr();
      expectOp(':');
      return { k: 'for', name: name, iter: iter, body: parseBlock(), line: line };
    }

    function parseSimple() {
      const line = peek().line;
      if (peek().t === 'name' && !KEYWORDS.has(peek().v) && atOp('=', 1)) {
        const name = peek().v;
        p += 2;
        const value = parseExpr();
        endStmt();
        return { k: 'assign', name: name, value: value, line: line };
      }
      if (peek().t === 'name' && !KEYWORDS.has(peek().v) && peek(1).t === 'op' && ['+=', '-=', '*=', '/=', '%='].indexOf(peek(1).v) > -1) {
        const name = peek().v;
        const op = peek(1).v.slice(0, 1);
        p += 2;
        const value = parseExpr();
        endStmt();
        return { k: 'aug', name: name, op: op, value: value, line: line };
      }
      const expr = parseExpr();
      if (atOp('=')) fail('cannot assign to this expression');
      endStmt();
      return { k: 'expr', expr: expr, line: line };
    }

    function parseExpr() { return parseOr(); }

    function parseOr() {
      let left = parseAnd();
      while (atKw('or')) {
        p += 1;
        left = { k: 'bool', op: 'or', left: left, right: parseAnd(), line: left.line };
      }
      return left;
    }
    function parseAnd() {
      let left = parseNot();
      while (atKw('and')) {
        p += 1;
        left = { k: 'bool', op: 'and', left: left, right: parseNot(), line: left.line };
      }
      return left;
    }
    function parseNot() {
      if (atKw('not')) {
        const line = peek().line;
        p += 1;
        return { k: 'unary', op: 'not', operand: parseNot(), line: line };
      }
      return parseCompare();
    }
    function parseCompare() {
      let left = parseAdd();
      const ops = ['==', '!=', '<', '<=', '>', '>='];
      let guard = 0;
      while (peek().t === 'op' && ops.indexOf(peek().v) > -1) {
        const op = peek().v;
        p += 1;
        const right = parseAdd();
        left = { k: 'compare', op: op, left: left, right: right, line: left.line };
        guard += 1;
        if (guard > 1) fail('chained comparisons are outside the supported subset');
      }
      return left;
    }
    function binaryLevel(ops, next) {
      return function () {
        let left = next();
        while (peek().t === 'op' && ops.indexOf(peek().v) > -1) {
          const op = peek().v;
          p += 1;
          left = { k: 'bin', op: op, left: left, right: next(), line: left.line };
        }
        return left;
      };
    }
    const parseAdd = binaryLevel(['+', '-'], () => parseMul());
    const parseMul = binaryLevel(['*', '/', '//', '%'], () => parseUnary());

    function parseUnary() {
      if (atOp('-')) { const line = peek().line; p += 1; return { k: 'unary', op: '-', operand: parseUnary(), line: line }; }
      if (atOp('+')) { p += 1; return parseUnary(); }
      return parsePower();
    }
    function parsePower() {
      const base = parsePostfix();
      if (atOp('**')) { p += 1; return { k: 'bin', op: '**', left: base, right: parseUnary(), line: base.line }; }
      return base;
    }
    function parsePostfix() {
      let node = parsePrimary();
      for (;;) {
        if (atOp('[')) {
          const line = peek().line;
          p += 1;
          const index = parseExpr();
          expectOp(']');
          node = { k: 'index', obj: node, index: index, line: line };
          continue;
        }
        if (atOp('.')) {
          const line = peek().line;
          p += 1;
          if (peek().t !== 'name') fail('expected a method name after "."');
          const name = peek().v;
          p += 1;
          if (!atOp('(')) fail('member access is outside the supported subset; only method calls such as .split() are allowed');
          const args = parseArgs();
          node = { k: 'method', obj: node, name: name, args: args, line: line };
          continue;
        }
        break;
      }
      return node;
    }
    function parseArgs() {
      expectOp('(');
      const args = [];
      if (!atOp(')')) {
        for (;;) {
          if (peek().t === 'name' && atOp('=', 1)) fail('keyword arguments are outside the supported subset');
          args.push(parseExpr());
          if (!eatOp(',')) break;
          if (atOp(')')) break;
        }
      }
      expectOp(')');
      return args;
    }
    function parsePrimary() {
      const tok = peek();
      if (tok.t === 'num') { p += 1; return { k: 'num', v: tok.v, line: tok.line }; }
      if (tok.t === 'str') { p += 1; return { k: 'str', v: tok.v, line: tok.line }; }
      if (tok.t === 'name') {
        if (tok.v === 'True') { p += 1; return { k: 'const', v: true, line: tok.line }; }
        if (tok.v === 'False') { p += 1; return { k: 'const', v: false, line: tok.line }; }
        if (tok.v === 'None') { p += 1; return { k: 'const', v: null, line: tok.line }; }
        if (KEYWORDS.has(tok.v)) fail('unsupported expression at "' + tok.v + '"', tok);
        p += 1;
        if (atOp('(')) return { k: 'call', name: tok.v, args: parseArgs(), line: tok.line };
        return { k: 'name', name: tok.v, line: tok.line };
      }
      if (atOp('(')) {
        p += 1;
        const inner = parseExpr();
        if (atOp(',')) fail('tuples are outside the supported subset');
        expectOp(')');
        return inner;
      }
      if (atOp('[')) {
        const line = tok.line;
        p += 1;
        const items = [];
        if (!atOp(']')) {
          for (;;) {
            if (atOp(']')) break;
            items.push(parseExpr());
            if (!eatOp(',')) break;
          }
        }
        expectOp(']');
        return { k: 'list', items: items, line: line };
      }
      if (atOp('{')) fail('dicts and sets are outside the supported subset');
      fail('unsupported expression at "' + (tok.v || 'end of code') + '"', tok);
    }

    return parseProgram();
  }

  /* ---------------- runtime ---------------- */

  function typeName(value) {
    if (value === null) return 'None';
    if (typeof value === 'boolean') return 'bool';
    if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
    if (typeof value === 'string') return 'str';
    if (Array.isArray(value)) return 'list';
    if (value instanceof RangeValue) return 'range';
    return 'value';
  }

  function format(value) {
    if (value === null) return 'None';
    if (value === true) return 'True';
    if (value === false) return 'False';
    if (typeof value === 'number') {
      if (!isFinite(value)) return value > 0 ? 'inf' : '-inf';
      return String(value);
    }
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return '[' + value.map(function (item) { return format(item); }).join(', ') + ']';
    if (value instanceof RangeValue) return 'range(' + value.start + ', ' + value.stop + (value.step !== 1 ? ', ' + value.step : '') + ')';
    return String(value);
  }

  function toNumber(value, line, what) {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number') return value;
    throw new PyError('runtime', what + ' needs a number, not ' + typeName(value), line);
  }

  function runPython(source, inputText) {
    const code = String(source === undefined || source === null ? '' : source);
    if (!code.trim()) return { status: 'unsupported', output: '', line: 0, message: 'no code' };
    let steps = 0;
    const out = [];
    const inputLines = String(inputText === undefined || inputText === null ? '' : inputText).replace(/\r\n?/g, '\n').split('\n');
    let inputAt = 0;
    const vars = new Map();
    let budgetLine = 0;

    const tick = (line) => {
      steps += 1;
      budgetLine = line || budgetLine;
      if (steps > STEP_LIMIT) throw new PyError('timeout', 'the program ran too long and was stopped', budgetLine);
    };

    function lookup(name, line) {
      if (!vars.has(name)) throw new PyError('runtime', 'name "' + name + '" is not defined', line);
      return vars.get(name);
    }

    function readInput(line) {
      if (inputAt >= inputLines.length) {
        throw new PyError('runtime', 'the program asked for more input than the test provides', line);
      }
      const value = inputLines[inputAt];
      inputAt += 1;
      return value;
    }

    function callBuiltin(name, args, line) {
      switch (name) {
        case 'input':
          if (args.length > 1) throw new PyError('runtime', 'input() takes at most one prompt', line);
          return readInput(line);
        case 'print': {
          const text = args.map(function (value) { return format(value); }).join(' ');
          out.push(text);
          return null;
        }
        case 'int': {
          if (!args.length) return 0;
          const value = args[0];
          if (typeof value === 'number') return Math.trunc(value);
          if (typeof value === 'boolean') return value ? 1 : 0;
          if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!/^[+-]?\d+$/.test(trimmed)) {
              throw new PyError('runtime', 'int() cannot read "' + trimmed + '" as a whole number', line);
            }
            return parseInt(trimmed, 10);
          }
          throw new PyError('runtime', 'int() cannot read a ' + typeName(value), line);
        }
        case 'float': {
          if (!args.length) return 0;
          const value = args[0];
          const num = typeof value === 'string' ? Number(value.trim()) : Number(value);
          if (!isFinite(num)) throw new PyError('runtime', 'float() cannot read "' + format(value) + '"', line);
          return num;
        }
        case 'str': return args.length ? format(args[0]) : '';
        case 'bool': return args.length ? Boolean(args[0]) : false;
        case 'len': {
          const value = args[0];
          if (typeof value === 'string' || Array.isArray(value)) return value.length;
          if (value instanceof RangeValue) return value.length;
          throw new PyError('runtime', 'len() cannot measure a ' + typeName(value), line);
        }
        case 'range': {
          const nums = args.map(function (value) { return Math.trunc(toNumber(value, line, 'range()')); });
          if (nums.length === 1) return new RangeValue(0, nums[0], 1);
          if (nums.length === 2) return new RangeValue(nums[0], nums[1], 1);
          if (nums.length === 3) {
            if (nums[2] === 0) throw new PyError('runtime', 'range() step cannot be zero', line);
            return new RangeValue(nums[0], nums[1], nums[2]);
          }
          throw new PyError('runtime', 'range() takes 1 to 3 arguments', line);
        }
        case 'abs': return Math.abs(toNumber(args[0], line, 'abs()'));
        case 'round': {
          const value = toNumber(args[0], line, 'round()');
          const digits = args.length > 1 ? Math.trunc(toNumber(args[1], line, 'round()')) : 0;
          const factor = Math.pow(10, digits);
          return Math.round(value * factor) / factor;
        }
        case 'min':
        case 'max': {
          let list = args;
          if (args.length === 1 && Array.isArray(args[0])) list = args[0];
          if (!list.length) throw new PyError('runtime', name + '() needs at least one value', line);
          let best = list[0];
          for (let i = 1; i < list.length; i++) {
            const candidate = list[i];
            if (typeof best !== typeof candidate || Array.isArray(candidate)) {
              throw new PyError('runtime', name + '() works on numbers or text only', line);
            }
            if (name === 'min' ? candidate < best : candidate > best) best = candidate;
          }
          return best;
        }
        case 'sum': {
          const list = Array.isArray(args[0]) ? args[0] : args;
          let total = 0;
          for (let i = 0; i < list.length; i++) total += toNumber(list[i], line, 'sum()');
          return total;
        }
        case 'sorted': throw new PyError('unsupported', 'sorted() is outside the supported subset', line);
        default:
          throw new PyError('unsupported', name + '() is not a supported function', line);
      }
    }

    function callMethod(node, line) {
      const target = evaluate(node.obj, line);
      const args = node.args.map(function (arg) { return evaluate(arg, line); });
      const name = node.name;
      if (typeof target === 'string') {
        if (name === 'split') {
          if (!args.length || args[0] === null || args[0] === undefined) {
            const trimmed = target.trim();
            return trimmed ? trimmed.split(/\s+/) : [];
          }
          const sep = String(args[0]);
          if (!sep) throw new PyError('runtime', 'split() needs a non-empty separator', line);
          return target.split(sep);
        }
        if (name === 'strip') return target.trim();
        if (name === 'upper') return target.toUpperCase();
        if (name === 'lower') return target.toLowerCase();
        if (name === 'replace') return target.split(String(args[0])).join(String(args[1]));
        if (name === 'startswith') return target.startsWith(String(args[0]));
        if (name === 'endswith') return target.endsWith(String(args[0]));
        if (name === 'join') {
          const list = args[0];
          if (!Array.isArray(list)) throw new PyError('runtime', 'join() needs a list', line);
          return list.map(function (item) { return format(item); }).join(target);
        }
        throw new PyError('unsupported', 'text method .' + name + '() is outside the supported subset', line);
      }
      if (Array.isArray(target)) {
        if (name === 'append') { target.push(args[0]); return null; }
        if (name === 'sort') {
          const numeric = target.every(function (item) { return typeof item === 'number'; });
          const text = target.every(function (item) { return typeof item === 'string'; });
          if (!numeric && !text) throw new PyError('runtime', 'sort() works on numbers or text only', line);
          target.sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; });
          return null;
        }
        if (name === 'reverse') { target.reverse(); return null; }
        if (name === 'count') return target.filter(function (item) { return item === args[0]; }).length;
        if (name === 'index') return target.indexOf(args[0]);
        throw new PyError('unsupported', 'list method .' + name + '() is outside the supported subset', line);
      }
      throw new PyError('unsupported', '.' + name + '() is outside the supported subset', line);
    }

    function evaluate(node, line) {
      tick(line || node.line);
      switch (node.k) {
        case 'num': return node.v;
        case 'str': return node.v;
        case 'const': return node.v;
        case 'name': return lookup(node.name, node.line);
        case 'list': return node.items.map(function (item) { return evaluate(item, node.line); });
        case 'index': {
          const target = evaluate(node.obj, node.line);
          const index = Math.trunc(toNumber(evaluate(node.index, node.line), node.line, 'an index'));
          if (typeof target === 'string') {
            const i = index < 0 ? target.length + index : index;
            if (i < 0 || i >= target.length) throw new PyError('runtime', 'index ' + index + ' is outside the text', node.line);
            return target[i];
          }
          if (Array.isArray(target)) {
            const i = index < 0 ? target.length + index : index;
            if (i < 0 || i >= target.length) throw new PyError('runtime', 'index ' + index + ' is outside the list', node.line);
            return target[i];
          }
          throw new PyError('unsupported', 'indexing something that is not a list or text', node.line);
        }
        case 'call': return callBuiltin(node.name, node.args.map(function (arg) { return evaluate(arg, node.line); }), node.line);
        case 'method': return callMethod(node, node.line);
        case 'unary': {
          const value = evaluate(node.operand, node.line);
          if (node.op === 'not') return !value;
          return -toNumber(value, node.line, 'a minus sign');
        }
        case 'bool': {
          const left = evaluate(node.left, node.line);
          if (node.op === 'and') return left ? evaluate(node.right, node.line) : left;
          return left ? left : evaluate(node.right, node.line);
        }
        case 'compare': {
          const left = evaluate(node.left, node.line);
          const right = evaluate(node.right, node.line);
          if (node.op === '==') return left === right;
          if (node.op === '!=') return left !== right;
          const pair = [left, right];
          const numbers = pair.every(function (v) { return typeof v === 'number' || typeof v === 'boolean'; });
          const texts = pair.every(function (v) { return typeof v === 'string'; });
          if (!numbers && !texts) {
            throw new PyError('runtime', 'cannot compare ' + typeName(left) + ' with ' + typeName(right), node.line);
          }
          if (node.op === '<') return left < right;
          if (node.op === '<=') return left <= right;
          if (node.op === '>') return left > right;
          return left >= right;
        }
        case 'bin': {
          const left = evaluate(node.left, node.line);
          const right = evaluate(node.right, node.line);
          if (node.op === '+' && typeof left === 'string' && typeof right === 'string') return left + right;
          if (node.op === '+' && Array.isArray(left) && Array.isArray(right)) return left.concat(right);
          if (node.op === '*' && typeof left === 'string' && typeof right === 'number') return left.repeat(Math.max(0, Math.trunc(right)));
          if (node.op === '*' && Array.isArray(left) && typeof right === 'number') {
            const copy = [];
            for (let i = 0; i < Math.max(0, Math.trunc(right)); i++) copy.push.apply(copy, left);
            return copy;
          }
          const a = toNumber(left, node.line, 'arithmetic');
          const b = toNumber(right, node.line, 'arithmetic');
          if (node.op === '+') return a + b;
          if (node.op === '-') return a - b;
          if (node.op === '*') return a * b;
          if (node.op === '/') {
            if (b === 0) throw new PyError('runtime', 'division by zero', node.line);
            return a / b;
          }
          if (node.op === '//') {
            if (b === 0) throw new PyError('runtime', 'division by zero', node.line);
            return Math.floor(a / b);
          }
          if (node.op === '%') {
            if (b === 0) throw new PyError('runtime', 'division by zero', node.line);
            return ((a % b) + b) % b;
          }
          if (node.op === '**') return Math.pow(a, b);
          throw new PyError('unsupported', 'unsupported operator ' + node.op, node.line);
        }
        default:
          throw new PyError('unsupported', 'unsupported expression', node.line);
      }
    }

    function runBody(body) {
      for (let i = 0; i < body.length; i++) exec(body[i]);
    }

    function exec(node) {
      tick(node.line);
      switch (node.k) {
        case 'assign': vars.set(node.name, evaluate(node.value, node.line)); return;
        case 'aug': {
          const current = lookup(node.name, node.line);
          const value = evaluate(node.value, node.line);
          const fake = { k: 'bin', op: node.op, left: { k: 'const', v: current, line: node.line }, right: { k: 'const', v: value, line: node.line }, line: node.line };
          vars.set(node.name, evaluate(fake, node.line));
          return;
        }
        case 'expr': evaluate(node.expr, node.line); return;
        case 'if': {
          for (let i = 0; i < node.branches.length; i++) {
            if (evaluate(node.branches[i].cond, node.line)) { runBody(node.branches[i].body); return; }
          }
          if (node.elseBody) runBody(node.elseBody);
          return;
        }
        case 'while': {
          let guard = 0;
          while (evaluate(node.cond, node.line)) {
            guard += 1;
            if (guard > STEP_LIMIT) throw new PyError('timeout', 'the program ran too long and was stopped', node.line);
            try { runBody(node.body); } catch (err) {
              if (err instanceof BreakSignal) break;
              if (err instanceof ContinueSignal) continue;
              throw err;
            }
          }
          return;
        }
        case 'for': {
          const iterable = evaluate(node.iter, node.line);
          const loopLine = node.line;
          if (iterable instanceof RangeValue) {
            for (let i = 0; i < iterable.length; i++) {
              tick(loopLine);
              vars.set(node.name, iterable.at(i));
              try { runBody(node.body); } catch (err) {
                if (err instanceof BreakSignal) break;
                if (err instanceof ContinueSignal) continue;
                throw err;
              }
            }
            return;
          }
          if (!Array.isArray(iterable)) {
            if (typeof iterable === 'string') {
              for (let i = 0; i < iterable.length; i++) {
                vars.set(node.name, iterable[i]);
                try { runBody(node.body); } catch (err) {
                  if (err instanceof BreakSignal) break;
                  if (err instanceof ContinueSignal) continue;
                  throw err;
                }
              }
              return;
            }
            throw new PyError('runtime', 'a for loop needs range(), a list or text, not ' + typeName(iterable), node.line);
          }
          const copy = iterable.slice();
          for (let i = 0; i < copy.length; i++) {
            tick(loopLine);
            vars.set(node.name, copy[i]);
            try { runBody(node.body); } catch (err) {
              if (err instanceof BreakSignal) break;
              if (err instanceof ContinueSignal) continue;
              throw err;
            }
          }
          return;
        }
        case 'break': throw new BreakSignal();
        case 'continue': throw new ContinueSignal();
        case 'pass': return;
        default:
          throw new PyError('unsupported', 'unsupported statement', node.line);
      }
    }

    try {
      const program = parse(lex(code));
      runBody(program);
      return { status: 'ok', output: out.join('\n'), line: 0, message: '' };
    } catch (err) {
      if (err instanceof BreakSignal) return { status: 'runtime', output: out.join('\n'), line: 0, message: 'break outside a loop' };
      if (err instanceof ContinueSignal) return { status: 'runtime', output: out.join('\n'), line: 0, message: 'continue outside a loop' };
      if (err instanceof PyError) {
        return { status: err.kind, output: out.join('\n'), line: err.line, message: err.message };
      }
      if (err instanceof RangeError) {
        return { status: 'timeout', output: out.join('\n'), line: budgetLine, message: 'the program ran too long and was stopped' };
      }
      return { status: 'runtime', output: out.join('\n'), line: 0, message: String(err && err.message ? err.message : err) };
    }
  }

  function normalizeOutput(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(function (line) { return line.replace(/[ \t]+/g, ' ').trim(); })
      .filter(function (line, index, all) { return !(line === '' && index === all.length - 1); })
      .join('\n');
  }

  global.WFPy = { run: runPython, normalize: normalizeOutput };
  if (typeof module !== 'undefined' && module.exports) module.exports = { run: runPython, normalize: normalizeOutput };
})(typeof window !== 'undefined' ? window : globalThis);
