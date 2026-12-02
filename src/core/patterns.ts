export type PresetKey =
  | 'pycache'
  | 'pyc'
  | 'pytestCache'
  | 'mypyCache'
  | 'ruffCache'
  | 'eggInfo'
  | 'osJunk'
  | 'coverage'
  | 'venv'
  | 'nodeModules';

export type TargetScopeSetting = 'global' | 'workspace';

export type UiLocationSetting = 'statusBar' | 'sidebar' | 'both' | 'none';

export interface PresetDefinition {
  readonly key: PresetKey;
  readonly label: string;
  readonly description: string;
  readonly patterns: readonly string[];
  readonly defaultEnabled: boolean;
}

export const PRESET_DEFINITIONS: readonly PresetDefinition[] = [
  {
    key: 'pycache',
    label: '__pycache__',
    description: '**/__pycache__',
    patterns: ['**/__pycache__'],
    defaultEnabled: true,
  },
  {
    key: 'pyc',
    label: '*.pyc / *.pyo / *.pyd',
    description: '**/*.pyc, **/*.pyo, **/*.pyd',
    patterns: ['**/*.pyc', '**/*.pyo', '**/*.pyd'],
    defaultEnabled: true,
  },
  {
    key: 'pytestCache',
    label: '.pytest_cache',
    description: '**/.pytest_cache',
    patterns: ['**/.pytest_cache'],
    defaultEnabled: true,
  },
  {
    key: 'mypyCache',
    label: '.mypy_cache',
    description: '**/.mypy_cache',
    patterns: ['**/.mypy_cache'],
    defaultEnabled: true,
  },
  {
    key: 'ruffCache',
    label: '.ruff_cache',
    description: '**/.ruff_cache',
    patterns: ['**/.ruff_cache'],
    defaultEnabled: true,
  },
  {
    key: 'eggInfo',
    label: '*.egg-info / .eggs',
    description: '**/*.egg-info, **/.eggs',
    patterns: ['**/*.egg-info', '**/.eggs'],
    defaultEnabled: true,
  },
  {
    key: 'osJunk',
    label: '.DS_Store / Thumbs.db',
    description: '**/.DS_Store, **/Thumbs.db',
    patterns: ['**/.DS_Store', '**/Thumbs.db'],
    defaultEnabled: true,
  },
  {
    key: 'coverage',
    label: '.coverage / htmlcov',
    description: '**/.coverage, **/htmlcov',
    patterns: ['**/.coverage', '**/htmlcov'],
    defaultEnabled: false,
  },
  {
    key: 'venv',
    label: '.venv / venv',
    description: '**/.venv, **/venv',
    patterns: ['**/.venv', '**/venv'],
    defaultEnabled: false,
  },
  {
    key: 'nodeModules',
    label: 'node_modules',
    description: '**/node_modules',
    patterns: ['**/node_modules'],
    defaultEnabled: false,
  },
];

export const VALID_PRESET_KEYS: ReadonlySet<PresetKey> = new Set(
  PRESET_DEFINITIONS.map((d) => d.key)
);

export const DEFAULT_ENABLED_PRESETS: readonly PresetKey[] = PRESET_DEFINITIONS.filter(
  (d) => d.defaultEnabled
).map((d) => d.key);

export interface HidePycacheConfig {
  enabled: boolean;
  presets: PresetKey[];
  additionalPatterns: string[];
  disabledPatterns: string[];
  syncSearchExclude: boolean;
  uiLocation: UiLocationSetting;
  targetScope: TargetScopeSetting;
}

export interface ReconcileResult {
  nextExcludes: Record<string, boolean>;
  nextManaged: string[];
  changed: boolean;
}

export function normalizePresetList(raw: unknown): PresetKey[] {
  if (Array.isArray(raw)) {
    const out: PresetKey[] = [];
    const seen = new Set<PresetKey>();
    for (const item of raw) {
      if (typeof item === 'string' && VALID_PRESET_KEYS.has(item as PresetKey)) {
        const key = item as PresetKey;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(key);
        }
      }
    }
    return out;
  }

  if (raw && typeof raw === 'object') {
    const map = raw as Record<string, unknown>;
    const out: PresetKey[] = [];
    for (const def of PRESET_DEFINITIONS) {
      const legacyKey = def.key === 'osJunk' ? 'dsStore' : def.key;
      const val = map[def.key] ?? map[legacyKey];
      if (typeof val === 'boolean' ? val : def.defaultEnabled) {
        out.push(def.key);
      }
    }
    return out;
  }

  return [...DEFAULT_ENABLED_PRESETS];
}

export function normalizePattern(raw: string): string | null {
  let cleaned = raw.trim().replace(/\\/g, '/');
  cleaned = cleaned.replace(/\/+$/, '');
  if (!cleaned) {
    return null;
  }

  const hasGlobOrSlash =
    cleaned.includes('/') ||
    cleaned.includes('*') ||
    cleaned.includes('?') ||
    cleaned.includes('{') ||
    cleaned.includes('[');

  return hasGlobOrSlash ? cleaned : `**/${cleaned}`;
}

export function toResourceExcludePattern(relativePath: string): string | null {
  let cleaned = relativePath.trim().replace(/\\/g, '/');
  cleaned = cleaned.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned) {
    return null;
  }
  return cleaned;
}

export function toGlobalResourceExcludePattern(relativePath: string): string | null {
  const cleaned = toResourceExcludePattern(relativePath);
  if (!cleaned) {
    return null;
  }
  const parts = cleaned.split('/').filter(Boolean);
  const base = parts[parts.length - 1];
  return base ? normalizePattern(base) : null;
}

export function mergeUniquePatterns(
  ...lists: readonly (readonly string[] | undefined)[]
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) {
      continue;
    }
    for (const raw of list) {
      const norm = normalizePattern(raw);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        merged.push(raw);
      }
    }
  }
  return merged;
}

export function isPresetEnabled(presets: readonly PresetKey[], key: PresetKey): boolean {
  return presets.includes(key);
}

export function resolveDesiredPatternsForInputs(
  enabled: boolean,
  presets: readonly PresetKey[],
  additionalPatterns: readonly string[],
  disabledPatterns: readonly string[]
): string[] {
  if (!enabled) {
    return [];
  }

  const desired: string[] = [];
  const seen = new Set<string>();
  const activePresets = new Set(presets);

  const pushUnique = (pattern: string | null): void => {
    if (!pattern || seen.has(pattern)) {
      return;
    }
    seen.add(pattern);
    desired.push(pattern);
  };

  for (const def of PRESET_DEFINITIONS) {
    if (activePresets.has(def.key)) {
      for (const p of def.patterns) {
        pushUnique(p);
      }
    }
  }

  const disabledSet = new Set<string>();
  for (const raw of disabledPatterns) {
    const norm = normalizePattern(raw);
    if (norm) {
      disabledSet.add(norm);
    }
  }

  for (const raw of additionalPatterns) {
    const norm = normalizePattern(raw);
    if (norm && !disabledSet.has(norm)) {
      pushUnique(norm);
    }
  }

  return desired;
}

export function resolveDesiredPatterns(config: HidePycacheConfig): string[] {
  return resolveDesiredPatternsForInputs(
    config.enabled,
    config.presets,
    config.additionalPatterns,
    config.disabledPatterns
  );
}

export function reconcileExcludes(
  currentExcludes: Readonly<Record<string, boolean>> | undefined,
  previouslyManaged: readonly string[],
  desiredPatterns: readonly string[]
): ReconcileResult {
  const nextExcludes: Record<string, boolean> = currentExcludes ? { ...currentExcludes } : {};
  const desiredSet = new Set(desiredPatterns);
  let changed = false;

  for (const oldPattern of previouslyManaged) {
    if (!desiredSet.has(oldPattern) && nextExcludes[oldPattern] === true) {
      delete nextExcludes[oldPattern];
      changed = true;
    }
  }

  for (const pattern of desiredPatterns) {
    if (nextExcludes[pattern] !== true) {
      nextExcludes[pattern] = true;
      changed = true;
    }
  }

  return {
    nextExcludes,
    nextManaged: [...desiredPatterns],
    changed,
  };
}
