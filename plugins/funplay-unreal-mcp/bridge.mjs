import {readFileSync} from 'node:fs';
const file = '__DSH_SUITE_FUNPLAY_UNREAL_MCP_UNREAL_SETTINGS_JSON__';
try {
  const {auth_token,server_port,server_enabled}=JSON.parse(readFileSync(file,'utf8'));
  if (!server_enabled || !auth_token || !Number.isInteger(server_port) || server_port < 1 || server_port > 65535) throw Error();
  process.env.FUNPLAY_UNREAL_MCP_TOKEN=auth_token;
  process.env.FUNPLAY_UNREAL_MCP_URL=`http://127.0.0.1:${server_port}/`;
} catch {console.error('Funplay unavailable: open the configured Unreal project and enable Funplay MCP.'); process.exit(1);}
await import('./upstream.mjs');
