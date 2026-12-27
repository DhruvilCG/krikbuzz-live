// Runs a private PostgreSQL cluster inside the project (./.pgdata, port 5544) using
// locally installed PostgreSQL binaries. An alternative to `docker compose up db`.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = join(root, '.pgdata');
const port = process.env.LOCAL_DB_PORT ?? '5544';
const exe = process.platform === 'win32' ? '.exe' : '';
const version = (name) => parseInt(name.replace(/\D/g, '') || '0', 10);

function findBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  for (const base of ['C:/Program Files/PostgreSQL', '/usr/lib/postgresql', '/opt/homebrew/opt', '/usr/local/opt']) {
    if (!existsSync(base)) continue;
    for (const v of readdirSync(base).sort((a, b) => version(b) - version(a))) {
      const bin = join(base, v, 'bin');
      if (existsSync(join(bin, `initdb${exe}`))) return bin;
    }
  }
  throw new Error('PostgreSQL binaries not found. Set PG_BIN or use Docker Compose.');
}

const bin = findBin();
const tool = (n) => join(bin, n + exe);
const run = (n, args) => execFileSync(tool(n), args, { stdio: 'inherit' });
const isUp = () => spawnSync(tool('pg_ctl'), ['status', '-D', data]).status === 0;

if (process.argv[2] === 'stop') {
  if (isUp()) run('pg_ctl', ['stop', '-D', data, '-m', 'fast']);
} else {
  if (!existsSync(data)) run('initdb', ['-D', data, '-U', 'krikbuzz', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
  if (!isUp()) {
    // stdio must be ignored: the postmaster inherits the handles and would keep this process open.
    const r = spawnSync(tool('pg_ctl'), ['start', '-w', '-D', data, '-l', join(data, 'server.log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`], { stdio: 'ignore' });
    if (r.status !== 0) throw new Error(`PostgreSQL failed to start; see ${join(data, 'server.log')}`);
  }
  for (const db of ['krikbuzz', 'krikbuzz_test']) {
    const has = execFileSync(tool('psql'), ['-h', '127.0.0.1', '-p', port, '-U', 'krikbuzz', '-d', 'postgres', '-tAc', `select 1 from pg_database where datname='${db}'`]).toString().trim();
    if (!has) run('createdb', ['-h', '127.0.0.1', '-p', port, '-U', 'krikbuzz', db]);
  }
  console.log(`PostgreSQL ready: postgresql://krikbuzz@127.0.0.1:${port}/krikbuzz`);
}
