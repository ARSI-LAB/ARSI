/** Bound UTF-8 text without splitting a character; every omission is explicit. */
export function excerpt(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const take = (value: string, budget: number): string => {
    let result = '';
    let bytes = 0;
    for (const char of value) {
      bytes += Buffer.byteLength(char);
      if (bytes > budget) break;
      result += char;
    }
    return result;
  };
  const half = Math.max(0, Math.floor((maxBytes - 100) / 2));
  return (
    take(text, half) +
    '\n[... middle omitted; consult supplied supplementary evidence when available ...]\n' +
    Array.from(take(Array.from(text).reverse().join(''), half))
      .reverse()
      .join('')
  );
}
