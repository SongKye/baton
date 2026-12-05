// "Open in VS Code" (#179): a vscode:// link for a folder on this PC, plus a best-effort check that VS Code
// (and, on WSL, its WSL extension) is installed so the UI can show a setup guide instead of a dead click.
// The browser opens the link itself; Baton never launches VS Code, so nothing runs without the user's click.
import fs from 'node:fs';
import path from 'node:path';
import { IS_WIN, IS_MAC, IS_WSL, which, wslDistro, sh } from './platform.js';
import { HOME } from './util.js';

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const listDir = (p) => { try { return fs.readdirSync(p); } catch { return []; } };

/** `~/x` or an absolute path → absolute path on this machine. */
export function expandHome(p) {
  const s = String(p || '');
  return s === '~' || /^~[\\/]/.test(s) ? path.join(HOME, s.slice(1)) : path.resolve(s);
}

/** vscode:// URL that opens `abs` as a folder window (VS Code focuses the window that already has it). */
export function vscodeUrl(abs, { os: osName = IS_WSL ? 'wsl' : IS_WIN ? 'windows' : 'posix', distro = wslDistro() } = {}) {
  let p = String(abs).replace(/\\/g, '/').replace(/\/+$/, '');
  if (!p.startsWith('/')) p = `/${p}`; // C:/Users/… → /C:/Users/…
  const enc = p.split('/').map((part) => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/');
  if (osName === 'wsl') return distro ? `vscode://vscode-remote/wsl+${encodeURIComponent(distro)}${enc}` : null;
  return `vscode://file${enc}/`;
}

// Windows user folders as seen from WSL (/mnt/c/Users/<name>), skipping the built-in profiles.
function windowsHomesFromWsl() {
  const root = '/mnt/c/Users';
  return listDir(root).filter((n) => !/^(Public|Default|Default User|All Users|desktop\.ini)$/i.test(n)).map((n) => path.join(root, n));
}

async function detect() {
  if (IS_WSL) {
    // VS Code lives on the Windows side; it reaches this Linux through its WSL extension.
    const homes = windowsHomesFromWsl();
    if (!exists('/mnt/c')) return { installed: null, wslExt: null };
    const installed = Boolean(which('code'))
      || exists('/mnt/c/Program Files/Microsoft VS Code/Code.exe')
      || homes.some((h) => exists(path.join(h, 'AppData/Local/Programs/Microsoft VS Code/Code.exe')));
    const extDirs = homes.map((h) => path.join(h, '.vscode/extensions')).filter(exists);
    const wslExt = extDirs.length ? extDirs.some((d) => listDir(d).some((n) => /^ms-vscode-remote\.remote-wsl-/i.test(n))) : null;
    return { installed, wslExt: installed ? wslExt : null };
  }
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
    const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    return { installed: Boolean(which('code')) || exists(path.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe')) || pf.some((d) => exists(path.join(d, 'Microsoft VS Code', 'Code.exe'))) };
  }
  if (IS_MAC) {
    return { installed: Boolean(which('code')) || ['/Applications', path.join(HOME, 'Applications')].some((d) => exists(path.join(d, 'Visual Studio Code.app'))) };
  }
  // Linux: what matters is that something handles vscode:// links (deb/rpm/snap/flatpak register it; a tarball doesn't).
  const handler = which('xdg-mime') ? (await sh('xdg-mime', ['query', 'default', 'x-scheme-handler/vscode'], 3000)).trim() : '';
  if (handler) return { installed: true };
  const found = Boolean(which('code')) || ['/usr/share/code/code', '/snap/bin/code', '/var/lib/flatpak/app/com.visualstudio.code', path.join(HOME, '.local/share/flatpak/app/com.visualstudio.code')].some(exists);
  // VS Code is there but nothing claims vscode:// (unpacked archive): the link would do nothing.
  return { installed: found ? (which('xdg-mime') ? 'nohandler' : true) : false };
}

let cache = null;
/** { installed: true|false|'nohandler'|null, wslExt?: bool|null } — null = couldn't tell (open the link anyway). */
export async function vscodeStatus({ fresh = false } = {}) {
  // A miss is re-checked every time, so installing VS Code and clicking again just works.
  if (!fresh && cache && cache.at > Date.now() - 60_000 && cache.value.installed === true && cache.value.wslExt !== false) return cache.value;
  const value = await detect().catch(() => ({ installed: null }));
  cache = { at: Date.now(), value };
  return value;
}

export const VSCODE_OS = IS_WSL ? 'wsl' : IS_WIN ? 'windows' : IS_MAC ? 'macos' : 'linux';
