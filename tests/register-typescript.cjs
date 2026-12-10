const { readFileSync } = require('node:fs');
const ts = require('typescript');

require.extensions['.txt'] = (module, filename) => {
  module.exports = { default: readFileSync(filename, 'utf8') };
};

// Load the actual Worker modules without a bundler or local secret files.
require.extensions['.ts'] = (module, filename) => {
  const requireModule = module.require.bind(module);
  module.require = (request) => request.endsWith('.wasm?module')
    ? { default: new WebAssembly.Module(readFileSync(require.resolve(request.slice(0, -7)))) }
    : requireModule(
    request.endsWith('.txt?raw') ? request.slice(0, -'?raw'.length) : request
  );
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: filename,
  });
  module._compile(outputText, filename);
};
