import { createApp } from './app.js';

const svc = createApp();
const server = await svc.start();
console.log(`[tomato-live] listening on :${svc.config.port} (eval hook ${svc.config.enableEval ? 'ON' : 'off'}, AI support ${svc.config.anthropicApiKey ? 'LLM' : 'rules'})`);
const shutdown = async () => { await svc.stop(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
void server;
