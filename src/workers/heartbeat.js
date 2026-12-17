import os from 'node:os';
import { dbRun } from '../database/index.js';

export async function workerHeartbeat(status = 'running') {
  await dbRun(`
    INSERT INTO worker_heartbeat (id, process_id, host, status, updated_at)
    VALUES (1, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      process_id = excluded.process_id,
      host = excluded.host,
      status = excluded.status,
      updated_at = CURRENT_TIMESTAMP
  `, [process.pid, os.hostname(), status]);
}
