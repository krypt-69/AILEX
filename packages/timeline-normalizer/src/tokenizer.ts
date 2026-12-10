/** §5.1 — lowercase, then regex [a-z0-9]+. Empty string → empty list. */
export function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g);
  return matches ?? [];
}
