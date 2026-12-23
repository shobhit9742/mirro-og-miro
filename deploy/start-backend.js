import {spawn} from 'node:child_process';

for (const name of ['MONGO_URL', 'MIRRO_WEB_ORIGIN']) {
  if (!process.env[name]) throw new Error(name + ' is required');
}
if ((process.env.INTERNAL_SECRET || '').length < 32) {
  throw new Error('INTERNAL_SECRET must contain at least 32 characters');
}
const env = {
  ...process.env,
  BIND_HOST: '127.0.0.1',
  API_PORT: '3000',
  SYNC_PORT: '3001',
  API_ORIGIN: 'http://127.0.0.1:3000',
  SYNC_ORIGIN: 'http://127.0.0.1:3001',
  MIRRO_BACKEND_SITE: process.env.MIRRO_BACKEND_SITE || ':' + (process.env.PORT || '8080')
};
const services = [
  ['api', process.execPath, ['apps/api/src/index.js']],
  ['sync', process.execPath, ['apps/sync/src/index.js']],
  ['worker', process.execPath, ['apps/worker/src/index.js']],
  ['gateway', process.env.CADDY_BIN || 'caddy', ['run', '--config', 'deploy/Caddyfile', '--adapter', 'caddyfile']]
];
const children = services.map(([name, command, args]) => {
  const child = spawn(command, args, {env, stdio:'inherit'});
  child.once('error', (error) => {
    console.error(name, 'could not start:', error.code);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    if (stopping) return;
    console.error(name, 'exited:', code ?? signal);
    stop(1);
  });
  return child;
});

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
  const deadline = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 5000);
  deadline.unref();
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
