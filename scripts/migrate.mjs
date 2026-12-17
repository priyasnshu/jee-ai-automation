import { runMigrations, closeDb } from '../src/database/index.js';

try {
  await runMigrations();
  console.log('Migrations complete.');
} finally {
  await closeDb();
}
