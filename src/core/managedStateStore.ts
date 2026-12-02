import * as fs from 'node:fs';
import * as path from 'node:path';
import { stripManagedExcludesFromJsonc } from './jsoncCleanup';

export interface PersistedManagedTarget {
  settingsPath: string;
  nestedInSettings?: boolean;
  files: string[];
  search: string[];
}

export interface PersistedManagedManifest {
  version: 1;
  global?: PersistedManagedTarget;
  workspaces: Record<string, PersistedManagedTarget>;
}

interface HostRecord {
  pid: number;
  workspaceKey?: string;
  startedAt: number;
}

const MANIFEST_FILENAME = 'managed-excludes.json';
const HOSTS_FILENAME = 'active-hosts.json';
const HOST_TTL_MS = 24 * 60 * 60 * 1000;

export function normalizePathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function readJsonSafe(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

function readManifest(manifestPath: string): PersistedManagedManifest {
  const raw = readJsonSafe(manifestPath);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 1, workspaces: {} };
  }
  const obj = raw as Record<string, unknown>;
  const workspaces: Record<string, PersistedManagedTarget> = {};
  if (obj.workspaces && typeof obj.workspaces === 'object' && !Array.isArray(obj.workspaces)) {
    for (const [k, v] of Object.entries(obj.workspaces as Record<string, unknown>)) {
      if (isValidTarget(v)) {
        workspaces[normalizePathKey(k)] = v;
      }
    }
  }
  const globalTarget = isValidTarget(obj.global) ? obj.global : undefined;
  return { version: 1, global: globalTarget, workspaces };
}

function isValidTarget(value: unknown): value is PersistedManagedTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const t = value as Record<string, unknown>;
  return (
    typeof t.settingsPath === 'string' &&
    Array.isArray(t.files) &&
    Array.isArray(t.search)
  );
}

function readHostRecords(hostsPath: string): HostRecord[] {
  const raw = readJsonSafe(hostsPath);
  if (!Array.isArray(raw)) {
    return [];
  }
  const now = Date.now();
  const records: HostRecord[] = [];
  for (const item of raw) {
    if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
      if (isPidAlive(item)) {
        records.push({ pid: item, startedAt: now });
      }
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.pid === 'number' &&
        Number.isInteger(rec.pid) &&
        rec.pid > 0 &&
        typeof rec.startedAt === 'number' &&
        now - rec.startedAt < HOST_TTL_MS &&
        isPidAlive(rec.pid)
      ) {
        records.push({
          pid: rec.pid,
          workspaceKey: typeof rec.workspaceKey === 'string' ? rec.workspaceKey : undefined,
          startedAt: rec.startedAt,
        });
      }
    }
  }
  return records;
}

function writeTextSafe(filePath: string, content: string): void {
  try {
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
      fs.writeFileSync(filePath, content, 'utf8');
      return;
    }
  } catch {}

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EPERM' && code !== 'EBUSY') {
          throw err;
        }
      }
    }
    if (!renamed) {
      throw new Error('rename failed');
    }
  } catch {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {}
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeTextSafe(filePath, JSON.stringify(data, null, 2));
}

export function deriveUserSettingsPath(storageDir: string): string {
  return path.resolve(storageDir, '..', '..', 'settings.json');
}

export function registerActiveHost(
  storageDir: string,
  pid: number = process.pid,
  workspaceSettingsPath?: string
): void {
  const hostsPath = path.join(storageDir, HOSTS_FILENAME);
  const existing = readHostRecords(hostsPath).filter((r) => r.pid !== pid);
  existing.push({
    pid,
    workspaceKey: workspaceSettingsPath ? normalizePathKey(workspaceSettingsPath) : undefined,
    startedAt: Date.now(),
  });
  try {
    writeJsonAtomic(hostsPath, existing);
  } catch {}
}

export function hasAnyLiveHost(storageDir: string): boolean {
  const hostsPath = path.join(storageDir, HOSTS_FILENAME);
  return readHostRecords(hostsPath).length > 0;
}

export function unregisterActiveHost(
  storageDir: string,
  pid: number = process.pid,
  workspaceSettingsPath?: string
): { otherHostsAlive: boolean; otherHostsInSameWorkspace: boolean } {
  const hostsPath = path.join(storageDir, HOSTS_FILENAME);
  const remaining = readHostRecords(hostsPath).filter((r) => r.pid !== pid);
  try {
    if (remaining.length > 0) {
      writeJsonAtomic(hostsPath, remaining);
    } else if (fs.existsSync(hostsPath)) {
      fs.unlinkSync(hostsPath);
    }
  } catch {}

  const wsKey = workspaceSettingsPath ? normalizePathKey(workspaceSettingsPath) : undefined;
  const otherHostsInSameWorkspace = Boolean(
    wsKey && remaining.some((r) => r.workspaceKey === wsKey)
  );
  return {
    otherHostsAlive: remaining.length > 0,
    otherHostsInSameWorkspace,
  };
}

export function saveManagedManifest(
  storageDir: string,
  update: {
    globalFiles?: string[];
    globalSearch?: string[];
    workspaceSettingsPath?: string;
    workspaceNestedInSettings?: boolean;
    workspaceFiles?: string[];
    workspaceSearch?: string[];
  }
): void {
  const manifestPath = path.join(storageDir, MANIFEST_FILENAME);
  const manifest = readManifest(manifestPath);

  if (update.globalFiles !== undefined || update.globalSearch !== undefined) {
    const files = update.globalFiles ?? manifest.global?.files ?? [];
    const search = update.globalSearch ?? manifest.global?.search ?? [];
    if (files.length === 0 && search.length === 0) {
      delete manifest.global;
    } else {
      manifest.global = {
        settingsPath: deriveUserSettingsPath(storageDir),
        files: [...files],
        search: [...search],
      };
    }
  }

  if (update.workspaceSettingsPath) {
    const key = normalizePathKey(update.workspaceSettingsPath);
    const files = update.workspaceFiles ?? manifest.workspaces[key]?.files ?? [];
    const search = update.workspaceSearch ?? manifest.workspaces[key]?.search ?? [];
    if (files.length === 0 && search.length === 0) {
      delete manifest.workspaces[key];
    } else {
      manifest.workspaces[key] = {
        settingsPath: update.workspaceSettingsPath,
        nestedInSettings: update.workspaceNestedInSettings || undefined,
        files: [...files],
        search: [...search],
      };
    }
  }

  try {
    if (!manifest.global && Object.keys(manifest.workspaces).length === 0) {
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
      }
    } else {
      writeJsonAtomic(manifestPath, manifest);
    }
  } catch {}
}

export function cleanupSettingsFile(target: PersistedManagedTarget): boolean {
  if (!fs.existsSync(target.settingsPath)) {
    return false;
  }
  const original = fs.readFileSync(target.settingsPath, 'utf8');
  const { content, changed } = stripManagedExcludesFromJsonc(
    original,
    {
      'files.exclude': target.files,
      'search.exclude': target.search,
    },
    { nestedInSettings: target.nestedInSettings }
  );
  if (!changed) {
    return false;
  }
  writeTextSafe(target.settingsPath, content);
  return true;
}

export function cleanupManifestScopes(
  storageDir: string,
  options: { includeGlobal: boolean; workspaceSettingsPath?: string }
): number {
  const manifestPath = path.join(storageDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return 0;
  }

  const manifest = readManifest(manifestPath);
  let cleanedCount = 0;

  if (options.includeGlobal && manifest.global) {
    try {
      if (cleanupSettingsFile(manifest.global)) {
        cleanedCount++;
      }
      delete manifest.global;
    } catch {}
  }

  if (options.workspaceSettingsPath) {
    const wsKey = normalizePathKey(options.workspaceSettingsPath);
    if (manifest.workspaces[wsKey]) {
      try {
        if (cleanupSettingsFile(manifest.workspaces[wsKey])) {
          cleanedCount++;
        }
        delete manifest.workspaces[wsKey];
      } catch {}
    }
  }

  try {
    if (!manifest.global && Object.keys(manifest.workspaces).length === 0) {
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
      }
    } else {
      writeJsonAtomic(manifestPath, manifest);
    }
  } catch {}

  return cleanedCount;
}

export function cleanupAllFromManifest(storageDir: string): number {
  const manifestPath = path.join(storageDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return 0;
  }

  const manifest = readManifest(manifestPath);
  let cleanedCount = 0;
  let allSucceeded = true;

  if (manifest.global) {
    try {
      if (cleanupSettingsFile(manifest.global)) {
        cleanedCount++;
      }
      delete manifest.global;
    } catch {
      allSucceeded = false;
    }
  }

  for (const [key, target] of Object.entries(manifest.workspaces)) {
    try {
      if (cleanupSettingsFile(target)) {
        cleanedCount++;
      }
      delete manifest.workspaces[key];
    } catch {
      allSucceeded = false;
    }
  }

  try {
    if (allSucceeded) {
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
      }
      const hostsPath = path.join(storageDir, HOSTS_FILENAME);
      if (fs.existsSync(hostsPath) && !hasAnyLiveHost(storageDir)) {
        fs.unlinkSync(hostsPath);
      }
    } else {
      writeJsonAtomic(manifestPath, manifest);
    }
  } catch {}

  return cleanedCount;
}
