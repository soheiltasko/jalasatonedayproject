import { buildApp } from './app.js';
import { configFromEnv } from './config.js';
import { seedDemoData } from './seed.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

async function main(): Promise<void> {
  const config = configFromEnv();

  if (!LOOPBACK.has(config.host) && !config.allowRemoteBind) {
    console.error(
      `[api] refusing to bind ${config.host}: the companion is loopback-only by default.\n` +
        '      Set MI_ALLOW_REMOTE=1 (and a strong MI_DEV_TOKEN) to expose it on the network.'
    );
    process.exit(1);
  }

  const built = await buildApp({ config });
  const counts = await seedDemoData(built, { enabled: process.env.MI_SEED !== '0' });

  const close = async (signal: string): Promise<void> => {
    console.log(`\n[api] ${signal} received, draining jobs…`);
    await built.runner.drain(2000);
    await built.app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void close('SIGINT'));
  process.on('SIGTERM', () => void close('SIGTERM'));

  await built.app.listen({ host: config.host, port: config.port });

  const banner = [
    '',
    '  AI Meeting Intelligence — local companion API',
    `  listen      http://${config.host}:${config.port}`,
    `  console     http://${config.host}:${config.port}/`,
    `  openapi     http://${config.host}:${config.port}/v1/openapi.json`,
    `  bearer      ${built.token}`,
    `  storage     in-memory (durable: false)  ${counts.demo ? '· demo meeting seeded' : ''}`,
    `  providers   ${config.allowNetworkProviders ? 'network ENABLED' : 'network disabled (mock only)'}`,
    `  audio       capture=false (no hardware in this sandbox)`,
    '',
  ].join('\n');
  console.log(banner);
}

main().catch((err) => {
  console.error('[api] fatal:', err);
  process.exit(1);
});
