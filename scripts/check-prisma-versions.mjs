#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const manifestPath = resolve(process.argv[2] ?? 'package.json');
const versionsByName = z.record(z.string(), z.string());
const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const manifest = z
  .object(Object.fromEntries(sections.map((section) => [section, versionsByName.optional()])))
  .parse(JSON.parse(readFileSync(manifestPath, 'utf8')));
// Only the client is a runtime dependency. The build bundles the adapter, and the
// CLI (generation, development migrations, `pnpm db:studio`) stays out of npm installs.
const sectionByName = {
  '@prisma/adapter-better-sqlite3': 'devDependencies',
  '@prisma/client': 'dependencies',
  prisma: 'devDependencies',
};
const dependencyNames = Object.keys(sectionByName);
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// Optional and peer dependencies also reach npm installs, so each package may
// appear only in its own section.
for (const [name, section] of Object.entries(sectionByName)) {
  for (const other of sections) {
    if (other !== section && manifest[other]?.[name] !== undefined) {
      throw new Error(`${name} belongs in ${section}, not ${other}`);
    }
  }
}

const versions = dependencyNames.map((name) => {
  const section = sectionByName[name];
  const version = manifest[section]?.[name];
  if (typeof version !== 'string' || !exactVersion.test(version)) {
    throw new Error(`${name} must be pinned exactly in ${section}, got ${String(version)}`);
  }
  return version;
});

if (new Set(versions).size !== 1) {
  throw new Error(
    `Prisma versions must match: ${dependencyNames
      .map((name, index) => `${name}=${versions[index]}`)
      .join(', ')}`
  );
}

process.stdout.write(`Prisma dependencies are pinned to ${versions[0]}.\n`);
