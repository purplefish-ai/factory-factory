// Runs a command while a local registry serves the packed tarball the way the
// npm registry serves a published version, so a consumer install goes through
// the same path as `npx factory-factory@<version>`:
//
//   node scripts/packed-registry.mjs <tarball> <command> [args...]
//
// npm installs a dependency's npm-shrinkwrap.json only when the registry's
// version metadata says `_hasShrinkwrap: true`. The registry derives that from
// the published tarball; npm itself never sets it for a local tarball, so
// `npm exec --package ./factory-factory.tgz` would ignore the shrinkwrap and
// resolve every dependency afresh. Every other request is redirected to the
// public registry. The command gets `npm_config_registry`; `npm` runs through
// the npm CLI next to this Node, so Windows needs no shell.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const UPSTREAM = 'https://registry.npmjs.org';
const [tarball, command, ...args] = process.argv.slice(2);
if (!(tarball && command)) {
  throw new Error('Usage: packed-registry.mjs <tarball> <command> [args...]');
}

// The package.json inside the tarball, read from its ustar entries.
function packedManifest(archive) {
  const tar = gunzipSync(archive);
  let offset = 0;
  while (offset + 512 <= tar.length && tar[offset] !== 0) {
    const field = (start, length) =>
      tar
        .subarray(offset + start, offset + start + length)
        .toString('utf8')
        .replace(/\0.*$/s, '');
    const name = `${field(345, 155) ? `${field(345, 155)}/` : ''}${field(0, 100)}`;
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    if (name === 'package/package.json') {
      return JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString('utf8'));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${tarball} has no package/package.json`);
}

const archive = readFileSync(tarball);
const manifest = packedManifest(archive);
if (manifest.name !== 'factory-factory') {
  throw new Error(`${tarball} is ${manifest.name}, not factory-factory`);
}
const hasShrinkwrap = gunzipSync(archive).includes('package/npm-shrinkwrap.json');
const file = `factory-factory-${manifest.version}.tgz`;

const server = createServer((request, response) => {
  const path = (request.url ?? '/').split('?')[0];
  if (path === '/factory-factory') {
    const origin = `http://${request.headers.host}`;
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        name: manifest.name,
        'dist-tags': { latest: manifest.version },
        versions: {
          [manifest.version]: {
            ...manifest,
            _id: `${manifest.name}@${manifest.version}`,
            _hasShrinkwrap: hasShrinkwrap,
            dist: {
              tarball: `${origin}/factory-factory/-/${file}`,
              integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
              shasum: createHash('sha1').update(archive).digest('hex'),
            },
          },
        },
        time: { [manifest.version]: new Date(0).toISOString() },
      })
    );
    return;
  }
  if (path === `/factory-factory/-/${file}`) {
    response.setHeader('content-type', 'application/octet-stream');
    response.end(archive);
    return;
  }
  // 307 keeps the method and body of audit requests.
  response.writeHead(307, { location: `${UPSTREAM}${request.url}` });
  response.end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Expected a local registry port');
}

function npmCli() {
  const candidates = [
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
  ];
  const cli = candidates.find((candidate) => existsSync(candidate));
  if (!cli) {
    throw new Error(`No npm CLI next to ${process.execPath}`);
  }
  return cli;
}

const [executable, argv] =
  command === 'npm'
    ? [process.execPath, [npmCli(), ...args]]
    : command === 'node'
      ? [process.execPath, args]
      : [command, args];
const child = spawn(executable, argv, {
  stdio: 'inherit',
  env: { ...process.env, npm_config_registry: `http://127.0.0.1:${address.port}/` },
});
const code = await new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
});
server.close();
process.exitCode = code;
