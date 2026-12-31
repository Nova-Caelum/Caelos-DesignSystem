// A finding as one line, the same for every caller: `recipes/<file>:<line>: <what> <fix>`. A file that is not there has
// no line, and neither has the folder. The token catalog is no file of recipes/.
export function findingLine({ file, line, what, fix }) {
  const where = file === 'token_catalog' ? file : `recipes/${file}`;
  return `${where}${file && line ? `:${line}` : ''}: ${what} ${fix}`;
}
