#!/usr/bin/env node
/* Run the .NET API and the Angular dev server together.
   Usage: npm run dev
   Ctrl-C stops both. */
import { spawn } from 'node:child_process';
import process from 'node:process';

const children = [];
let shuttingDown = false;

function run(name, command, args) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: process.env,
  });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.log(`\n[dev] ${name} exited (${signal ?? code}). Stopping the other process.`);
    shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('[dev] starting ASP.NET Core API on http://localhost:5080 …');
run('api', 'dotnet', ['run', '--project', 'api/FlociLab.Api', '--no-launch-profile']);

console.log('[dev] starting Angular on http://localhost:4200 …');
run('web', 'npx', ['ng', 'serve', '--proxy-config', 'proxy.conf.json']);
