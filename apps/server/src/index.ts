import { createServer } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { app } = await createServer(config);

await app.listen({ port: config.port, host: config.host });
console.log(`Didadi server listening on http://${config.host}:${config.port}`);
