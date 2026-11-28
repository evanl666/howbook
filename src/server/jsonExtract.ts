/** Pulling one JSON object out of a model's reply, however it was wrapped. */

/**
 * Finds and parses the JSON object in a model's text.
 *
 * Tries, in order: the whole text, the last ```json fenced block, then the
 * first balanced `{...}` span (string-aware, so braces inside strings are fine).
 *
 * @param text - The model's reply.
 * @returns The parsed object.
 * @throws Error with a short reason when the text is empty or holds no JSON object.
 */
export function extractJson(text: string): unknown {
  const t = text.trim();
  if (!t) throw new Error("the reply was empty");
  const direct = tryParse(t);
  if (direct.ok) return direct.value;

  const fences = [...t.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (const m of fences.reverse()) {
    const r = tryParse(m[1]!.trim());
    if (r.ok) return r.value;
  }

  const span = firstBalancedObject(t);
  if (span) {
    const r = tryParse(span);
    if (r.ok) return r.value;
    const fixed = tryParse(removeTrailingCommas(span));
    if (fixed.ok) return fixed.value;
    throw new Error(`the JSON in the reply did not parse: ${r.error}`);
  }
  throw new Error("the reply held no JSON object");
}

function tryParse(s: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const value: unknown = JSON.parse(s);
    if (value && typeof value === "object" && !Array.isArray(value)) return { ok: true, value };
    return { ok: false, error: "not an object" };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Removes commas right before a closing bracket, outside strings. */
export function removeTrailingCommas(s: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inString) {
      out += c;
      if (c === "\\") {
        out += s[i + 1] ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ",") {
      const rest = s.slice(i + 1).trimStart();
      if (rest.startsWith("}") || rest.startsWith("]")) continue;
    }
    out += c;
  }
  return out;
}

/** The first `{...}` span with balanced braces, ignoring braces inside strings. */
export function firstBalancedObject(s: string): string | undefined {
  const start = s.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return undefined;
}
