// Body templates: `{{ fn(args) }}` expressions evaluated once per message, so a batch of N messages can differ.
// Only the built-in functions below can be called, with number or string literal arguments — nothing is eval'd.

export type Arg = number | string;
export type Call = { name: string; args: Arg[]; start: number; end: number };
export type TemplateError = { message: string; start: number; end: number };
export type Part = { kind: "text"; text: string } | ({ kind: "call" } & Call);
export type Parsed = { parts: Part[]; calls: Call[]; errors: TemplateError[] };

type Ctx = { i: number; count: number };
type Fn = {
  signature: string;
  description: string;
  example: string;
  params: ("number" | "string")[];
  required: number;
  variadic?: boolean;
  run: (args: Arg[], ctx: Ctx) => string;
};

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** Uniform in [0, 1) from the Web Crypto generator. */
const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const randIndex = (n: number) => Math.floor(random() * n);
const randInt = (min: number, max: number) => {
  const lo = Math.ceil(Math.min(min, max)), hi = Math.floor(Math.max(min, max));
  return lo + randIndex(hi - lo + 1);
};
const randFrom = (chars: string, len: number) => {
  let s = "";
  for (let k = 0; k < Math.max(0, len); k++) s += chars[randIndex(chars.length)];
  return s;
};
const pad = (v: number, w: number) => String(v).padStart(w, "0");

function formatDate(d: Date, fmt: string): string {
  return fmt.replace(/yyyy|MM|dd|HH|mm|ss|SSS/g, (t) => {
    switch (t) {
      case "yyyy": return String(d.getFullYear());
      case "MM": return pad(d.getMonth() + 1, 2);
      case "dd": return pad(d.getDate(), 2);
      case "HH": return pad(d.getHours(), 2);
      case "mm": return pad(d.getMinutes(), 2);
      case "ss": return pad(d.getSeconds(), 2);
      default: return pad(d.getMilliseconds(), 3);
    }
  });
}

export const FUNCTIONS: Record<string, Fn> = {
  index: {
    signature: "index(start = 1, width = 0)", description: "Position in the batch: start, start+1, … zero-padded to width",
    example: "index()", params: ["number", "number"], required: 0,
    run: ([start = 1, width = 0], { i }) => pad(Number(start) + i, Number(width)),
  },
  randomNumber: {
    signature: "randomNumber(min = 0, max = 999999)", description: "Random integer, both ends inclusive",
    example: "randomNumber(1, 1000)", params: ["number", "number"], required: 0,
    run: ([min = 0, max = 999999]) => String(randInt(Number(min), Number(max))),
  },
  randomDecimal: {
    signature: "randomDecimal(min = 0, max = 1, digits = 2)", description: "Random decimal with a fixed number of digits",
    example: "randomDecimal(10, 500, 2)", params: ["number", "number", "number"], required: 0,
    run: ([min = 0, max = 1, digits = 2]) => (Number(min) + random() * (Number(max) - Number(min))).toFixed(Math.max(0, Math.min(20, Number(digits)))),
  },
  randomString: {
    signature: "randomString(length = 8)", description: "Random letters and digits",
    example: "randomString(8)", params: ["number"], required: 0,
    run: ([len = 8]) => randFrom(ALNUM, Number(len)),
  },
  randomHex: {
    signature: "randomHex(length = 16)", description: "Random hex digits (0-9, A-F)",
    example: "randomHex(16)", params: ["number"], required: 0,
    run: ([len = 16]) => randFrom("0123456789ABCDEF", Number(len)),
  },
  uuid: {
    signature: "uuid()", description: "Random UUID v4",
    example: "uuid()", params: [], required: 0,
    run: () => crypto.randomUUID(),
  },
  pick: {
    signature: "pick(a, b, …)", description: "One of the arguments, chosen at random",
    example: "pick('EUR', 'USD', 'TRY')", params: [], required: 1, variadic: true,
    run: (args) => String(args[randIndex(args.length)]),
  },
  now: {
    signature: "now(format?)", description: "Current time; ISO 8601 (UTC) by default, or local time with yyyy MM dd HH mm ss SSS",
    example: "now('yyyy-MM-dd HH:mm:ss')", params: ["string"], required: 0,
    run: ([fmt]) => (fmt == null ? new Date().toISOString() : formatDate(new Date(), String(fmt))),
  },
  timestamp: {
    signature: "timestamp()", description: "Current time in epoch milliseconds",
    example: "timestamp()", params: [], required: 0,
    run: () => String(Date.now()),
  },
};

export const hasTemplate = (text: string) => text.includes("{{");

type Cursor = { text: string; i: number; lineEnd: number };
type Problem = { error: string };

const skipWs = (c: Cursor) => {
  while (c.i < c.lineEnd && (c.text[c.i] === " " || c.text[c.i] === "\t")) c.i++;
};

/** One argument at the cursor: a number or a quoted string (backslash escapes the next character). */
function parseArg(c: Cursor, name: string): Arg | Problem {
  const num = /^-?\d+(?:\.\d+)?/.exec(c.text.slice(c.i, c.lineEnd));
  if (num) {
    c.i += num[0].length;
    return Number(num[0]);
  }
  const q = c.text[c.i];
  if (q !== "'" && q !== '"') return { error: `Bad argument in ${name}(…): use a number or a 'string'` };
  c.i++;
  let s = "";
  while (c.i < c.lineEnd && c.text[c.i] !== q) {
    if (c.text[c.i] === "\\" && c.i + 1 < c.lineEnd) c.i++;
    s += c.text[c.i++];
  }
  if (c.text[c.i] !== q) return { error: "Unterminated string" };
  c.i++;
  return s;
}

/** The argument list right after `(`; leaves the cursor after the closing `)`. */
function parseArgs(c: Cursor, name: string): Arg[] | Problem {
  const args: Arg[] = [];
  skipWs(c);
  if (c.text[c.i] === ")") {
    c.i++;
    return args;
  }
  for (;;) {
    skipWs(c);
    const arg = parseArg(c, name);
    if (typeof arg === "object") return arg;
    args.push(arg);
    skipWs(c);
    const sep = c.text[c.i++];
    if (sep === ")") return args;
    if (sep !== ",") return { error: `Expected , or ) in ${name}(…)` };
  }
}

/** Checks a call against its function's signature: the problem, or null when it fits. */
function checkCall(name: string, args: Arg[]): string | null {
  const fn = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
  if (!fn) return `Unknown function ${name}()`;
  const max = fn.variadic ? Infinity : fn.params.length;
  if (args.length < fn.required || args.length > max) {
    if (fn.required !== max) return `Usage: ${fn.signature}`;
    const plural = max === 1 ? "" : "s";
    return `${name}() takes ${max} argument${plural}`;
  }
  const typed = args.every((a, k) => k >= fn.params.length || typeof a === fn.params[k]);
  return typed ? null : `Usage: ${fn.signature}`;
}

/** Parses one expression starting right after `{{`; returns the call and the offset after `}}`, or an error. */
function parseExpr(text: string, from: number): { call: Call; next: number } | TemplateError {
  const start = from - 2;
  const nl = text.indexOf("\n", from);
  const lineEnd = nl < 0 ? text.length : nl;
  const fail = (message: string, end = lineEnd): TemplateError => ({ message, start, end: Math.max(end, start + 2) });
  const c: Cursor = { text, i: from, lineEnd };

  skipWs(c);
  const id = /^[A-Za-z_]\w*/.exec(text.slice(c.i, lineEnd));
  if (!id) return fail("Expected a function name after {{");
  const name = id[0];
  c.i += name.length;
  skipWs(c);
  let args: Arg[] = [];
  if (text[c.i] === "(") {
    c.i++;
    const parsed = parseArgs(c, name);
    if (!Array.isArray(parsed)) return fail(parsed.error);
    args = parsed;
    skipWs(c);
  }
  if (!text.startsWith("}}", c.i)) return fail("Expected }}");
  const next = c.i + 2;
  const problem = checkCall(name, args);
  if (problem) return fail(problem, next);
  return { call: { name, args, start, end: next }, next };
}

/** Splits a body into literal text and `{{ … }}` calls. `\{{` stands for a literal `{{`. */
export function parseTemplate(text: string): Parsed {
  const parts: Part[] = [], calls: Call[] = [], errors: TemplateError[] = [];
  let run = "";
  let i = 0;
  while (i < text.length) {
    if (text.startsWith(String.raw`\{{`, i)) {
      run += "{{";
      i += 3;
    } else if (text.startsWith("{{", i)) {
      const r = parseExpr(text, i + 2);
      if ("call" in r) {
        if (run) parts.push({ kind: "text", text: run });
        run = "";
        parts.push({ kind: "call", ...r.call });
        calls.push(r.call);
        i = r.next;
      } else {
        errors.push(r);
        run += "{{";
        i += 2;
      }
    } else run += text[i++];
  }
  if (run) parts.push({ kind: "text", text: run });
  return { parts, calls, errors };
}

/** Renders message `i` (0-based) of a batch of `count`. */
export function renderTemplate(p: Parsed, i: number, count: number): string {
  let out = "";
  for (const part of p.parts) out += part.kind === "text" ? part.text : FUNCTIONS[part.name].run(part.args, { i, count });
  return out;
}

export function errorText(text: string, e: TemplateError): string {
  const before = text.slice(0, e.start);
  return `${e.message} (Ln ${before.split("\n").length}, Col ${e.start - before.lastIndexOf("\n")})`;
}

/** One body per message; throws on a template error. */
export function renderBodies(text: string, count: number): string[] {
  const p = parseTemplate(text);
  if (p.errors.length) throw new Error(errorText(text, p.errors[0]));
  return Array.from({ length: count }, (_, i) => renderTemplate(p, i, count));
}

/**
 * Swaps every call for a unique number so the body can go through a JSON/XML formatter: a bare integer is valid
 * both inside a string and as a value. `restore` puts the original expressions back into the formatted text.
 */
export function templateForFormat(text: string): { text: string; restore: (formatted: string) => string } {
  const { calls } = parseTemplate(text);
  const base = 9182736400000;
  let out = "", at = 0;
  calls.forEach((c, k) => {
    out += text.slice(at, c.start) + String(base + k);
    at = c.end;
  });
  out += text.slice(at);
  return {
    text: out,
    restore: (formatted) => calls.reduce((s, c, k) => s.split(String(base + k)).join(text.slice(c.start, c.end)), formatted),
  };
}
