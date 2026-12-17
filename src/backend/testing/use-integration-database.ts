import { afterAll, beforeAll } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from './integration-db';

/** One migrated database per suite. Register before any seed hooks. */
export function useIntegrationDatabase(): Pick<IntegrationDatabase, 'prisma'> {
  let database: IntegrationDatabase | undefined;
  beforeAll(async () => {
    database = await createIntegrationDatabase();
  }, 30_000);
  afterAll(async () => {
    if (database) {
      await destroyIntegrationDatabase(database);
    }
  });
  return {
    get prisma() {
      if (!database) {
        throw new Error('Integration database accessed before suite setup');
      }
      return database.prisma;
    },
  };
}
