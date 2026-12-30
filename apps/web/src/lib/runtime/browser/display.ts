import { type ChildProcess, spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

let shared: Promise<string> | undefined;
let server: ChildProcess | undefined;

function start() {
  return new Promise<string>((resolve, reject) => {
    // Xvfb picks a free display itself and reports its number on descriptor 3. A killed worker
    // cannot stop it, so it also ends itself a few seconds after its last window closes.
    const child = spawn(
      'Xvfb',
      ['-displayfd', '3', '-screen', '0', '1440x1100x24', '-nolisten', 'tcp', '-terminate', '5'],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] },
    );
    server = child;
    process.once('exit', closeBrowserDisplay);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('The virtual display did not start in time.'));
    }, 10_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      shared = undefined;
      reject(new Error('Agent browsers need Xvfb when there is no screen.', { cause: error }));
    });
    child.once('exit', () => {
      clearTimeout(timer);
      if (server === child) {
        server = undefined;
        shared = undefined;
        process.off('exit', closeBrowserDisplay);
      }
      reject(new Error('The virtual display stopped.'));
    });
    let output = '';
    (child.stdio[3] as Readable).on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (!output.includes('\n')) return;
      clearTimeout(timer);
      resolve(`:${output.trim()}`);
    });
  });
}

/**
 * The display Chromium opens its window on. A server has no screen, so Linux without one gets a
 * virtual display; elsewhere the window opens on the desktop.
 */
export async function browserDisplay() {
  if (process.platform !== 'linux' || process.env.DISPLAY) return process.env.DISPLAY;
  shared ??= start();
  return shared;
}

export function closeBrowserDisplay() {
  const current = server;
  server = undefined;
  shared = undefined;
  process.off('exit', closeBrowserDisplay);
  current?.kill();
}
