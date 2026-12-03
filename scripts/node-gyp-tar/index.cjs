const { Duplex } = require('node:stream');
const tar = require('tar');

// node-gyp 12 passes either a filename or a pipeline destination to extract.
// tar 8 consumes the incoming archive through its input option.
function extract(options = {}, paths) {
  if (options.file || options.input) return tar.extract(options, paths);
  return Duplex.from(input => tar.extract({ ...options, input }, paths));
}

module.exports = { ...tar, extract, x: extract };
