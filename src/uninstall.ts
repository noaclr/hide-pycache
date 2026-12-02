import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { cleanupAllFromManifest, hasAnyLiveHost } from './core/managedStateStore';

interface EditorMapping {
  readonly extSegment: string;
  readonly userDirName: string;
}

const EDITOR_MAPPINGS: readonly EditorMapping[] = [
  { extSegment: '.vscode-insiders', userDirName: 'Code - Insiders' },
  { extSegment: '.vscode-oss', userDirName: 'VSCodium' },
  { extSegment: '.cursor', userDirName: 'Cursor' },
  { extSegment: '.windsurf', userDirName: 'Windsurf' },
  { extSegment: '.antigravity', userDirName: 'Antigravity' },
  { extSegment: '.vscode', userDirName: 'Code' },
];

function readExtensionId(extensionRoot: string): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8')
    ) as { publisher?: string; name?: string };
    if (pkg.publisher && pkg.name) {
      return `${pkg.publisher}.${pkg.name}`;
    }
  } catch {}
  return 'noaclr.hide-pycache';
}

function getConfigBase(): string {
  if (process.platform === 'win32') {
    return (
      process.env.VSCODE_APPDATA ||
      process.env.APPDATA ||
      path.join(os.homedir(), 'AppData', 'Roaming')
    );
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support');
  }
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

export function resolveStorageDirsForUninstall(extensionRoot: string): string[] {
  const extensionId = readExtensionId(extensionRoot);
  const dirs: string[] = [];

  if (process.env.VSCODE_PORTABLE) {
    const portableDir = path.join(
      process.env.VSCODE_PORTABLE,
      'user-data',
      'User',
      'globalStorage',
      extensionId
    );
    if (fs.existsSync(portableDir)) {
      dirs.push(portableDir);
      return dirs;
    }
  }

  const normalizedRoot = extensionRoot.replace(/\\/g, '/').toLowerCase();
  const segments = normalizedRoot.split('/');

  for (const serverDir of ['.vscode-server', '.vscode-server-insiders', '.cursor-server']) {
    const idx = segments.indexOf(serverDir);
    if (idx !== -1) {
      const serverRoot = extensionRoot.split(/[\\/]/).slice(0, idx + 1).join(path.sep);
      const candidate = path.join(serverRoot, 'data', 'User', 'globalStorage', extensionId);
      if (fs.existsSync(candidate)) {
        dirs.push(candidate);
        return dirs;
      }
    }
  }

  const configBase = getConfigBase();
  for (const mapping of EDITOR_MAPPINGS) {
    if (segments.includes(mapping.extSegment)) {
      const candidate = path.join(
        configBase,
        mapping.userDirName,
        'User',
        'globalStorage',
        extensionId
      );
      if (fs.existsSync(candidate)) {
        dirs.push(candidate);
      }
      return dirs;
    }
  }

  return dirs;
}

export function runUninstallCleanup(extensionRoot: string = path.resolve(__dirname, '..')): number {
  let totalCleaned = 0;
  for (const dir of resolveStorageDirsForUninstall(extensionRoot)) {
    if (hasAnyLiveHost(dir)) {
      continue;
    }
    totalCleaned += cleanupAllFromManifest(dir);
  }
  return totalCleaned;
}

if (require.main === module) {
  try {
    runUninstallCleanup();
  } catch {
    process.exitCode = 0;
  }
}
