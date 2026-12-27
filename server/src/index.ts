import { env } from './config/env';
import { startServer } from './server';
import { logger } from './utils/logger';
import { isDatabaseUnavailable } from './utils/prisma';

const server = await startServer({ port: env.SERVER_PORT, supervise: env.SIMULATOR }).catch((err) => {
  if (isDatabaseUnavailable(err)) {
    const at = URL.canParse(env.DATABASE_URL) ? new URL(env.DATABASE_URL).host : 'the configured address';
    logger.fatal(`Cannot reach the database at ${at}. Start PostgreSQL (npm run db:local, or docker compose up -d db) and check DATABASE_URL.`);
  } else logger.fatal({ err }, 'could not start the server');
  process.exit(1);
});

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info({ signal }, 'shutting down');
  setTimeout(() => process.exit(1), 12_000).unref();
  await server.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
