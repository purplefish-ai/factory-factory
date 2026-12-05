// Imported first by the backend entry and the Prisma client module, so `.env`
// is in `process.env` before any module reads configuration.
import { loadEnvFile } from './lib/env';

loadEnvFile();
