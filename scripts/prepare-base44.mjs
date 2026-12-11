import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = await mkdtemp(join(tmpdir(), 'breakframe-base44-'));
const base44 = join(release, 'base44');
const shared = join(base44, 'shared');
await mkdir(shared, { recursive: true });

await build({
  root, configFile: false, logLevel: 'warn', publicDir: false,
  build: {
    target: 'es2022', outDir: shared, emptyOutDir: false,
    lib: { entry: resolve(root, 'backend/hosted/entry.ts'), formats: ['es'], fileName: () => 'studio.js' },
  },
});

const sdk = JSON.parse(await readFile(join(root, 'node_modules/@base44/sdk/package.json'), 'utf8'));
const { hostedEndpoints, OASIS_REVIEW_FUNCTION } = await import(pathToFileURL(join(shared, 'studio.js')).href);
for (const endpoint of hostedEndpoints) {
  const directory = join(base44, 'functions', endpoint);
  await mkdir(directory, { recursive: true });
  const oasis = endpoint === OASIS_REVIEW_FUNCTION;
  const settings = oasis ? ", { apiKey: secrets.get('OASIS_API_KEY'), target: secrets.get('OASIS_REVIEW_TARGET') }" : '';
  const source = [
    `import { createClientFromRequest } from 'npm:@base44/sdk@${sdk.version}';`,
    ...(oasis ? ["import { secrets } from 'base44:runtime';"] : []),
    `import { handleHostedRequest } from '${relative(directory, join(shared, 'studio.js'))}';`,
    '',
    `export default (request: Request) => handleHostedRequest('${endpoint}', request, createClientFromRequest${settings});`,
    '',
  ].join('\n');
  await writeFile(join(directory, 'entry.ts'), source);
}

await cp(join(root, 'backend/base44/entities'), join(base44, 'entities'), { recursive: true });
await cp(join(root, 'dist'), join(release, 'dist'), { recursive: true });
await writeFile(join(base44, 'config.jsonc'), JSON.stringify({
  name: 'breakframe-backend',
  visibility: 'public',
  site: { outputDirectory: './dist' },
}, null, 2) + '\n');

console.log(`Staged ${hostedEndpoints.length} Base44 functions, entity schemas, and the built site at ${release}`);
