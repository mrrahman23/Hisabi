import { Decimal } from 'decimal.js';

/**
 * A tiny, safe arithmetic language shared by posting rules and reports. No eval.
 *   numbers:      12, 0.5
 *   references:   gross_profit (report keys), $.total / $.lines[0].qty (payload), @.amount (current item)
 *   operators:    + - * / and parentheses, unary minus
 * Division by zero yields null ("not applicable"), and so does any null operand.
 */
type Token =
  | { t: 'num'; v: string }
  | { t: 'ref'; v: string }
  | { t: 'op'; v: '+' | '-' | '*' | '/' }
  | { t: 'paren'; v: '(' | ')' };

const REF_RE = /^(?:[$@](?:\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\])*|[a-z][a-z0-9_]*)/;

export class ExprError extends Error {}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if ('+-*/'.includes(ch)) { out.push({ t: 'op', v: ch as '+' }); i++; continue; }
    if (ch === '(' || ch === ')') { out.push({ t: 'paren', v: ch }); i++; continue; }
    const num = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (num) { out.push({ t: 'num', v: num[0] }); i += num[0].length; continue; }
    const ref = REF_RE.exec(src.slice(i));
    if (ref && ref[0].length) { out.push({ t: 'ref', v: ref[0] }); i += ref[0].length; continue; }
    throw new ExprError(`Unexpected "${ch}" at position ${i + 1} in "${src}"`);
  }
  return out;
}

export type Resolver = (ref: string) => Decimal | null;

/** Parse once, evaluate many times. */
export function compile(src: string): { refs: string[]; evaluate: (resolve: Resolver) => Decimal | null } {
  if (src.length > 500) throw new ExprError('Expression too long');
  const tokens = tokenize(src);
  let pos = 0;
  const refs = new Set<string>();

  type Node = { k: 'num'; v: Decimal } | { k: 'ref'; v: string } | { k: 'neg'; a: Node } | { k: 'bin'; op: string; a: Node; b: Node };

  const peek = () => tokens[pos];
  function primary(): Node {
    const tk = tokens[pos++];
    if (!tk) throw new ExprError(`Unexpected end of "${src}"`);
    if (tk.t === 'num') return { k: 'num', v: new Decimal(tk.v) };
    if (tk.t === 'ref') { refs.add(tk.v); return { k: 'ref', v: tk.v }; }
    if (tk.t === 'op' && tk.v === '-') return { k: 'neg', a: primary() };
    if (tk.t === 'paren' && tk.v === '(') {
      const e = expr();
      const close = tokens[pos++];
      if (!close || close.t !== 'paren' || close.v !== ')') throw new ExprError(`Missing ")" in "${src}"`);
      return e;
    }
    throw new ExprError(`Unexpected "${tk.v}" in "${src}"`);
  }
  function term(): Node {
    let n = primary();
    for (let tk = peek(); tk && tk.t === 'op' && (tk.v === '*' || tk.v === '/'); tk = peek()) {
      pos++;
      n = { k: 'bin', op: tk.v, a: n, b: primary() };
    }
    return n;
  }
  function expr(): Node {
    let n = term();
    for (let tk = peek(); tk && tk.t === 'op' && (tk.v === '+' || tk.v === '-'); tk = peek()) {
      pos++;
      n = { k: 'bin', op: tk.v, a: n, b: term() };
    }
    return n;
  }
  const root = expr();
  if (pos !== tokens.length) throw new ExprError(`Unexpected "${String(tokens[pos]?.v)}" in "${src}"`);

  function ev(n: Node, resolve: Resolver): Decimal | null {
    switch (n.k) {
      case 'num': return n.v;
      case 'ref': return resolve(n.v);
      case 'neg': { const a = ev(n.a, resolve); return a === null ? null : a.neg(); }
      case 'bin': {
        const a = ev(n.a, resolve);
        const b = ev(n.b, resolve);
        if (a === null || b === null) return null;
        if (n.op === '+') return a.plus(b);
        if (n.op === '-') return a.minus(b);
        if (n.op === '*') return a.times(b);
        return b.isZero() ? null : a.div(b);
      }
    }
  }
  return { refs: [...refs], evaluate: (resolve) => ev(root, resolve) };
}

/** Read "$.a.b[0].c" from a root object or "@.x" from the current item. */
export function readPath(path: string, root: unknown, item?: unknown): unknown {
  let cur: unknown = path.startsWith('@') ? item : root;
  const parts = path.slice(1).match(/\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\]/g) ?? [];
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    const key = p.startsWith('.') ? p.slice(1) : Number(p.slice(1, -1));
    if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

/** Interpolate "{{$.invoice_no}}" placeholders. */
export function renderTemplate(tpl: string, root: unknown, item?: unknown): string {
  return tpl.replace(/\{\{\s*([$@][^}\s]*)\s*\}\}/g, (_, p: string) => {
    const v = readPath(p, root, item);
    return v === undefined || v === null ? '' : String(v);
  });
}
