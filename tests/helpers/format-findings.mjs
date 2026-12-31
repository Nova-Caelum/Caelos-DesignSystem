// What the format check finds in a recipes folder, in the shape of the problems of the reader: { file, line, message }.
import { checkFormat } from '../../atelier-engine/card-format/index.mjs';

export const formatFindings = (directory, catalog) => checkFormat(directory, { catalog })
  .map(({ file, line, what, fix }) => ({ file, line, message: `${what} ${fix}` }));
