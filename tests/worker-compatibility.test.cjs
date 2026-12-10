const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

test('production workerd accepts the redirect mode used by credential-bearing requests', async () => {
  const { worker } = (await import('../cloudflare.config.ts')).default;
  const dir = mkdtempSync(join(tmpdir(), 'worker-compat-'));
  try {
    const script = `export default { async test() {
      const request = new Request('https://example.invalid', { redirect: 'error' });
      if (request.redirect !== 'error') throw new Error('Unexpected redirect policy');
    } }`;
    const config = `using Workerd = import "/workerd/workerd.capnp";
      const config :Workerd.Config = (services = [(name = "worker-test", worker = (
        compatibilityDate = ${JSON.stringify(worker.compatibilityDate)},
        compatibilityFlags = ${JSON.stringify(worker.compatibilityFlags)},
        modules = [(name = "worker", esModule = ${JSON.stringify(script)})]
      ))]);`;
    writeFileSync(join(dir, 'test.capnp'), config);
    execFileSync(resolve('node_modules/.bin/workerd'), ['test', 'test.capnp'], { cwd: dir, stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
