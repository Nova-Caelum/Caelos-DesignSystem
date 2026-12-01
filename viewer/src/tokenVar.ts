const lowerUpperBoundary = /([\p{Ll}\d])(\p{Lu})/gu;
const acronymBoundary = /(\p{Lu})(\p{Lu}\p{Ll})/gu;
const nonWordCharacters = /[^\p{L}\d]+/gu;

export function tokenCssVariable(path: string) {
  const name = path
    .trim()
    .replace(lowerUpperBoundary, '$1-$2')
    .replace(acronymBoundary, '$1-$2')
    .replace(nonWordCharacters, '-')
    .replace(/^-|-$/gu, '')
    .toLowerCase();
  return `--${name}`;
}
