import { defineConfig } from 'prisma/config';
import { getDatabaseUrl, loadEnvFile } from './src/backend/lib/env';

loadEnvFile();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: getDatabaseUrl(),
  },
});
