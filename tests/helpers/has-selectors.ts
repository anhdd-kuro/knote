function split(selector: string, list: boolean) {
  const out: string[] = [];
  let part = "", depth = 0, quote = "";
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "\\") {
      part += c + (selector[++i] ?? "");
      continue;
    }
    if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (!depth && (list ? c === "," : /[\s>+~]/.test(c))) {
      if (part.trim()) out.push(part.trim());
      part = "";
      continue;
    }
    part += c;
  }
  if (part.trim()) out.push(part.trim());
  return out;
}

function functions(compound: string) {
  const found: { name: string; args: string }[] = [];
  let rest = "";
  for (let i = 0; i < compound.length; i++) {
    const open = compound.slice(i).match(/^:([\w-]+)\(/);
    if (compound[i] === "\\") {
      rest += compound.slice(i, i + 2);
      i++;
    } else if (open) {
      const from = i + open[0].length;
      let depth = 1, quote = "", end = from;
      for (; end < compound.length && depth; end++) {
        const c = compound[end];
        if (c === "\\") end++;
        else if (quote) quote = c === quote ? "" : quote;
        else if (c === '"' || c === "'") quote = c;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      found.push({ name: open[1], args: compound.slice(from, end - 1) });
      i = end - 1;
    } else rest += compound[i];
  }
  return { found, rest };
}

const ALTERNATIVES = new Set(["is", "where", "matches"]);

const COMMON_ATTRIBUTE = /\[(?:type|role|title|style|href|tabindex|disabled|data-state|aria-[\w-]+)(?![\w-])[^\]]*\]/g;

function named(compound: string): boolean {
  const { found, rest } = functions(compound);
  if (/(?<!\\)[.#[]/.test(rest.replace(COMMON_ATTRIBUTE, ""))) return true;
  return !/^[a-z]/i.test(rest) && found.some((f) => ALTERNATIVES.has(f.name) && split(f.args, true).every((s) => named(split(s, false).at(-1) ?? "")));
}

const ATTRIBUTE = /\[(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\]"'])*\]/g;
const hasIn = (s: string) => /(?<!\\):has\(/.test(s.replace(ATTRIBUTE, ""));

export function wideHas(selectors: string): string[] {
  const out = new Set<string>();
  const check = (selector: string) => {
    const compounds = split(selector, false);
    if (compounds.slice(0, -1).some(hasIn) && !named(compounds.at(-1)!)) out.add(`subject without a class: ${selector}`);
    for (const compound of compounds) {
      const { found } = functions(compound);
      if (!named(compound) && found.some((f) => f.name === "has" && split(f.args, true).some((a) => a.startsWith("~")))) out.add(`:has(~) on any element: ${selector}`);
      for (const f of found) if (f.name !== "has") split(f.args, true).forEach(check);
    }
  };
  for (const selector of split(selectors.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " "), true)) check(selector);
  return [...out];
}

export function variantsWithHas(source: string): string[] {
  const out: string[] = [];
  for (const token of source.split(/\s+/)) {
    if (!token.includes(":has(")) continue;
    for (let from = token.indexOf("["); from >= 0; from = token.indexOf("[", from + 1)) {
      let end = from;
      for (let depth = 0; end < token.length; end++) {
        if (token[end] === "[") depth++;
        if (token[end] === "]" && !--depth) break;
      }
      const variant = token.slice(from + 1, end);
      if (token[end + 1] === ":" && hasIn(variant) && variant.includes("&")) out.push(variant.replace(/_/g, " ").replaceAll("&", ".x"));
    }
  }
  return out;
}
