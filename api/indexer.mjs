import { createLocalIndexerServer, loadConfig } from '../services/local-indexer.mjs';
import { indexerEnv, route } from '../services/hosted-testnet.mjs';

const server = createLocalIndexerServer(loadConfig(indexerEnv));
export default function handler(req, res) {
  req.url = route(req, 'indexer');
  return server.listeners('request')[0](req, res);
}
