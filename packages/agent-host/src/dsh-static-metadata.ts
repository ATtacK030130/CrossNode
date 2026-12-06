/** Read literal constants from an installed module without importing or executing it. */
export function staticConstant(source: string, name: string): unknown {
  const active = new Set<string>();
  let nodes = 0;
  function constant(id: string): unknown {
    if (active.has(id) || active.size > 12 || !/^[A-Z][A-Z0-9_]*$/.test(id))
      throw new Error('unsupported metadata');
    const match = new RegExp('\\b(?:const|let|var)\\s+' + id + '\\s*(?::[^=;]+)?=').exec(source);
    if (!match) throw new Error('missing metadata');
    active.add(id);
    const parsed = literal(match.index + match[0].length, 0);
    active.delete(id);
    if (!/^[;,]/.test(source.slice(space(parsed.end)))) throw new Error('nonliteral metadata');
    return parsed.value;
  }
  function space(offset: number): number {
    while (true) {
      const hit = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/.exec(source.slice(offset));
      if (!hit) return offset;
      offset += hit[0].length;
    }
  }
  function literal(start: number, depth: number): { value: any; end: number } {
    if (++nodes > 12000 || depth > 24) throw new Error('metadata limit');
    let at = space(start);
    const ch = source[at];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let out = '';
      at++;
      while (at < source.length) {
        const next = source[at++];
        if (next === quote) return { value: out, end: at };
        if (next !== '\\') {
          out += next;
          continue;
        }
        const escaped = source[at++];
        if (escaped === 'u') {
          const hex = source.slice(at, at + 4);
          if (!/^[a-f\d]{4}$/i.test(hex)) throw new Error('invalid string');
          out += String.fromCharCode(parseInt(hex, 16));
          at += 4;
        } else if (escaped === 'x') {
          const hex = source.slice(at, at + 2);
          if (!/^[a-f\d]{2}$/i.test(hex)) throw new Error('invalid string');
          out += String.fromCharCode(parseInt(hex, 16));
          at += 2;
        } else {
          const chars: Record<string, string> = {
            n: '\n',
            r: '\r',
            t: '\t',
            b: '\b',
            f: '\f',
            v: '\v',
            '0': '\0',
          };
          out += chars[escaped] ?? escaped;
        }
      }
      throw new Error('invalid string');
    }
    if (ch === '[' || ch === '{') {
      const arr = ch === '[';
      const result: any = arr ? [] : Object.create(null);
      const close = arr ? ']' : '}';
      at++;
      while (true) {
        at = space(at);
        if (source[at] === close) return { value: result, end: at + 1 };
        let key = '';
        if (!arr) {
          if (source[at] === '"' || source[at] === "'") {
            const k = literal(at, depth + 1);
            key = k.value;
            at = k.end;
          } else {
            const k = /^[A-Za-z_$][A-Za-z\d_$]*/.exec(source.slice(at));
            if (!k) throw new Error('invalid key');
            key = k[0];
            at += key.length;
          }
          if (['__proto__', 'prototype', 'constructor'].includes(key))
            throw new Error('invalid key');
          at = space(at);
          if (source[at++] !== ':') throw new Error('invalid object');
        }
        const value = literal(at, depth + 1);
        if (arr) result.push(value.value);
        else result[key] = value.value;
        at = space(value.end);
        if (source[at] === close) return { value: result, end: at + 1 };
        if (source[at++] !== ',') throw new Error('invalid collection');
      }
    }
    const number = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(source.slice(at));
    if (number) return { value: Number(number[0]), end: at + number[0].length };
    const word = /^[A-Za-z_$][A-Za-z\d_$]*/.exec(source.slice(at));
    if (!word) throw new Error('nonliteral value');
    return {
      value:
        word[0] === 'null'
          ? null
          : word[0] === 'true'
            ? true
            : word[0] === 'false'
              ? false
              : constant(word[0]),
      end: at + word[0].length,
    };
  }
  return constant(name);
}
