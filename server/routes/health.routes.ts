import { Router } from 'express';
import type { HealthLiveResponse, HealthReadyResponse } from '../../shared/schemas/api.ts';
import { checkDatabaseReadiness } from '../db/pool.ts';

export const healthRouter = Router();

healthRouter.get('/live', (_req, res) => {
  const body: HealthLiveResponse = {
    status: 'ok',
    timestamp: new Date().toISOString(),
  };
  res.status(200).json(body);
});

healthRouter.get('/ready', async (_req, res) => {
  const database = await checkDatabaseReadiness();
  const ready = database.configured && database.connected && database.schemaReady;
  const body: HealthReadyResponse = {
    status: ready ? 'ready' : 'not_ready',
    database,
    timestamp: new Date().toISOString(),
  };
  res.status(ready ? 200 : 503).json(body);
});
