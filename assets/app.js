/*
 * Mini C++ interpreter used by the WE-Forces judge.
 *
 * It really executes a small, documented subset of C++ in the browser, so a challenge can be
 * checked honestly without a server. It is not a compiler and never claims to be: anything
 * outside the subset returns status "unsupported" with the line that stopped it, and the page
 * tells the student to run the code in a real compiler.
 *
 * Supported: int/long/short/unsigned/double/float/bool/char/string declarations, fixed-size
 * arrays, cin >>, cout << (with endl), if/else, for, while, break, continue, return,
 * + - * / %, comparisons, && || !, ++ --, and compound assignment.
 *
 * Every run is bounded by a step budget, so no program can hang the page.
 */

const TYPE_WORDS = new Set([
    'int', 'long', 'short', 'unsigned', 'signed', 'double', 'float', 'bool', 'char',
    'string', 'auto', 'const', 'void', 'size_t', 'static',
]);

const STEP_LIMIT = 400000;

class CppError extends Error {
    constructor(kind, message, line) {
        super(message);
        this.kind = kind;
        this.line = line;
    }
}

class BreakSignal {}
class ContinueSignal {}

function lex(src) {
    const toks = [];
    let i = 0;
    let line = 1;
    let col = 1;
    const push = (t, v) => toks.push({ t, v, line, col });

    while (i < src.length) {
        const c = src[i];
        if (c === '\n') { i += 1; line += 1; col = 1; continue; }
        if (c === ' ' || c === '\t' || c === '\r') { i += 1; col += 1; continue; }
        if (c === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') i += 1;
            continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            i += 2;
            while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
                if (src[i] === '\n') line += 1;
                i += 1;
            }
            i += 2;
            continue;
        }
        if (c === '#') {
            while (i < src.length && src[i] !== '\n') i += 1;
            continue;
        }
        if (c >= '0' && c <= '9') {
            let s = '';
            while (i < src.length && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.')) { s += src[i]; i += 1; }
            push('num', s);
            continue;
        }
        if (/[A-Za-z_]/.test(c)) {
            let s = '';
            while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) { s += src[i]; i += 1; }
            push('id', s);
            continue;
        }
        if (c === '"' || c === "'") {
            const quote = c;
            i += 1;
            let s = '';
            while (i < src.length && src[i] !== quote) {
                if (src[i] === '\\') {
                    const n = src[i + 1];
                    s += n === 'n' ? '\n' : n === 't' ? '\t' : n === '0' ? '\0' : n === '\\' ? '\\' : n;
                    i += 2;
                } else {
                    s += src[i];
                    i += 1;
                }
            }
            if (i >= src.length) throw new CppError('unsupported', 'unterminated string literal', line);
            i += 1;
            push(quote === '"' ? 'str' : 'char', s);
            continue;
        }
        const three = src.substr(i, 3);
        if (three === '<<=' || three === '>>=') { push('op', three); i += 3; col += 3; continue; }
        const two = src.substr(i, 2);
        if (['<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '::'].includes(two)) {
            push('op', two);
            i += 2;
            col += 2;
            continue;
        }
        push('punct', c);
        i += 1;
        col += 1;
    }
    toks.push({ t: 'eof', v: '', line, col });
    return toks;
}

function parseProgram(toks) {
    let p = 0;
    const peek = (o = 0) => toks[p + o] || toks[toks.length - 1];
    const at = (v, o = 0) => {
        const tok = peek(o);
        if (tok.t === 'str' || tok.t === 'char') return false;
        return tok.v === v;
    };
    const fail = (msg, tok) => { throw new CppError('unsupported', msg, (tok || peek()).line); };
    const eat = (v) => { if (at(v)) { p += 1; return true; } return false; };
    const expect = (v) => { if (!at(v)) fail(`expected "${v}" but found "${peek().v || 'end of code'}"`); p += 1; };

    function parseTypeName() {
        const parts = [];
        while (TYPE_WORDS.has(peek().v) && TYPE_WORDS.has(peek(1).v)) { parts.push(peek().v); p += 1; }
        if (!TYPE_WORDS.has(peek().v)) fail(`unknown type "${peek().v || 'end of code'}"`);
        parts.push(peek().v);
        p += 1;
        return parts.join(' ');
    }

    function isTypeStart() {
        return peek().t === 'id' && TYPE_WORDS.has(peek().v);
    }

    function parseDecl() {
        const typeName = parseTypeName();
        const decls = [];
        do {
            if (at('*') || at('&')) fail('pointers and references are outside the supported subset');
            if (peek().t !== 'id') fail(`expected a variable name but found "${peek().v || 'end of code'}"`);
            const name = peek().v;
            p += 1;
            let size = null;
            let init = null;
            if (eat('[')) { size = parseExpr(); expect(']'); }
            if (eat('=')) init = at('{') ? parseInitList() : parseExpr();
            decls.push({ name, size, init, typeName });
        } while (eat(','));
        expect(';');
        return { k: 'decl', decls };
    }

    function parseInitList() {
        expect('{');
        const items = [];
        if (!at('}')) {
            do { items.push(parseExpr()); } while (eat(','));
        }
        expect('}');
        return { k: 'initlist', items };
    }

    function parseBlock() {
        expect('{');
        const body = [];
        while (!at('}')) {
            if (peek().t === 'eof') fail('a "{" is never closed');
            body.push(parseStmt());
        }
        expect('}');
        return { k: 'block', body };
    }

    function parseStmt() {
        if (at('{')) return parseBlock();
        if (eat(';')) return { k: 'empty' };
        if (peek().t === 'id') {
            const word = peek().v;
            if (word === 'if') {
                p += 1;
                expect('(');
                const test = parseExpr();
                expect(')');
                const cons = parseStmt();
                let alt = null;
                if (eat('else')) alt = parseStmt();
                return { k: 'if', test, cons, alt };
            }
            if (word === 'for') {
                p += 1;
                expect('(');
                let init = null;
                if (isTypeStart()) {
                    init = parseDecl();
                } else if (!at(';')) {
                    init = { k: 'expr', e: parseExpr() };
                    expect(';');
                } else {
                    expect(';');
                }
                const test = at(';') ? null : parseExpr();
                expect(';');
                const step = at(')') ? null : parseExpr();
                expect(')');
                const body = parseStmt();
                return { k: 'for', init, test, step, body };
            }
            if (word === 'while') {
                p += 1;
                expect('(');
                if (at('cin')) fail('reading a stream inside a condition is outside the supported subset');
                const test = parseExpr();
                expect(')');
                return { k: 'while', test, body: parseStmt() };
            }
            if (word === 'do') fail('do/while is outside the supported subset');
            if (word === 'switch') fail('switch is outside the supported subset');
            if (word === 'return') {
                p += 1;
                const value = at(';') ? null : parseExpr();
                expect(';');
                return { k: 'return', value };
            }
            if (word === 'break') { p += 1; expect(';'); return { k: 'break' }; }
            if (word === 'continue') { p += 1; expect(';'); return { k: 'continue' }; }
            if (word === 'using') { while (!at(';') && peek().t !== 'eof') p += 1; expect(';'); return { k: 'empty' }; }
            if (word === 'cout' || (word === 'std' && at('::', 1) && peek(2).v === 'cout')) {
                if (word === 'std') p += 2;
                p += 1;
                const args = [];
                while (at('<<')) {
                    p += 1;
                    if ((peek().t === 'id' && peek().v === 'endl') || (peek().t === 'id' && peek().v === 'std' && peek(1).v === '::' && peek(2).v === 'endl')) {
                        p += peek().v === 'std' ? 3 : 1;
                        args.push({ k: 'endl' });
                        continue;
                    }
                    if (peek().t === 'id' && (peek().v === 'fixed' || peek().v === 'setprecision')) {
                        fail('stream manipulators such as fixed and setprecision are outside the supported subset');
                    }
                    args.push({ k: 'expr', e: parseExpr() });
                }
                expect(';');
                return { k: 'cout', args };
            }
            if (word === 'cin' || (word === 'std' && at('::', 1) && peek(2).v === 'cin')) {
                if (word === 'std') p += 2;
                p += 1;
                const targets = [];
                while (at('>>')) {
                    p += 1;
                    targets.push(parsePostfix());
                }
                expect(';');
                return { k: 'cin', targets };
            }
            if (isTypeStart()) return parseDecl();
        }
        const e = parseExpr();
        expect(';');
        return { k: 'expr', e };
    }

    function parseExpr() { return parseAssign(); }

    function parseAssign() {
        const left = parseLogicalOr();
        const op = peek().v;
        if (['=', '+=', '-=', '*=', '/=', '%='].includes(op)) {
            p += 1;
            const value = parseAssign();
            return { k: 'assign', op, target: left, value };
        }
        return left;
    }

    function binaryLevel(ops, next) {
        return function parseLevel() {
            let left = next();
            while (ops.includes(peek().v)) {
                const op = peek().v;
                p += 1;
                const right = next();
                left = { k: 'bin', op, l: left, r: right };
            }
            return left;
        };
    }

    const parseMul = binaryLevel(['*', '/', '%'], () => parseUnary());
    const parseAdd = binaryLevel(['+', '-'], parseMul);
    const parseRel = binaryLevel(['<', '<=', '>', '>='], parseAdd);
    const parseEq = binaryLevel(['==', '!='], parseRel);
    const parseAnd = binaryLevel(['&&'], parseEq);
    const parseLogicalOr = binaryLevel(['||'], parseAnd);

    function parseUnary() {
        const v = peek().t === 'str' || peek().t === 'char' ? '' : peek().v;
        if (v === '-' || v === '+' || v === '!') {
            p += 1;
            return { k: 'un', op: v, e: parseUnary() };
        }
        if (v === '++' || v === '--') {
            p += 1;
            return { k: 'update', op: v, target: parseUnary(), prefix: true };
        }
        return parsePostfix();
    }

    function parsePostfix() {
        let node = parsePrimary();
        for (;;) {
            if (at('[')) {
                p += 1;
                const idx = parseExpr();
                expect(']');
                node = { k: 'index', base: node, idx };
                continue;
            }
            if (at('++') || at('--')) {
                node = { k: 'update', op: peek().v, target: node, prefix: false };
                p += 1;
                continue;
            }
            if (at('(')) fail('calling a function is outside the supported subset');
            if (at('.')) fail('member access is outside the supported subset');
            break;
        }
        return node;
    }

    function parsePrimary() {
        const tok = peek();
        if (tok.t === 'num') { p += 1; return { k: 'num', v: Number(tok.v) }; }
        if (tok.t === 'str' || tok.t === 'char') { p += 1; return { k: 'str', v: tok.v }; }
        if (tok.v === '(') { p += 1; const e = parseExpr(); expect(')'); return e; }
        if (tok.t === 'id') {
            if (tok.v === 'true') { p += 1; return { k: 'num', v: 1 }; }
            if (tok.v === 'false') { p += 1; return { k: 'num', v: 0 }; }
            if (tok.v === 'std' && at('::', 1)) { p += 2; }
            const name = peek();
            if (name.t !== 'id') fail(`expected a name but found "${name.v}"`);
            p += 1;
            return { k: 'id', name: name.v };
        }
        fail(`unexpected "${tok.v || 'end of code'}"`);
        return null;
    }

    const functions = [];
    const globals = [];
    while (peek().t !== 'eof') {
        if (peek().t === 'id' && peek().v === 'using') {
            while (!at(';') && peek().t !== 'eof') p += 1;
            expect(';');
            continue;
        }
        if (!isTypeStart()) fail(`unexpected "${peek().v}" at the top level`);
        const save = p;
        const typeName = parseTypeName();
        if (peek().t === 'id' && at('(', 1)) {
            const name = peek().v;
            p += 1;
            expect('(');
            const params = [];
            if (!at(')')) {
                do {
                    if (at('void') && at(')', 1)) { p += 1; break; }
                    const ptype = parseTypeName();
                    let pname = null;
                    if (peek().t === 'id') { pname = peek().v; p += 1; }
                    params.push({ ptype, pname });
                } while (eat(','));
            }
            expect(')');
            const body = parseBlock();
            functions.push({ name, typeName, params, body });
        } else {
            p = save;
            globals.push(parseDecl());
        }
    }
    return { functions, globals };
}

function convert(typeName, value) {
    const t = String(typeName).replace(/\b(const|unsigned|signed|static)\b/g, '').trim();
    if (t.includes('double') || t.includes('float')) return Number(value) || 0;
    if (t.includes('string')) return typeof value === 'string' ? value : String(value);
    if (t.includes('bool')) return value ? 1 : 0;
    if (t.includes('char')) {
        if (typeof value === 'string') return value.length ? value.charCodeAt(0) : 0;
        return Math.trunc(Number(value)) || 0;
    }
    return Math.trunc(Number(value)) || 0;
}

function isArray(value) {
    return value && typeof value === 'object' && Array.isArray(value.items);
}

function format(value) {
    if (typeof value === 'number') {
        if (Number.isInteger(value)) return String(value);
        return String(Math.round(value * 1e6) / 1e6);
    }
    if (isArray(value)) return value.items.map(format).join(' ');
    return String(value);
}

function runCpp(source, inputText) {
    const code = String(source == null ? '' : source);
    if (!code.trim()) return { status: 'empty', output: '', line: 0, message: 'no code' };

    let program;
    try {
        program = parseProgram(lex(code));
    } catch (err) {
        if (err instanceof CppError) return { status: err.kind, output: '', line: err.line, message: err.message };
        return { status: 'unsupported', output: '', line: 0, message: String(err && err.message ? err.message : err) };
    }

    const main = program.functions.find((f) => f.name === 'main');
    if (!main) {
        return { status: 'unsupported', output: '', line: 0, message: 'no main() function found' };
    }
    if (program.functions.some((f) => f.name !== 'main')) {
        const extra = program.functions.find((f) => f.name !== 'main');
        return {
            status: 'unsupported',
            output: '',
            line: 0,
            message: `function ${extra.name}() is outside the supported subset; keep the whole program inside main()`,
        };
    }

    const inputs = String(inputText == null ? '' : inputText).trim().split(/\s+/).filter(Boolean);
    const ctx = { out: [], steps: 0, inputPos: 0, inputs, env: Object.create(null) };
    const tick = (line) => {
        ctx.steps += 1;
        if (ctx.steps > STEP_LIMIT) throw new CppError('timeout', 'the program ran too long and was stopped', line);
    };

    const fail = (msg, line) => { throw new CppError('runtime', msg, line); };

    function lookup(name, line) {
        if (!(name in ctx.env)) fail(`"${name}" is used before it is declared`, line);
        return ctx.env[name];
    }

    function readValue(node, line) {
        if (node.k === 'num') return node.v;
        if (node.k === 'str') return node.v;
        if (node.k === 'id') return lookup(node.name, line).value;
        if (node.k === 'index') {
            const base = readValue(node.base, line);
            if (!isArray(base)) fail('indexing something that is not an array', line);
            const idx = Math.trunc(Number(readValue(node.idx, line)));
            if (idx < 0 || idx >= base.items.length) fail(`array index ${idx} is out of range`, line);
            return base.items[idx];
        }
        if (node.k === 'un') {
            const v = readValue(node.e, line);
            if (node.op === '-') return -Number(v);
            if (node.op === '!') return v ? 0 : 1;
            return Number(v);
        }
        if (node.k === 'bin') {
            if (node.op === '&&') return readValue(node.l, line) && readValue(node.r, line) ? 1 : 0;
            if (node.op === '||') return readValue(node.l, line) || readValue(node.r, line) ? 1 : 0;
            const a = readValue(node.l, line);
            const b = readValue(node.r, line);
            switch (node.op) {
                case '+': return typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : Number(a) + Number(b);
                case '-': return Number(a) - Number(b);
                case '*': return Number(a) * Number(b);
                case '/':
                    if (Number(b) === 0) fail('division by zero', line);
                    return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
                case '%':
                    if (Number(b) === 0) fail('division by zero', line);
                    return Math.trunc(Number(a)) % Math.trunc(Number(b));
                case '<': return Number(a) < Number(b) ? 1 : 0;
                case '<=': return Number(a) <= Number(b) ? 1 : 0;
                case '>': return Number(a) > Number(b) ? 1 : 0;
                case '>=': return Number(a) >= Number(b) ? 1 : 0;
                case '==': return a === b ? 1 : 0;
                case '!=': return a === b ? 0 : 1;
                default: fail(`operator ${node.op} is outside the supported subset`, line);
            }
        }
        if (node.k === 'update') {
            const current = readValue(node.target, line);
            const next = Number(current) + (node.op === '++' ? 1 : -1);
            assignTo(node.target, next, line);
            return node.prefix ? next : Number(current);
        }
        if (node.k === 'assign') {
            let value = readValue(node.value, line);
            if (node.op !== '=') {
                const current = Number(readValue(node.target, line));
                const rhs = Number(value);
                if (node.op === '+=') value = current + rhs;
                if (node.op === '-=') value = current - rhs;
                if (node.op === '*=') value = current * rhs;
                if (node.op === '/=') value = rhs === 0 ? fail('division by zero', line) : current / rhs;
                if (node.op === '%=') value = rhs === 0 ? fail('division by zero', line) : current % rhs;
            }
            assignTo(node.target, value, line);
            return value;
        }
        fail('unsupported expression', line);
        return 0;
    }

    function assignTo(target, value, line) {
        if (target.k === 'id') {
            const slot = lookup(target.name, line);
            if (isArray(slot.value)) fail('assigning to a whole array is not supported', line);
            slot.value = convert(slot.type, value);
            return;
        }
        if (target.k === 'index') {
            const base = readValue(target.base, line);
            if (!isArray(base)) fail('indexing something that is not an array', line);
            const idx = Math.trunc(Number(readValue(target.idx, line)));
            if (idx < 0 || idx >= base.items.length) fail(`array index ${idx} is out of range`, line);
            base.items[idx] = convert(base.itemType, value);
            return;
        }
        fail('cannot assign to this expression', line);
    }

    function execDecl(decl, line) {
        for (const d of decl.decls) {
            let value;
            if (d.size) {
                const size = Math.trunc(Number(readValue(d.size, line)));
                if (!(size > 0) || size > 10000) fail(`array size ${size} is not usable`, line);
                value = { items: new Array(size).fill(0), itemType: d.typeName };
            } else if (d.init) {
                if (d.init.k === 'initlist') {
                    value = { items: d.init.items.map((it) => convert(d.typeName, readValue(it, line))), itemType: d.typeName };
                } else {
                    value = convert(d.typeName, readValue(d.init, line));
                }
            } else {
                value = d.typeName.includes('string') ? '' : 0;
            }
            ctx.env[d.name] = { type: d.typeName, value };
        }
    }

    function execStmt(node, line) {
        tick(line);
        switch (node.k) {
            case 'block': for (const s of node.body) execStmt(s, line); return;
            case 'empty': return;
            case 'decl': execDecl(node, line); return;
            case 'expr': readValue(node.e, line); return;
            case 'cout':
                for (const arg of node.args) {
                    if (arg.k === 'endl') ctx.out.push('\n');
                    else ctx.out.push(format(readValue(arg.e, line)));
                }
                return;
            case 'cin':
                for (const target of node.targets) {
                    if (ctx.inputPos >= ctx.inputs.length) fail('the program asked for more input than the test provides', line);
                    const raw = ctx.inputs[ctx.inputPos];
                    ctx.inputPos += 1;
                    let typeName = 'int';
                    if (target.k === 'id') {
                        typeName = lookup(target.name, line).type;
                    } else if (target.k === 'index') {
                        const base = readValue(target.base, line);
                        typeName = isArray(base) ? base.itemType : 'int';
                    }
                    let value = raw;
                    if (!typeName.includes('string')) {
                        const num = Number(raw);
                        if (Number.isNaN(num)) fail(`"${raw}" is not a number`, line);
                        value = num;
                    }
                    assignTo(target, value, line);
                }
                return;
            case 'if':
                if (readValue(node.test, line)) execStmt(node.cons, line);
                else if (node.alt) execStmt(node.alt, line);
                return;
            case 'for':
                if (node.init) execStmt(node.init, line);
                for (;;) {
                    tick(line);
                    if (node.test && !readValue(node.test, line)) break;
                    try {
                        execStmt(node.body, line);
                    } catch (sig) {
                        if (sig instanceof BreakSignal) break;
                        if (!(sig instanceof ContinueSignal)) throw sig;
                    }
                    if (node.step) readValue(node.step, line);
                }
                return;
            case 'while':
                for (;;) {
                    tick(line);
                    if (!readValue(node.test, line)) break;
                    try {
                        execStmt(node.body, line);
                    } catch (sig) {
                        if (sig instanceof BreakSignal) break;
                        if (!(sig instanceof ContinueSignal)) throw sig;
                    }
                }
                return;
            case 'break': throw new BreakSignal();
            case 'continue': throw new ContinueSignal();
            case 'return': throw { __return: true, value: node.value ? readValue(node.value, line) : null };
            default: fail('unsupported statement', line);
        }
    }

    try {
        for (const g of program.globals) execStmt(g, 1);
        const line = 1;
        try {
            execStmt(main.body, line);
        } catch (sig) {
            if (sig && sig.__return) {
                // main returned; nothing else to do
            } else {
                throw sig;
            }
        }
    } catch (err) {
        if (err instanceof CppError) {
            return { status: err.kind, output: ctx.out.join(''), line: err.line, message: err.message, steps: ctx.steps };
        }
        if (err instanceof BreakSignal || err instanceof ContinueSignal) {
            return { status: 'unsupported', output: ctx.out.join(''), line: 0, message: 'break/continue outside a loop', steps: ctx.steps };
        }
        return { status: 'runtime', output: ctx.out.join(''), line: 0, message: String(err && err.message ? err.message : err), steps: ctx.steps };
    }

    return { status: 'ok', output: ctx.out.join(''), line: 0, message: '', steps: ctx.steps };
}

function normalizeOutput(text) {
    return String(text == null ? '' : text)
        .replace(/\r/g, '')
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter((line, index, all) => !(line === '' && index === all.length - 1))
        .join('\n')
        .trim();
}

/* WE-Forces — interface logic (Apps Script build) */
(function () {
  'use strict';

  var STR = window.__DATA__.STR;
  var CH = window.__DATA__.CHALLENGES;
  var NET = window.__DATA__.NET_TASKS;

  var LANG = window.__WF_LANG__ || (readStore('wf-lang') === 'en' ? 'en' : 'ar');
  var THEME = window.__WF_THEME__ || readStore('wf-theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  var VIEW = window.__WF_VIEW__ || 'home';
  var STUDENT = window.__WF_STUDENT__ || readStore('wf-student') || '';
  var CH_INDEX = 0;
  var CODE = CH[0].starter;
  var OUTCOMES = null;
  var HELP_SENT = false;
  var LEFT = CH[0].minutes * 60;
  var TIMER = null;
  var NET_INDEX = 0;
  var NETVALS = null;
  var NETRESULT = null;
  var LOG = { attempts: [], help: [], students: [], source: 'local' };
  var LOG_STATE = 'idle';
  var LOG_FILTER = 'all';
  var LOG_QUERY = '';
  var LOCAL = [];

  var DEMO_MODE = (function () {
    var requested = false;
    try { requested = new URLSearchParams(window.location.search).get('demo') === '1'; } catch (e) {}
    try {
      if (requested) window.sessionStorage.setItem('wf-demo', '1');
      return requested || window.sessionStorage.getItem('wf-demo') === '1';
    } catch (e) { return requested; }
  })();

  /* ---------- storage ---------- */
  function readStore(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }

  /* ---------- text ---------- */
  function T(key) { return (STR[LANG] && STR[LANG][key]) || key; }
  function esc(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function clock(seconds) {
    var safe = Math.max(0, seconds);
    var m = Math.floor(safe / 60), s = safe % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function el(id) { return document.getElementById(id); }
  function shortStamp(text) {
    var parts = String(text || '').split(' ');
    if (parts.length < 2) return String(text || '');
    var day = parts[0].slice(5);
    var time = parts[1].slice(0, 5);
    return day + ' · ' + time;
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayKey(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  /* ---------- network arithmetic ---------- */
  function parseIpv4(text) {
    var raw = String(text || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) return { ok: false, value: 0 };
    var p = raw.split('.').map(Number);
    if (p.some(function (n) { return n > 255; })) return { ok: false, value: 0 };
    return { ok: true, value: ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 };
  }
  function ipText(v) {
    v = v >>> 0;
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
  }
  function parseMask(text) {
    var parsed = parseIpv4(text);
    if (!parsed.ok) return { ok: false, prefix: 0, contiguous: false, value: 0 };
    var inv = (~parsed.value) >>> 0;
    var prefix = 0;
    for (var i = 31; i >= 0; i--) { if ((parsed.value >>> i) & 1) prefix++; else break; }
    return { ok: true, prefix: prefix, contiguous: (inv & (inv + 1)) === 0, value: parsed.value };
  }
  function netOf(ip, mask) { return (ip & mask) >>> 0; }
  function checkNetwork(ipA, maskA, ipB, maskB, lockIps, origA, origB) {
    var a = parseIpv4(ipA), b = parseIpv4(ipB), ma = parseMask(maskA), mb = parseMask(maskB);
    var rules = [];
    var addrOk = a.ok && b.ok;
    rules.push({ id: 'address', ok: addrOk });
    var masksOk = ma.ok && mb.ok && ma.contiguous && mb.contiguous;
    rules.push({ id: 'mask', ok: masksOk });
    rules.push({ id: 'unique', ok: addrOk && a.value !== b.value });
    var same = addrOk && masksOk &&
      netOf(b.value, ma.value) === netOf(a.value, ma.value) &&
      netOf(a.value, mb.value) === netOf(b.value, mb.value);
    rules.push({ id: 'subnet', ok: same });
    if (lockIps) {
      rules.push({
        id: 'unchanged',
        ok: addrOk && a.value === parseIpv4(origA).value && b.value === parseIpv4(origB).value
      });
    }
    var ok = rules.every(function (r) { return r.ok; });
    return {
      ok: ok,
      rules: rules,
      networkA: addrOk && ma.ok ? ipText(netOf(a.value, ma.value)) + '/' + ma.prefix : '—',
      networkB: addrOk && mb.ok ? ipText(netOf(b.value, mb.value)) + '/' + mb.prefix : '—'
    };
  }

  /* ---------- server bridge ----------
     One code path, two hosts:
       · Apps Script HTML service -> google.script.run
       · static host (GitHub Pages) -> JSON POST to the same script's /exec URL,
         set in assets/config.js as window.__WF_API_URL__
     The teacher key unlocks reading the log; it is never in the public files,
     it travels in the teacher's own link (#teacher=...) and is kept in the browser. */
  (function readTeacherKey() {
    var match = /(?:^|[#&])teacher=([^&]+)/.exec(window.location.hash || '');
    if (match) writeStore('wf-teacher-key', decodeURIComponent(match[1]));
  })();

  var API_URL = window.__WF_API_URL__ || '';
  var TEACHER_KEY = readStore('wf-teacher-key') || '';
  /* Anonymous device id (random, stays in this browser) so the server can rate-limit per device.
     The class code is typed once by the student and remembered. */
  var DEVICE_ID = readStore('wf-device') || '';
  if (!/^[A-Za-z0-9\-]{8,64}$/.test(DEVICE_ID)) {
    DEVICE_ID = 'd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    writeStore('wf-device', DEVICE_ID);
  }
  var CLASS_CODE = readStore('wf-class') || '';
  function askClassCode() {
    var text = LANG === 'en' ? 'Enter the class code your teacher gave you:' : 'اكتب رمز الفصل الذي أعطاه لك المعلم:';
    var typed = '';
    try { typed = window.prompt(text, '') || ''; } catch (e) { typed = ''; }
    typed = String(typed).trim();
    if (typed) { CLASS_CODE = typed; writeStore('wf-class', typed); }
    return !!typed;
  }
  function saveErrorText(code) {
    var en = LANG === 'en';
    if (code === 'name') return en ? 'Write your name first (2 to 40 letters).' : 'اكتب اسمك أولًا (من حرفين إلى 40 حرفًا).';
    if (code === 'class') return en ? 'Class code is wrong.' : 'رمز الفصل غير صحيح.';
    if (code === 'rate' || code === 'busy') return en ? 'Too many saves today. Tell your teacher.' : 'تجاوزت حد الحفظ اليوم. أخبر معلمك.';
    return T('saveFailed');
  }

  function hasServer() { return !!(API_URL || (window.google && google.script && google.script.run)); }

  function serverCall(name, payload, onOk, onFail, retried) {
    var body = payload || {};
    body.device = DEVICE_ID;
    body.cls = CLASS_CODE;
    /* Server said the class code is missing or wrong: ask once, then repeat the same save. */
    var needsCode = function (data) {
      if (!(data && data.ok === false && data.error === 'class') || retried) return false;
      CLASS_CODE = '';
      writeStore('wf-class', '');
      if (!askClassCode()) return false;
      serverCall(name, payload, onOk, onFail, true);
      return true;
    };
    if (API_URL) {
      body.key = TEACHER_KEY;
      var handle = function (data) {
        if (data && data.error === 'auth') {
          TEACHER_KEY = '';
          writeStore('wf-teacher-key', '');
          if (onFail) onFail(data);
          return;
        }
        if (needsCode(data)) return;
        if (data && data.ok === false) { if (onFail) onFail(data); return; }
        if (onOk) onOk(data || {});
      };
      /* POST first (no CORS preflight), then a GET retry if the browser refuses it. */
      fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: name, payload: body })
      }).then(function (res) { return res.json(); }).then(handle)['catch'](function () {
        fetch(API_URL + '?action=' + encodeURIComponent(name) +
              '&key=' + encodeURIComponent(TEACHER_KEY) +
              '&payload=' + encodeURIComponent(JSON.stringify(body)), { method: 'GET' })
          .then(function (res) { return res.json(); }).then(handle)
          ['catch'](function () { if (onFail) onFail(); });
      });
      return;
    }
    if (window.google && google.script && google.script.run) {
      google.script.run
        .withSuccessHandler(function (data) {
          if (needsCode(data)) return;
          if (data && data.ok === false) { if (onFail) onFail(data); return; }
          if (onOk) onOk(data || {});
        })
        .withFailureHandler(function () { if (onFail) onFail(); })[name](body);
      return;
    }
    if (onFail) onFail();
  }

  function saveAttempt(payload) {
    if (!hasServer()) {
      LOCAL.unshift({ stamp: new Date().toISOString().slice(0, 19).replace('T', ' '), payload: payload });
      return;
    }
    serverCall('saveAttempt', payload, null, function (err) { flash(saveErrorText(err && err.error)); });
  }
  function saveHelp(payload) {
    if (!hasServer()) return;
    serverCall('saveHelp', payload, null, function (err) { flash(saveErrorText(err && err.error)); });
  }
  function flash(text) {
    var box = el('wf-flash');
    if (!box) return;
    box.textContent = text;
    box.className = 'wf-flash is-on';
    window.setTimeout(function () { box.className = 'wf-flash'; }, 3400);
  }
  function loadLog() {
    if (!hasServer()) {
      LOG = { attempts: [], help: [], students: [], source: 'local' };
      LOG_STATE = 'error';
      if (VIEW === 'log' || VIEW === 'progress' || VIEW === 'home') render();
      return;
    }
    LOG_STATE = 'loading';
    if (VIEW === 'log') render();
    serverCall('getData', { key: TEACHER_KEY }, function (data) {
      LOG = { attempts: data.attempts || [], help: data.help || [], students: data.students || [], source: 'sheet' };
      LOG_STATE = 'ok';
      render();
    }, function (err) {
      LOG_STATE = err && err.error === 'auth' ? 'auth' : 'error';
      render();
    });
  }

  /* ---------- timer ---------- */
  function startTimer() {
    if (TIMER) window.clearInterval(TIMER);
    TIMER = window.setInterval(function () {
      if (VIEW !== 'cpp') return;
      if (LEFT > 0) LEFT--;
      var text = el('wf-timer-text');
      var ring = el('wf-ring');
      var total = CH[CH_INDEX].minutes * 60;
      if (text) text.textContent = clock(LEFT);
      if (ring) ring.setAttribute('stroke-dashoffset', String(107 * (1 - LEFT / total)));
      if (LEFT === 0) {
        var up = el('wf-timeup');
        if (up) up.textContent = T('timeUp');
      }
    }, 1000);
  }

  /* ---------- shared markup ---------- */
  function mark(size) {
    return '<span class="wf-mark" aria-hidden="true"><svg viewBox="0 0 32 32" width="' + (size || 20) + '" height="' + (size || 20) + '" fill="none"><path d="M4 8h4l3 12 3-9 3 9 3-12h4l-5 16h-4l-2-6-2 6H9L4 8Z" fill="currentColor"/></svg></span>';
  }
  function globeIcon() {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/></svg>';
  }
  function themeIcon() {
    return THEME === 'dark'
      ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>'
      : '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M20 14.4A8.2 8.2 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4Z"/></svg>';
  }

  function header() {
    var tabs = [['home', T('navHome')], ['cpp', T('navCpp')], ['net', T('navNet')], ['progress', T('navProgress')], ['log', T('navLog')]];
    var nav = tabs.map(function (tab) {
      var active = VIEW === tab[0];
      return '<button type="button" class="wf-nav-item' + (active ? ' is-active' : '') + '"' +
        (active ? ' aria-current="page"' : '') +
        ' onclick="wfGo(\'' + tab[0] + '\')">' + esc(tab[1]) + '</button>';
    }).join('');
    return '<div class="wf-brandbar"><div class="wf-shell wf-brandbar-in">' +
        '<img class="wf-banner" src="assets/banner.jpg" alt="' + esc(T('bannerAlt')) + '" width="1000" height="198" decoding="async">' +
      '</div></div>' +
      '<header class="wf-topbar">' +
      '<div class="wf-topbar-in">' +
        '<button type="button" class="wf-brand" onclick="wfGo(\'home\')" aria-label="' + esc(T('brand')) + '">' +
          mark(20) +
          '<span class="wf-brand-text"><span class="wf-brand-name">' + esc(T('brand')) + '</span>' +
          '<span class="wf-brand-sub">' + esc(T('brandSub')) + '</span></span>' +
        '</button>' +
        '<nav class="wf-nav" aria-label="' + esc(T('ariaNav')) + '">' + nav + '</nav>' +
        '<div class="wf-actions">' +
          '<button type="button" class="wf-icon-btn" onclick="wfTheme()" aria-label="' + esc(T('themeToggle')) + '" title="' + esc(T('themeToggle')) + '">' + themeIcon() + '</button>' +
          '<button type="button" class="wf-lang" onclick="wfLang()" aria-label="' + esc(T('langLabel')) + '">' + globeIcon() + esc(T('langButton')) + '</button>' +
        '</div>' +
      '</div>' +
      '</header>';
  }

  function footer() {
    var links = [['home', T('navHome')], ['progress', T('navProgress')], ['log', T('navLog')]];
    return '<footer class="wf-footer"><div class="wf-shell">' +
      '<div class="wf-footer-grid">' +
        '<div><div class="wf-footer-brand">' + mark(18) +
          '<span class="wf-brand-text"><span class="wf-brand-name">' + esc(T('brand')) + '</span>' +
          '<span class="wf-brand-sub">' + esc(T('brandSub')) + '</span></span></div>' +
          '<p>' + esc(T('footerNote')) + '</p></div>' +
        '<div><h4>' + esc(T('footerLinks')) + '</h4><div class="wf-footer-links">' +
          links.map(function (link) {
            return '<button type="button" class="wf-footer-link" onclick="wfGo(\'' + link[0] + '\')">' + esc(link[1]) + '</button>';
          }).join('') + '</div></div>' +
        '<div><h4>' + esc(T('footerPaths')) + '</h4><div class="wf-footer-links">' +
          '<button type="button" class="wf-footer-link" onclick="wfGo(\'cpp\')">' + esc(T('navCpp')) + '</button>' +
          '<button type="button" class="wf-footer-link" onclick="wfGo(\'net\')">' + esc(T('navNet')) + '</button>' +
          '</div></div>' +
      '</div>' +
      '<div class="wf-footer-bottom"><span>' + esc(T('brand')) + ' · ' + esc(T('footerRights')) + '</span>' +
      '<span>' + esc(T('footerOrg')) + '</span></div>' +
      '</div></footer>';
  }

  /* ---------- progress data ---------- */
  function rowsFor(name) {
    var key = String(name || '').trim().toLowerCase();
    if (!key) return { attempts: [], help: [] };
    var attempts = (LOG.attempts || []).filter(function (row) {
      return String(row[1] || '').trim().toLowerCase() === key;
    });
    var help = (LOG.help || []).filter(function (row) {
      return String(row[1] || '').trim().toLowerCase() === key;
    });
    return { attempts: attempts, help: help };
  }

  function ratio(row) {
    var passed = Number(row[4]) || 0;
    var total = Number(row[5]) || 0;
    return total > 0 ? passed / total : 0;
  }

  function streakOf(rows) {
    var days = {};
    rows.forEach(function (row) {
      var stamp = String(row[0] || '').slice(0, 10);
      if (stamp) days[stamp] = true;
    });
    var list = Object.keys(days).sort().reverse();
    if (!list.length) return 0;
    var count = 1;
    var cursor = new Date(list[0] + 'T00:00:00');
    for (var i = 1; i < list.length; i++) {
      var prev = new Date(cursor.getTime() - 86400000);
      if (todayKey(prev) === list[i]) { count++; cursor = prev; } else break;
    }
    return count;
  }

  function progressOf(name) {
    var pack = rowsFor(name);
    var rows = pack.attempts;
    var items = {};
    var bestRatio = 0;
    var bestLabel = '—';
    rows.forEach(function (row) {
      var item = String(row[3] || '');
      var r = ratio(row);
      if (!items[item] || r > items[item].ratio) {
        items[item] = { name: item, passed: Number(row[4]) || 0, total: Number(row[5]) || 0, ratio: r };
      }
      if (r > bestRatio) { bestRatio = r; bestLabel = (Number(row[4]) || 0) + '/' + (Number(row[5]) || 0); }
    });
    var bars = Object.keys(items).map(function (k) { return items[k]; })
      .sort(function (a, b) { return b.ratio - a.ratio; });
    return {
      attempts: rows.length,
      help: pack.help.length,
      best: bestLabel,
      bestRatio: bestRatio,
      streak: streakOf(rows),
      items: bars,
      recent: rows.slice(0, 6)
    };
  }

  function tiles(list) {
    return '<div class="wf-tiles">' + list.map(function (tile) {
      return '<div class="wf-tile' + (tile.tone ? ' wf-tile-' + tile.tone : '') + '">' +
        '<span class="wf-tile-label">' + esc(tile.label) + '</span>' +
        '<span class="wf-tile-value" dir="ltr">' + esc(tile.value) + '</span>' +
        (tile.sub ? '<span class="wf-tile-sub">' + esc(tile.sub) + '</span>' : '') +
        '</div>';
    }).join('') + '</div>';
  }

  function barsHtml(items) {
    if (!items.length) return '';
    return '<div class="wf-bars">' + items.map(function (item) {
      var pct = Math.round(item.ratio * 100);
      return '<div class="wf-bar-row">' +
        '<span class="wf-bar-name">' + esc(item.name) + '</span>' +
        '<span class="wf-bar-track"><span class="wf-bar-fill' + (pct >= 100 ? ' is-full' : '') + '" style="width:' + Math.max(4, pct) + '%"></span></span>' +
        '<span class="wf-bar-value" dir="ltr">' + esc(item.passed + '/' + item.total) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function stateHtml(kind, title, text, action) {
    var icon = kind === 'error' ? '!' : kind === 'empty' ? '·' : '…';
    return '<div class="wf-state wf-state-' + kind + '">' +
      '<span class="wf-state-icon">' + icon + '</span>' +
      (title ? '<strong>' + esc(title) + '</strong>' : '') +
      (text ? '<p>' + esc(text) + '</p>' : '') +
      (action || '') + '</div>';
  }
  /* ---------- home ---------- */
  var SAMPLE = [
    '<span class="c-cm">// sum-two.cpp</span>',
    '<span class="c-kw">#include</span> &lt;iostream&gt;',
    '<span class="c-kw">using</span> <span class="c-kw">namespace</span> std;',
    '',
    '<span class="c-ty">int</span> <span class="c-nm">main</span>() {',
    '    <span class="c-ty">int</span> a, b;',
    '    cin &gt;&gt; a &gt;&gt; b;',
    '',
    '    cout &lt;&lt; a + b &lt;&lt; endl;',
    '    <span class="c-kw">return</span> <span class="c-nm">0</span>;',
    '}'
  ].join('\n');

  function heroCard() {
    var chips = ['1', '2', '3', '4'].map(function (n) {
      return '<span class="wf-testchip is-pass">✓ ' + esc(T('test')) + ' ' + n + '</span>';
    }).join('');
    return '<div class="wf-hero-art">' +
      '<span class="wf-orb wf-orb-a"></span><span class="wf-orb wf-orb-b"></span>' +
      '<div class="wf-codecard">' +
        '<div class="wf-codecard-bar"><span class="wf-dots"><i></i><i></i><i></i></span>' +
        '<span class="wf-codecard-title">' + esc(T('heroCardFile')) + '</span>' +
        '<span class="wf-pill is-pass" style="margin-inline-start:auto">4/4</span></div>' +
        '<pre class="wf-codecard-body">' + SAMPLE + '</pre>' +
        '<div class="wf-codecard-foot">' + chips + '</div>' +
      '</div></div>';
  }

  function pathCard(id, title, lead, bullets, meta) {
    var icon = id === 'cpp'
      ? '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'
      : '<rect x="3" y="4" width="7" height="6" rx="1.5"/><rect x="14" y="14" width="7" height="6" rx="1.5"/><path d="M6.5 10v4h11v-4"/><circle cx="6.5" cy="17" r="1.6"/>';
    var num = id === 'cpp' ? '01' : '02';
    return '<article class="wf-path-card wf-path-' + id + '">' +
      '<span class="wf-path-num" aria-hidden="true">' + num + '</span>' +
      '<div class="wf-path-icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg></div>' +
      '<h3>' + esc(title) + '</h3><p>' + esc(lead) + '</p>' +
      '<ul class="wf-ticks">' + bullets.map(function (b) {
        return '<li><svg class="wf-tick" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>' + esc(b) + '</li>';
      }).join('') + '</ul>' +
      '<div class="wf-path-foot"><span class="wf-path-meta">' + esc(meta) + '</span>' +
      '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfGo(\'' + id + '\')">' + esc(T('open')) + '</button></div>' +
      '</article>';
  }

  function progressPanel() {
    var head = '<div class="wf-panel-head"><div><h2 class="wf-h2">' + esc(T('progressTitle')) + '</h2>' +
      '<p>' + esc(T('progressLead')) + '</p></div>' +
      '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfGo(\'progress\')">' + esc(T('progDetails')) + '</button></div>';
    var body;
    if (!STUDENT) {
      body = stateHtml('empty', '', T('progNoName'),
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('progStart')) + '</button>');
    } else if (LOG_STATE === 'loading' || LOG_STATE === 'idle') {
      body = '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    } else {
      var prog = progressOf(STUDENT);
      if (!prog.attempts) {
        body = stateHtml('empty', esc(STUDENT), T('progEmpty'),
          '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'cpp\')">' + esc(T('progStart')) + '</button>');
      } else {
        body = tiles([
          { label: T('progAttempts'), value: String(prog.attempts), tone: 'brand' },
          { label: T('progBest'), value: prog.best, tone: 'ok' },
          { label: T('progHelp'), value: String(prog.help), tone: prog.help ? 'warn' : '' },
          { label: T('progStreak'), value: String(prog.streak), sub: T('progDay') }
        ]) + barsHtml(prog.items);
      }
    }
    return '<div class="wf-panel">' + head + body + '</div>';
  }

  function viewHome() {
    var attempts = (LOG.attempts || []).length;
    return '<section class="wf-hero"><div class="wf-shell wf-hero-grid">' +
        '<div class="wf-hero-copy">' +
          '<span class="wf-eyebrow">' + esc(T('heroEyebrow')) + '</span>' +
          '<h1 class="wf-display" style="margin-top:16px">' + esc(T('heroTitle')) + '</h1>' +
          '<p class="wf-lead">' + esc(T('heroLead')) + '</p>' +
          '<div class="wf-hero-form">' +
            '<label class="wf-input-field"><span class="wf-input-icon"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M4.8 20c.9-3.4 3.7-5.2 7.2-5.2s6.3 1.8 7.2 5.2"/></svg></span>' +
            '<input type="text" id="wf-name" value="' + esc(STUDENT) + '" placeholder="' + esc(T('namePlaceholder')) + '" aria-label="' + esc(T('nameLabel')) + '" oninput="wfName(this.value)"></label>' +
            '<button type="button" class="wf-btn wf-btn-primary" onclick="wfGo(\'cpp\')">' + esc(T('heroCta')) + '</button>' +
          '</div>' +
          '<p class="wf-hintline">' + esc(T('nameHint')) + '</p>' +
          '<div class="wf-hero-stats">' +
            '<div class="wf-hero-stat"><strong>' + CH.length + '</strong><span>' + esc(T('statCpp')) + '</span></div>' +
            '<div class="wf-hero-stat"><strong>' + NET.length + '</strong><span>' + esc(T('statNet')) + '</span></div>' +
            '<div class="wf-hero-stat"><strong>' + attempts + '</strong><span>' + esc(T('statLive')) + '</span></div>' +
          '</div>' +
        '</div>' + heroCard() +
      '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-section-head"><h2 class="wf-h2">' + esc(T('pathsTitle')) + '</h2><p>' + esc(T('pathsLead')) + '</p></div>' +
        '<div class="wf-path-grid">' +
          pathCard('cpp', T('pathCppTitle'), T('pathCppLead'), [T('bulletsCpp1'), T('bulletsCpp2'), T('bulletsCpp3')], CH.length + ' · 5–8 ' + T('minutes')) +
          pathCard('net', T('pathNetTitle'), T('pathNetLead'), [T('bulletsNet1'), T('bulletsNet2'), T('bulletsNet3')], NET.length + ' · 4–6 ' + T('minutes')) +
        '</div>' +
      '</div></section>' +
      '<section class="wf-section wf-section-tint"><div class="wf-shell">' + progressPanel() + '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-honesty">' +
          '<div class="wf-honesty-head"><h2 class="wf-h2">' + esc(T('honestyTitle')) + '</h2><p>' + esc(T('honestyBody')) + '</p></div>' +
          '<div class="wf-honesty-grid">' +
            '<div class="wf-honesty-col wf-honesty-yes"><span class="wf-honesty-label"><span class="wf-dot"></span>' + esc(T('honestySupported')) + '</span><p>' + esc(T('supportedList')) + '</p></div>' +
            '<div class="wf-honesty-col wf-honesty-no"><span class="wf-honesty-label"><span class="wf-dot"></span>' + esc(T('honestyMissing')) + '</span><p>' + esc(T('missingList')) + '</p></div>' +
          '</div>' +
        '</div>' +
      '</div></section>' +
      '<section class="wf-section"><div class="wf-shell">' +
        '<div class="wf-section-head"><h2 class="wf-h2">' + esc(T('howTitle')) + '</h2></div>' +
        '<ol class="wf-steps">' +
          '<li><span class="wf-step-num">1</span><p>' + esc(T('how1')) + '</p></li>' +
          '<li><span class="wf-step-num">2</span><p>' + esc(T('how2')) + '</p></li>' +
          '<li><span class="wf-step-num">3</span><p>' + esc(T('how3')) + '</p></li>' +
        '</ol>' +
      '</div></section>';
  }

  /* ---------- cpp path ---------- */
  function viewCpp() {
    var ch = CH[CH_INDEX];
    var chips = CH.map(function (item, i) {
      return '<button type="button" class="wf-chip' + (i === CH_INDEX ? ' is-active' : '') + '" onclick="wfChallenge(' + i + ')"' +
        (i === CH_INDEX ? ' aria-current="true"' : '') + '>' +
        '<span class="wf-chip-num">' + item.index + '</span>' +
        '<span class="wf-chip-body"><span class="wf-chip-title">' + esc(item.title[LANG]) + '</span>' +
        '<span class="wf-chip-meta">' + item.minutes + ' ' + esc(T('minutes')) + ' · ' + item.tests.length + ' ' + esc(T('testsCount')) + '</span></span></button>';
    }).join('');
    var lines = CODE.split('\n').length;
    var gutter = '';
    for (var i = 1; i <= lines; i++) gutter += '<span>' + i + '</span>';
    var total = ch.minutes * 60;
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<header class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowCpp')) + '</span>' +
      '<h1>' + esc(T('cppTitle')) + '</h1><p>' + esc(T('cppLead')) + '</p></div></header>' +
      '<div class="wf-chips">' + chips + '</div>' +
      '<div class="wf-workbench">' +
        '<aside class="wf-brief"><span class="wf-chip-label">' + esc(T('challenge')) + ' ' + ch.index + '</span>' +
          '<h2>' + esc(ch.title[LANG]) + '</h2><p class="wf-brief-text">' + esc(ch.brief[LANG]) + '</p>' +
          '<div class="wf-example">' +
            '<div class="wf-example-row"><span>' + esc(T('input')) + '</span><code dir="ltr">' + esc(ch.example.input) + '</code></div>' +
            '<div class="wf-example-row"><span>' + esc(T('output')) + '</span><code dir="ltr">' + esc(ch.example.output) + '</code></div>' +
            '<p class="wf-example-note">' + esc(ch.example.note[LANG]) + '</p></div>' +
          '<p class="wf-hint"><span class="wf-hint-label">?</span>' + esc(ch.hint[LANG]) + '</p></aside>' +
        '<section class="wf-editor-panel">' +
          '<div class="wf-editor-bar"><span class="wf-editor-title"><span class="wf-editor-dots"><i></i><i></i><i></i></span>' + esc(T('editor')) + '</span>' +
            '<span class="wf-timer" aria-label="' + esc(T('timeLeft')) + '"><svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="3"/>' +
            '<circle id="wf-ring" cx="20" cy="20" r="17" fill="none" stroke="url(#wf-grad)" stroke-width="3" stroke-linecap="round" stroke-dasharray="107" stroke-dashoffset="' + (107 * (1 - LEFT / total)) + '" transform="rotate(-90 20 20)"/>' +
            '<defs><linearGradient id="wf-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#86efac"/><stop offset="100%" stop-color="#16a34a"/></linearGradient></defs></svg>' +
            '<span class="wf-timer-text" id="wf-timer-text" dir="ltr">' + clock(LEFT) + '</span></span></div>' +
          '<div class="wf-code"><div class="wf-gutter" id="wf-gutter">' + gutter + '</div>' +
            '<textarea class="wf-code-area" id="wf-code" dir="ltr" spellcheck="false" aria-label="' + esc(T('editor')) + '" oninput="wfCode(this.value)" onscroll="wfSyncScroll(this)">' + esc(CODE) + '</textarea></div>' +
          '<div class="wf-run-row">' +
            '<button type="button" class="wf-btn wf-btn-run" onclick="wfRun()">' + esc(T('run')) + '</button>' +
            '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfHelp()">' + esc(T('askHelp')) + '</button>' +
            '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfReset()">' + esc(T('reset')) + '</button>' +
            (DEMO_MODE ? '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfSolution()">' + esc(T('solution')) + '</button>' : '') +
          '</div>' +
          (HELP_SENT ? '<p class="wf-toast">' + esc(T('helpSent')) + '</p>' : '') +
          '<p class="wf-timeup" id="wf-timeup">' + (LEFT === 0 ? esc(T('timeUp')) : '') + '</p>' +
        '</section>' +
      '</div>' +
      '<section class="wf-results"><div class="wf-results-head"><h2>' + esc(T('results')) + '</h2><span class="wf-engine">' + esc(T('judgeEngine')) + '</span></div>' +
      '<div id="wf-results">' + resultsHtml() + '</div></section>' +
      '</div></div>';
  }

  var JUDGE_AR = {
    'no code': 'لا يوجد كود',
    'no main() function found': 'لم يُوجد main()',
    'break/continue outside a loop': 'break أو continue خارج حلقة',
    'a "{" is never closed': 'قوس { لم يُغلق',
    'assigning to a whole array is not supported': 'إسناد مصفوفة كاملة غير مدعوم',
    'calling a function is outside the supported subset': 'استدعاء الدوال خارج الجزء المدعوم من اللغة',
    'cannot assign to this expression': 'لا يمكن الإسناد إلى هذا التعبير',
    'division by zero': 'قسمة على صفر',
    'do/while is outside the supported subset': 'حلقة do/while خارج الجزء المدعوم',
    'indexing something that is not an array': 'فهرسة شيء ليس مصفوفة',
    'member access is outside the supported subset': 'الوصول إلى أعضاء مثل v.push_back خارج الجزء المدعوم',
    'pointers and references are outside the supported subset': 'المؤشرات والمراجع خارج الجزء المدعوم',
    'reading a stream inside a condition is outside the supported subset': 'القراءة من cin داخل شرط خارج الجزء المدعوم',
    'stream manipulators such as fixed and setprecision are outside the supported subset': 'محدِّدات cout مثل fixed وsetprecision خارج الجزء المدعوم',
    'switch is outside the supported subset': 'switch خارج الجزء المدعوم',
    'the program asked for more input than the test provides': 'البرنامج طلب مدخلات أكثر مما يوفره الاختبار',
    'unsupported expression': 'تعبير غير مدعوم',
    'unsupported statement': 'جملة غير مدعومة',
    'unterminated string literal': 'نص غير مغلق',
    'the program ran too long and was stopped': 'البرنامج تجاوز الحد الزمني فأُوقف'
  };

  function judgeText(message) {
    if (LANG !== 'ar') return message;
    return JUDGE_AR[String(message || '').trim()] || message;
  }

  function resultsHtml() {
    if (!OUTCOMES) {
      return '<div class="wf-results-empty"><span class="wf-results-empty-icon">▶</span><p>' + esc(T('notRun')) + '</p></div>';
    }
    var passed = OUTCOMES.filter(function (o) { return o.pass; }).length;
    var allPassed = passed === OUTCOMES.length;
    var blocked = null;
    for (var i = 0; i < OUTCOMES.length; i++) { if (OUTCOMES[i].status !== 'ok') { blocked = OUTCOMES[i]; break; } }
    var html = '<div class="wf-summary ' + (allPassed ? 'is-pass' : 'is-fail') + '"><span class="wf-summary-count" dir="ltr">' + passed + '/' + OUTCOMES.length + '</span><span>' + esc(allPassed ? T('summaryPass') : T('summaryFail')) + '</span></div>';
    if (blocked) {
      var kind = blocked.status === 'timeout' ? T('judgeTimeout') : blocked.status === 'runtime' ? T('judgeRuntime') : T('judgeUnsupported');
      html += '<div class="wf-callout"><strong>' + esc(kind) + '</strong><p>' + esc(judgeText(blocked.message)) + (blocked.line ? ' · ' + esc(T('judgeLine')) + ' ' + blocked.line : '') + '</p>' +
        '<p class="wf-callout-hint">' + esc(T('judgeHint')) + '</p>' +
        '<a class="wf-link" href="https://www.onlinegdb.com/online_c++_compiler" target="_blank" rel="noreferrer noopener">' + esc(T('runInCompiler')) + '</a>' +
        '<span class="wf-callout-note">' + esc(T('runInCompilerHint')) + '</span></div>';
    }
    html += '<ul class="wf-test-list">' + OUTCOMES.map(function (item, index) {
      return '<li class="wf-test ' + (item.pass ? 'is-pass' : 'is-fail') + '">' +
        '<div class="wf-test-head"><span class="wf-test-num">' + esc(T('test')) + ' ' + (index + 1) + '</span>' +
        '<span class="wf-pill ' + (item.pass ? 'is-pass' : 'is-fail') + '">' + esc(item.pass ? T('passed') : T('failed')) + '</span></div>' +
        '<div class="wf-test-grid">' +
          '<div><span class="wf-test-label">' + esc(T('input')) + '</span><code dir="ltr">' + esc(item.input.replace(/\n/g, ' ⏎ ')) + '</code></div>' +
          '<div><span class="wf-test-label">' + esc(T('expected')) + '</span><code dir="ltr">' + esc(item.expected) + '</code></div>' +
          '<div><span class="wf-test-label">' + esc(T('actual')) + '</span><code dir="ltr">' + esc(item.actual === '' ? '—' : item.actual) + '</code></div>' +
        '</div></li>';
    }).join('') + '</ul>';
    return html;
  }

  /* ---------- networks path ---------- */
  function viewNet() {
    var task = NET[NET_INDEX];
    if (!NETVALS) NETVALS = defaults(NET_INDEX);
    var live = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    var link = NETRESULT ? NETRESULT.ok : null;
    var chips = NET.map(function (item, i) {
      return '<button type="button" class="wf-chip' + (i === NET_INDEX ? ' is-active' : '') + '" onclick="wfNetTask(' + i + ')"' +
        (i === NET_INDEX ? ' aria-current="true"' : '') + '>' +
        '<span class="wf-chip-num">' + (i + 1) + '</span><span class="wf-chip-body"><span class="wf-chip-title">' + esc(item.title[LANG].replace(/^.*?—\s*/, '')) + '</span>' +
        '<span class="wf-chip-meta">' + esc(T('devicesPair')) + '</span></span></button>';
    }).join('');
    var switchSvg = '<div class="wf-switch' + (link === true ? ' is-ok' : link === false ? ' is-bad' : '') + '"><svg viewBox="0 0 180 110" class="wf-switch-svg" aria-hidden="true">' +
      '<line x1="0" y1="55" x2="52" y2="55" class="wf-cable"/><line x1="128" y1="55" x2="180" y2="55" class="wf-cable"/>' +
      '<rect x="52" y="28" width="76" height="54" rx="10" class="wf-switch-body"/>' +
      '<rect x="64" y="44" width="12" height="9" rx="2" class="wf-port"/><rect x="84" y="44" width="12" height="9" rx="2" class="wf-port"/><rect x="104" y="44" width="12" height="9" rx="2" class="wf-port"/>' +
      '<text x="90" y="72" text-anchor="middle" class="wf-switch-label">SW</text>' +
      (link ? '<circle r="3.2" class="wf-packet"><animateMotion dur="1.8s" repeatCount="indefinite" path="M0,55 H180"/></circle>' : '') +
      '</svg></div>';
    var cards = task.devices.map(function (device, i) {
      var state = link === true ? T('connected') : link === false ? T('disconnected') : T('notChecked');
      var stateClass = link === true ? ' is-ok' : link === false ? ' is-bad' : '';
      return (i === 1 ? switchSvg : '') +
        '<div class="wf-device' + stateClass + '">' +
          '<div class="wf-device-head"><span class="wf-device-badge">' + device.id + '</span><span class="wf-device-name">' + esc(device.name[LANG]) + '</span>' +
          '<span class="wf-device-state' + stateClass + '">' + esc(state) + '</span></div>' +
          '<label class="wf-field"><span>' + esc(T('ipLabel')) + '</span><input dir="ltr" value="' + esc(NETVALS[device.id].ip) + '" ' + (task.lockIps ? 'disabled' : '') + ' oninput="wfNetField(\'' + device.id + '\',\'ip\',this.value)"></label>' +
          '<label class="wf-field"><span>' + esc(T('maskLabel')) + '</span><input dir="ltr" value="' + esc(NETVALS[device.id].mask) + '" oninput="wfNetField(\'' + device.id + '\',\'mask\',this.value)"></label>' +
          '<div class="wf-device-net"><span>' + esc(T('networkOf')) + '</span><code dir="ltr">' + esc(device.id === 'A' ? live.networkA : live.networkB) + '</code></div>' +
        '</div>';
    }).join('');
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<header class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowNet')) + '</span>' +
      '<h1>' + esc(T('netTitle')) + '</h1><p>' + esc(T('netLead')) + '</p></div></header>' +
      '<div class="wf-chips">' + chips + '</div>' +
      '<section class="wf-net-task"><h2>' + esc(task.title[LANG]) + '</h2><p>' + esc(task.lead[LANG]) + '</p>' +
        '<div class="wf-net-board">' + cards + '</div>' +
        '<div class="wf-net-actions"><button type="button" class="wf-btn wf-btn-solid" onclick="wfNetCheck()">' + esc(T('checkConn')) + '</button>' +
        '<button type="button" class="wf-btn wf-btn-quiet" onclick="wfNetReset()">' + esc(T('resetTask')) + '</button>' +
        '<span class="wf-net-hint">' + esc(T('netHint')) + '</span></div>' +
        '<div id="wf-net-result">' + netResultHtml() + '</div>' +
      '</section></div></div>';
  }

  function netResultHtml() {
    if (!NETRESULT) return '';
    var r = NETRESULT;
    var html = '<div class="wf-ping ' + (r.ok ? 'is-ok' : 'is-bad') + '"><span class="wf-ping-icon">' + (r.ok ? '✓' : '✕') + '</span><div>' +
      '<strong>' + esc(r.ok ? T('pingOk') : T('pingFail')) + '</strong><span>' + esc(r.ok ? T('ping') + ' A ↔ B' : T('netSummaryFail')) + '</span></div>' +
      '<span class="wf-pill ' + (r.ok ? 'is-pass' : 'is-fail') + '" style="margin-inline-start:auto" dir="ltr">' +
      r.rules.filter(function (x) { return x.ok; }).length + '/' + r.rules.length + '</span></div>';
    html += '<ul class="wf-rules">' + r.rules.map(function (rule) {
      var name = T('rule' + rule.id.charAt(0).toUpperCase() + rule.id.slice(1));
      var fail = T('rule' + rule.id.charAt(0).toUpperCase() + rule.id.slice(1) + 'Fail');
      return '<li class="' + (rule.ok ? 'is-ok' : 'is-bad') + '"><span class="wf-rule-icon">' + (rule.ok ? '✓' : '✕') + '</span>' +
        '<div><span class="wf-rule-name">' + esc(name) + '</span>' + (rule.ok ? '' : '<span class="wf-rule-detail">' + esc(fail) + '</span>') + '</div>' +
        '<span class="wf-pill ' + (rule.ok ? 'is-pass' : 'is-fail') + '">' + esc(rule.ok ? T('rulePass') : T('ruleFail')) + '</span></li>';
    }).join('') + '</ul>';
    return html;
  }

  function defaults(index) {
    var task = NET[index];
    return {
      A: { ip: task.devices[0].ip, mask: task.devices[0].mask },
      B: { ip: task.devices[1].ip, mask: task.devices[1].mask }
    };
  }
  /* ---------- log (teacher) ---------- */
  function studentCards() {
    var map = {};
    (LOG.attempts || []).forEach(function (row) {
      var name = String(row[1] || '').trim() || T('anonymous');
      if (!map[name]) map[name] = { name: name, count: 0, best: 0, bestLabel: '—', last: '' };
      var entry = map[name];
      entry.count++;
      var r = ratio(row);
      if (r > entry.best) { entry.best = r; entry.bestLabel = (Number(row[4]) || 0) + '/' + (Number(row[5]) || 0); }
      if (String(row[0]) > entry.last) entry.last = String(row[0]);
    });
    var list = Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.last < b.last ? 1 : -1; })
      .slice(0, 8);
    if (!list.length) return '';
    return '<h2 class="wf-h3" style="margin:0 0 12px">' + esc(T('logStudentsTitle')) + '</h2>' +
      '<div class="wf-students">' + list.map(function (s) {
        return '<button type="button" class="wf-student-card" onclick="wfStudent(' + JSON.stringify(s.name).replace(/"/g, '&quot;') + ')">' +
          '<strong>' + esc(s.name) + '</strong>' +
          '<span class="wf-student-meta"><span>' + esc(T('logAttemptsTotal')) + ' <b>' + s.count + '</b></span>' +
          '<span>' + esc(T('logBestOf')) + ' <b dir="ltr">' + esc(s.bestLabel) + '</b></span></span></button>';
      }).join('') + '</div>';
  }

  function filteredRows() {
    var query = LOG_QUERY.trim().toLowerCase();
    var rows = [];
    (LOG.attempts || []).forEach(function (row) { rows.push({ kind: 'attempt', row: row }); });
    (LOG.help || []).forEach(function (row) { rows.push({ kind: 'help', row: row }); });
    rows.sort(function (a, b) { return String(a.row[0]) < String(b.row[0]) ? 1 : -1; });
    return rows.filter(function (item) {
      if (LOG_FILTER === 'help' && item.kind !== 'help') return false;
      if (LOG_FILTER === 'pass' && !(item.kind === 'attempt' && ratio(item.row) >= 1)) return false;
      if (LOG_FILTER === 'fail' && !(item.kind === 'attempt' && ratio(item.row) < 1)) return false;
      if (query && String(item.row[1] || '').toLowerCase().indexOf(query) === -1) return false;
      return true;
    });
  }

  function logTableHtml() {
    if (LOG_STATE === 'loading') {
      return '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    }
    if (LOG_STATE === 'auth') {
      return stateHtml('empty', T('logAuthTitle'), T('logAuthNote'),
        '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfRefresh()">' + esc(T('logRetry')) + '</button>');
    }
    if (LOG_STATE === 'error') {
      return stateHtml('error', T('logError'), T('logErrorHint'),
        '<button type="button" class="wf-btn wf-btn-ghost wf-btn-sm" onclick="wfRefresh()">' + esc(T('logRetry')) + '</button>');
    }
    var rows = filteredRows();
    if (!rows.length) {
      var emptyText = (LOG.attempts || []).length || (LOG.help || []).length ? T('logEmptyFilter') : T('logEmpty');
      return stateHtml('empty', '', emptyText,
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('backHome')) + '</button>');
    }
    var head = '<div class="wf-row wf-row-head"><span>' + esc(T('logStudent')) + '</span><span>' + esc(T('logPath')) + '</span>' +
      '<span>' + esc(T('logItem')) + '</span><span>' + esc(T('logTime')) + '</span><span>' + esc(T('logResult')) + '</span></div>';
    var body = rows.map(function (item) {
      var row = item.row;
      var time = String(row[0] || '');
      var pill = item.kind === 'help'
        ? '<span class="wf-pill is-help">' + esc(T('logHelp')) + '</span>'
        : '<span class="wf-pill ' + (ratio(row) >= 1 ? 'is-pass' : 'is-fail') + '" dir="ltr">' + esc((Number(row[4]) || 0) + '/' + (Number(row[5]) || 0)) + '</span>';
      return '<div class="wf-row' + (item.kind === 'help' ? ' is-help' : '') + '">' +
        '<span class="wf-log-student" data-label="' + esc(T('logStudent')) + '">' + esc(row[1] || T('anonymous')) + '</span>' +
        '<span data-label="' + esc(T('logPath')) + '">' + esc(row[2] || '') + '</span>' +
        '<span class="wf-log-item" data-label="' + esc(T('logItem')) + '">' + esc(row[3] || '') + '</span>' +
        '<span class="wf-log-time" data-label="' + esc(T('logTime')) + '" dir="ltr">' + esc(shortStamp(time)) + '</span>' +
        '<span data-label="' + esc(T('logResult')) + '">' + pill + '</span></div>';
    }).join('');
    return '<div class="wf-table">' + head + body + '</div>';
  }

  function viewLog() {
    var attempts = (LOG.attempts || []).length;
    var passed = (LOG.attempts || []).filter(function (row) { return ratio(row) >= 1; }).length;
    var help = (LOG.help || []).length;
    var names = {};
    (LOG.attempts || []).forEach(function (row) { names[String(row[1] || '').trim()] = true; });
    var filters = [['all', T('logFilterAll')], ['pass', T('logFilterPass')], ['fail', T('logFilterFail')], ['help', T('logFilterHelp')]];
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<div class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('eyebrowLog')) + '</span>' +
        '<h1>' + esc(T('logTitle')) + '</h1><p>' + esc(T('logLead')) + '</p></div>' +
        '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfRefresh()">' + esc(T('logRefresh')) + '</button></div>' +
      tiles([
        { label: T('logAttemptsTotal'), value: String(attempts), tone: 'brand' },
        { label: T('logPassedTotal'), value: String(passed), tone: 'ok' },
        { label: T('logHelpTotal'), value: String(help), tone: help ? 'warn' : '' },
        { label: T('logStudentsTotal'), value: String(Object.keys(names).length) }
      ]) +
      '<div style="margin-top:22px">' + (LOG_STATE === 'ok' ? studentCards() : '') + '</div>' +
      '<div class="wf-toolbar">' +
        '<div class="wf-segmented" role="tablist">' + filters.map(function (f) {
          return '<button type="button" class="wf-seg' + (LOG_FILTER === f[0] ? ' is-active' : '') + '" data-filter="' + f[0] + '" onclick="wfFilter(\'' + f[0] + '\')">' + esc(f[1]) + '</button>';
        }).join('') + '</div>' +
        '<label class="wf-search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4.4 4.4"/></svg>' +
        '<input type="search" id="wf-search" value="' + esc(LOG_QUERY) + '" placeholder="' + esc(T('logSearchPlaceholder')) + '" aria-label="' + esc(T('logSearchPlaceholder')) + '" oninput="wfSearch(this.value)"></label>' +
      '</div>' +
      '<div id="wf-log-body">' + logTableHtml() + '</div>' +
      '<p class="wf-log-note">' + esc(LOG.source === 'sheet' ? T('logSheetNote') : T('logSessionNote')) + '</p>' +
      '</div></div>';
  }

  /* ---------- progress ---------- */
  function viewProgress() {
    var body;
    if (!STUDENT) {
      body = stateHtml('empty', T('progressTitle'), T('progNoName'),
        '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'home\')">' + esc(T('progStart')) + '</button>');
    } else if (LOG_STATE === 'loading' || LOG_STATE === 'idle') {
      body = '<div class="wf-skeleton"><div class="wf-skeleton-row"></div><div class="wf-skeleton-row"></div></div>';
    } else {
      var prog = progressOf(STUDENT);
      if (!prog.attempts) {
        body = stateHtml('empty', esc(STUDENT), T('progEmpty'),
          '<button type="button" class="wf-btn wf-btn-primary wf-btn-sm" onclick="wfGo(\'cpp\')">' + esc(T('progStart')) + '</button>');
      } else {
        body = tiles([
          { label: T('progAttempts'), value: String(prog.attempts), tone: 'brand' },
          { label: T('progBest'), value: prog.best, tone: 'ok' },
          { label: T('progHelp'), value: String(prog.help), tone: prog.help ? 'warn' : '' },
          { label: T('progStreak'), value: String(prog.streak), sub: T('progDay') }
        ]) +
        '<h3 class="wf-h3" style="margin:24px 0 10px">' + esc(T('progItems')) + '</h3>' + barsHtml(prog.items) +
        '<h3 class="wf-h3" style="margin:24px 0 10px">' + esc(T('progRecent')) + '</h3>' +
        '<div class="wf-table">' +
          '<div class="wf-row wf-row-head"><span>' + esc(T('logItem')) + '</span><span>' + esc(T('logPath')) + '</span>' +
          '<span>' + esc(T('logTime')) + '</span><span>' + esc(T('logResult')) + '</span><span></span></div>' +
          prog.recent.map(function (row) {
            return '<div class="wf-row"><span data-label="' + esc(T('logItem')) + '">' + esc(row[3] || '') + '</span>' +
              '<span data-label="' + esc(T('logPath')) + '">' + esc(row[2] || '') + '</span>' +
              '<span class="wf-log-time" data-label="' + esc(T('logTime')) + '" dir="ltr">' + esc(shortStamp(row[0])) + '</span>' +
              '<span data-label="' + esc(T('logResult')) + '"><span class="wf-pill ' + (ratio(row) >= 1 ? 'is-pass' : 'is-fail') + '" dir="ltr">' + esc((Number(row[4]) || 0) + '/' + (Number(row[5]) || 0)) + '</span></span>' +
              '<span></span></div>';
          }).join('') +
        '</div>';
      }
    }
    return '<div class="wf-screen"><div class="wf-shell">' +
      '<div class="wf-screen-head"><div><span class="wf-eyebrow">' + esc(T('navProgress')) + '</span>' +
      '<h1>' + esc(T('progressTitle')) + '</h1><p>' + esc(T('progressLead')) + '</p></div>' +
      '<button type="button" class="wf-btn wf-btn-ghost" onclick="wfRefresh()">' + esc(T('logRefresh')) + '</button></div>' +
      '<div class="wf-panel">' + body + '</div></div></div>';
  }

  /* ---------- render ---------- */
  function render() {
    var dir = LANG === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', LANG);
    document.documentElement.setAttribute('data-theme', THEME);
    var main = VIEW === 'home' ? viewHome()
      : VIEW === 'cpp' ? viewCpp()
      : VIEW === 'net' ? viewNet()
      : VIEW === 'progress' ? viewProgress()
      : viewLog();
    el('app').innerHTML = '<div class="wf-app">' +
      '<a class="wf-skip" href="#wf-main">' + esc(T('skipLink')) + '</a>' +
      header() + '<main id="wf-main">' + main + '</main>' + footer() +
      '</div><div id="wf-flash" class="wf-flash" role="status" aria-live="polite"></div>';
  }

  /* ---------- actions ---------- */
  window.wfGo = function (view) {
    VIEW = view;
    if (view === 'cpp') { LEFT = CH[CH_INDEX].minutes * 60; startTimer(); }
    if (view === 'net' && !NETVALS) NETVALS = defaults(NET_INDEX);
    render();
    if (view === 'log' || (view === 'progress' && LOG_STATE !== 'ok')) loadLog();
    window.scrollTo(0, 0);
  };
  window.wfLang = function () {
    LANG = LANG === 'ar' ? 'en' : 'ar';
    writeStore('wf-lang', LANG);
    render();
  };
  window.wfTheme = function () {
    THEME = THEME === 'dark' ? 'light' : 'dark';
    writeStore('wf-theme', THEME);
    render();
  };
  window.wfName = function (value) { STUDENT = value; writeStore('wf-student', value); };
  window.wfNameCommit = function () { if (VIEW === 'home' || VIEW === 'progress') render(); };
  window.wfChallenge = function (index) {
    CH_INDEX = index;
    CODE = CH[index].starter;
    OUTCOMES = null;
    HELP_SENT = false;
    LEFT = CH[index].minutes * 60;
    render();
    startTimer();
  };
  window.wfCode = function (value) {
    CODE = value;
    var gutter = el('wf-gutter');
    if (gutter) {
      var count = value.split('\n').length;
      var html = '';
      for (var i = 1; i <= count; i++) html += '<span>' + i + '</span>';
      gutter.innerHTML = html;
    }
  };
  window.wfSyncScroll = function (area) {
    var gutter = el('wf-gutter');
    if (gutter) gutter.scrollTop = area.scrollTop;
  };
  window.wfReset = function () { CODE = CH[CH_INDEX].starter; OUTCOMES = null; render(); };
  window.wfSolution = function () { CODE = CH[CH_INDEX].solution; OUTCOMES = null; render(); };
  window.wfRun = function () {
    var ch = CH[CH_INDEX];
    OUTCOMES = ch.tests.map(function (test) {
      var result = runCpp(CODE, test.input);
      var actual = normalizeOutput(result.output);
      return {
        input: test.input,
        expected: test.expected,
        actual: actual,
        status: result.status,
        pass: result.status === 'ok' && actual === normalizeOutput(test.expected),
        line: result.line,
        message: result.message
      };
    });
    var passed = OUTCOMES.filter(function (o) { return o.pass; }).length;
    var box = el('wf-results');
    if (box) box.innerHTML = resultsHtml();
    saveAttempt({
      student: STUDENT,
      track: 'cpp',
      task: ch.index,
      path: T('navCpp'),
      item: ch.index + '. ' + ch.title[LANG],
      passed: passed,
      total: ch.tests.length,
      seconds: Math.min(ch.minutes * 60, Math.max(1, ch.minutes * 60 - LEFT)),
      code: CODE.replace(/\s+/g, ' ').slice(0, 280)
    });
    flash(T('savedAttempt'));
  };
  window.wfHelp = function () {
    var ch = CH[CH_INDEX];
    HELP_SENT = true;
    saveHelp({
      student: STUDENT,
      track: 'cpp',
      task: ch.index,
      path: T('navCpp'),
      item: ch.index + '. ' + ch.title[LANG],
      note: T('helpNote')
    });
    render();
    flash(T('helpSent'));
  };
  window.wfNetTask = function (index) { NET_INDEX = index; NETVALS = defaults(index); NETRESULT = null; render(); };
  window.wfNetField = function (device, field, value) {
    NETVALS[device][field] = value;
    var task = NET[NET_INDEX];
    var live = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    var codes = document.querySelectorAll('.wf-device-net code');
    if (codes.length === 2) { codes[0].textContent = live.networkA; codes[1].textContent = live.networkB; }
  };
  window.wfNetReset = function () { NETVALS = defaults(NET_INDEX); NETRESULT = null; render(); };
  window.wfNetCheck = function () {
    var task = NET[NET_INDEX];
    NETRESULT = checkNetwork(NETVALS.A.ip, NETVALS.A.mask, NETVALS.B.ip, NETVALS.B.mask, task.lockIps, task.devices[0].ip, task.devices[1].ip);
    saveAttempt({
      student: STUDENT,
      track: 'net',
      task: NET_INDEX + 1,
      path: T('navNet'),
      item: task.title[LANG],
      passed: NETRESULT.rules.filter(function (r) { return r.ok; }).length,
      total: NETRESULT.rules.length,
      seconds: 0,
      code: NETVALS.A.ip + ' / ' + NETVALS.A.mask + ' — ' + NETVALS.B.ip + ' / ' + NETVALS.B.mask
    });
    render();
    flash(T('savedAttempt'));
  };
  window.wfRefresh = function () { loadLog(); };
  window.wfSearch = function (value) {
    LOG_QUERY = value;
    var body = el('wf-log-body');
    if (body) body.innerHTML = logTableHtml();
  };
  window.wfFilter = function (value) {
    LOG_FILTER = value;
    var buttons = document.querySelectorAll('.wf-seg');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].className = 'wf-seg' + (buttons[i].getAttribute('data-filter') === value ? ' is-active' : '');
    }
    var body = el('wf-log-body');
    if (body) body.innerHTML = logTableHtml();
  };
  window.wfStudent = function (name) {
    LOG_QUERY = name;
    render();
  };

  function prefetch() {
    if (!hasServer()) { LOG_STATE = 'error'; return; }
    LOG_STATE = 'loading';
    serverCall('getData', { key: TEACHER_KEY }, function (data) {
      LOG = { attempts: data.attempts || [], help: data.help || [], students: data.students || [], source: 'sheet' };
      LOG_STATE = 'ok';
      render();
    }, function (err) {
      LOG_STATE = err && err.error === 'auth' ? 'auth' : 'error';
      render();
    });
  }

  render();
  startTimer();
  prefetch();
})();
