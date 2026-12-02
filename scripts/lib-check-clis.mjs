import fs from 'node:fs';
import path from 'node:path';

// Catalog fixtures refresh other providers in the background too. Never launch a real CLI.
export function unavailableCliPath(tmp, names = ['claude', 'codex', 'agy', 'opencode', 'cursor-agent', 'agent'], basePath = path.dirname(process.execPath)) {
  const bin = path.join(tmp, 'unavailable-bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(bin, name + (process.platform === 'win32' ? '.cmd' : '')),
    process.platform === 'win32' ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return bin + path.delimiter + basePath;
}
