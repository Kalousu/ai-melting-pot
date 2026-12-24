export type Comment = { line: number; start: number; end: number };

const REGEX_MAY_FOLLOW_WORD = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "await", "yield"]);

export function findComments(source: string): Comment[] {
  const out: Comment[] = [];
  const templateDepths: number[] = [];
  let depth = 0;
  let i = source.startsWith("#!") ? endOfLine(source, 0) : 0;
  let before = "";

  const skipTemplateText = () => {
    while (i < source.length) {
      if (source[i] === "\\") i += 2;
      else if (source[i] === "`") return void i++;
      else if (source.startsWith("${", i)) {
        i += 2;
        templateDepths.push(depth++);
        return;
      } else i++;
    }
  };

  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (source.startsWith("//", i) || source.startsWith("/*", i)) {
      const close = source[i + 1] === "/" ? endOfLine(source, i) : source.indexOf("*/", i + 2) + 2;
      const end = close < i + 2 ? source.length : close;
      out.push({ line: source.slice(0, i).split("\n").length, start: i, end });
      i = end;
      continue;
    }
    if (c === '"' || c === "'") i = endOfQuoted(source, i, c);
    else if (c === "`") {
      i++;
      skipTemplateText();
    } else if (c === "/" && regexMayStart(before)) i = endOfRegex(source, i);
    else if (/[\w$]/.test(c)) {
      const word = /^[\w$]+/.exec(source.slice(i, i + 200))![0];
      i += word.length;
      before = word;
      continue;
    } else {
      i++;
      if (c === "{") depth++;
      if (c === "}" && --depth === templateDepths.at(-1)) {
        templateDepths.pop();
        skipTemplateText();
      }
    }
    before = c;
  }
  return out;
}

const endOfLine = (s: string, from: number) => {
  const at = s.indexOf("\n", from);
  return at < 0 ? s.length : at;
};

function endOfQuoted(s: string, from: number, quote: string): number {
  for (let i = from + 1; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === quote || s[i] === "\n") return i + 1;
  }
  return s.length;
}

const regexMayStart = (before: string) => (/^[\w$]/.test(before) ? REGEX_MAY_FOLLOW_WORD.has(before) : !/^[)\]}"'`<]/.test(before));

function endOfRegex(s: string, from: number): number {
  let inClass = false;
  for (let i = from + 1; i < s.length && s[i] !== "\n"; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "[") inClass = true;
    else if (s[i] === "]") inClass = false;
    else if (s[i] === "/" && !inClass) return i + 1;
  }
  return from + 1;
}
