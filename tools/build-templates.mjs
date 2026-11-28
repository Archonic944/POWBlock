// Compiles the challenge templates (src/pow/template.js) and writes them prebuilt, so
// the Worker never spends its 10 ms of CPU compiling one. They depend on the puzzle
// code and DEFAULTS, not on the secret, so rebuild them whenever src/pow/ changes;
// wrangler does this before every dev and deploy run.
// Usage: node tools/build-templates.mjs [out dir]   (default build/templates)
import fs from 'node:fs';
import path from 'node:path';
import { createPow, TEMPLATE_KEYS } from '../src/pow/index.js';
import { serializeTemplate } from '../src/pow/template.js';

const out = process.argv[2] ?? 'build/templates';
fs.mkdirSync(out, { recursive: true });
const pow = createPow({ secret: 'template-build' });
for (const key of TEMPLATE_KEYS) {
  const t0 = performance.now(), bytes = serializeTemplate(pow.template(key)), file = path.join(out, `${key.replace(':', '-')}.bin`);
  fs.writeFileSync(file, bytes);
  console.log(`${file}: ${(bytes.length / 1e6).toFixed(2)} MB in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
