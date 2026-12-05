import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';
import { workerSafeAliases } from '../scripts/vite-worker-aliases.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const config: StorybookConfig = {
  stories: [
    // Design-system stories; everything else now lives under src/client/.
    '../src/components/ui/**/*.stories.@(js|jsx|ts|tsx)',
    '../src/client/**/*.stories.@(js|jsx|ts|tsx)',
  ],

  addons: [
    '@storybook/addon-themes',
    '@storybook/addon-a11y',
    '@storybook/addon-docs',
    '@storybook/addon-vitest',
  ],

  framework: {
    name: '@storybook/react-vite',
    options: {},
  },

  staticDirs: ['../public'],

  viteFinal(config) {
    config.plugins = config.plugins || [];
    config.plugins.push(tailwindcss());

    config.resolve = config.resolve || {};
    config.resolve.alias = {
      ...config.resolve.alias,
      ...workerSafeAliases,
      '@': path.resolve(__dirname, '../src'),
      '@prisma-gen': path.resolve(__dirname, '../prisma/generated'),
    };

    // The diff highlighter's grammars load only inside its Web Worker, which
    // Vite's dependency scan does not follow. Prebundle them up front so the
    // first story that starts the worker cannot trigger a mid-run reload.
    config.optimizeDeps = config.optimizeDeps || {};
    config.optimizeDeps.include = [
      ...(config.optimizeDeps.include ?? []),
      'refractor',
      'refractor/graphql',
      'refractor/jsx',
      'refractor/tsx',
    ];

    // Storybook's prebundled chunks (iframe, docs renderer) exceed Vite's
    // default 500 kB warning threshold. Raise the limit to keep the build
    // log clean — these are vendor bundles we don't control.
    config.build = config.build || {};
    config.build.chunkSizeWarningLimit = 2000;

    return config;
  },

  typescript: {
    reactDocgen: 'react-docgen-typescript',
    check: false,
  },

  docs: {},
};

export default config;
