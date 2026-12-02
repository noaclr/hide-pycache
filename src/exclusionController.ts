import {
  DEFAULT_ENABLED_PRESETS,
  ExcludeMap,
  HidePycacheConfig,
  PRESET_DEFINITIONS,
  PresetKey,
  TargetScopeSetting,
  isPresetEnabled,
  normalizePattern,
  reconcileExcludes,
  resolveDesiredPatterns,
  resolveDesiredPatternsForInputs,
  toGlobalResourceExcludePattern,
  toResourceExcludePattern,
} from './core/patterns';

const STATE_KEY_GLOBAL_FILES = 'hidePycache.managedGlobalFiles.v2';
const STATE_KEY_GLOBAL_SEARCH = 'hidePycache.managedGlobalSearch.v2';
const STATE_KEY_WS_FILES = 'hidePycache.managedWorkspaceFiles.v2';
const STATE_KEY_WS_SEARCH = 'hidePycache.managedWorkspaceSearch.v2';
const LEGACY_KEY_FILES = 'hidePycache.managedFilesPatterns.v1';
const LEGACY_KEY_SEARCH = 'hidePycache.managedSearchPatterns.v1';
const LEGACY_KEY_SCOPE = 'hidePycache.lastScope.v1';

export type ResolvedScope = 'workspace' | 'global';

export interface DisposableLike {
  dispose(): void;
}

export interface ScopedExcludes {
  globalValue?: ExcludeMap;
  workspaceValue?: ExcludeMap;
}

export interface ScopedStringArray {
  globalValue?: string[];
  workspaceValue?: string[];
}

export interface HostMemento {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

export interface ExclusionHost {
  hasWorkspace(): boolean;
  onManagedStateChanged?(state: {
    globalFiles: string[];
    globalSearch: string[];
    workspaceFiles: string[];
    workspaceSearch: string[];
  }): void;
  getExtensionConfig(): HidePycacheConfig;
  getGlobalExtensionConfig(): HidePycacheConfig;
  inspectExtensionArray(key: 'additionalPatterns' | 'disabledPatterns'): ScopedStringArray;
  updateExtensionConfig(
    key: keyof HidePycacheConfig,
    value: unknown,
    scope: ResolvedScope
  ): PromiseLike<void>;
  inspectExcludes(section: 'files' | 'search'): ScopedExcludes;
  updateExcludes(
    section: 'files' | 'search',
    value: ExcludeMap | undefined,
    scope: ResolvedScope
  ): PromiseLike<void>;
  getGlobalState(): HostMemento;
  getWorkspaceState(): HostMemento;
}

export class ExclusionController {
  private readonly host: ExclusionHost;
  private readonly onDidChangeListeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(host: ExclusionHost) {
    this.host = host;
  }

  public onDidChange(listener: () => void): DisposableLike {
    this.onDidChangeListeners.add(listener);
    return {
      dispose: () => {
        this.onDidChangeListeners.delete(listener);
      },
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  public resolveScope(setting?: TargetScopeSetting): ResolvedScope {
    const scopeSetting = setting ?? this.host.getExtensionConfig().targetScope;
    if (scopeSetting === 'workspace' && this.host.hasWorkspace()) {
      return 'workspace';
    }
    return 'global';
  }

  public getStateSnapshot(): {
    config: HidePycacheConfig;
    activePatterns: string[];
    scope: ResolvedScope;
  } {
    const config = this.host.getExtensionConfig();
    const activePatterns = resolveDesiredPatterns(config);
    const scope = this.resolveScope(config.targetScope);
    return { config, activePatterns, scope };
  }

  public sync(): Promise<void> {
    return this.enqueue(() => this.performSync()).catch((err) => {
      console.error('[hide-pycache] sync failed:', err);
    });
  }

  private async performSync(): Promise<void> {
    const config = this.host.getExtensionConfig();
    const globalConfig = this.host.getGlobalExtensionConfig();
    const primaryScope = this.resolveScope(config.targetScope);
    const hasWorkspace = this.host.hasWorkspace();

    const inspectedAdd = this.host.inspectExtensionArray('additionalPatterns');
    const inspectedDis = this.host.inspectExtensionArray('disabledPatterns');
    const globalAdditional = inspectedAdd.globalValue ?? [];
    const wsAdditional = inspectedAdd.workspaceValue ?? [];
    const globalDisabled = inspectedDis.globalValue ?? [];

    let desiredGlobalFiles: string[];
    let desiredGlobalSearch: string[];
    let desiredWsFiles: string[];
    let desiredWsSearch: string[];

    if (globalConfig.targetScope === 'global') {
      desiredGlobalFiles = resolveDesiredPatternsForInputs(
        globalConfig.enabled,
        globalConfig.presets,
        globalAdditional,
        globalDisabled
      );
      desiredGlobalSearch = globalConfig.syncSearchExclude ? desiredGlobalFiles : [];
    } else {
      desiredGlobalFiles = [];
      desiredGlobalSearch = [];
    }

    if (hasWorkspace) {
      if (primaryScope === 'workspace') {
        desiredWsFiles = resolveDesiredPatterns(config);
      } else {
        desiredWsFiles = resolveDesiredPatternsForInputs(
          config.enabled,
          [],
          wsAdditional,
          config.disabledPatterns
        );
      }
      desiredWsSearch = config.syncSearchExclude ? desiredWsFiles : [];
    } else {
      desiredWsFiles = [];
      desiredWsSearch = [];
    }

    const globalState = this.host.getGlobalState();
    const wsState = this.host.getWorkspaceState();

    let prevGlobalFiles = globalState.get<string[]>(STATE_KEY_GLOBAL_FILES, []);
    let prevGlobalSearch = globalState.get<string[]>(STATE_KEY_GLOBAL_SEARCH, []);
    let prevWsFiles = wsState.get<string[]>(STATE_KEY_WS_FILES, []);
    let prevWsSearch = wsState.get<string[]>(STATE_KEY_WS_SEARCH, []);

    const wsLegacyGlobalFiles = wsState.get<string[]>(STATE_KEY_GLOBAL_FILES, []);
    const wsLegacyGlobalSearch = wsState.get<string[]>(STATE_KEY_GLOBAL_SEARCH, []);
    if (wsLegacyGlobalFiles.length > 0 || wsLegacyGlobalSearch.length > 0) {
      prevGlobalFiles = Array.from(new Set([...prevGlobalFiles, ...wsLegacyGlobalFiles]));
      prevGlobalSearch = Array.from(new Set([...prevGlobalSearch, ...wsLegacyGlobalSearch]));
    }

    const legacyFiles = wsState.get<string[]>(LEGACY_KEY_FILES, []);
    const legacySearch = wsState.get<string[]>(LEGACY_KEY_SEARCH, []);
    if (legacyFiles.length > 0 || legacySearch.length > 0) {
      const legacyScope = wsState.get<ResolvedScope>(LEGACY_KEY_SCOPE, 'workspace');
      if (legacyScope === 'workspace') {
        prevWsFiles = Array.from(new Set([...prevWsFiles, ...legacyFiles]));
        prevWsSearch = Array.from(new Set([...prevWsSearch, ...legacySearch]));
      } else {
        prevGlobalFiles = Array.from(new Set([...prevGlobalFiles, ...legacyFiles]));
        prevGlobalSearch = Array.from(new Set([...prevGlobalSearch, ...legacySearch]));
      }
    }

    let nextGlobalFiles = prevGlobalFiles;
    let nextGlobalSearch = prevGlobalSearch;
    let globalOk = false;
    try {
      nextGlobalFiles = await this.applySectionPatch(
        'files',
        'global',
        prevGlobalFiles,
        desiredGlobalFiles
      );
      nextGlobalSearch = await this.applySectionPatch(
        'search',
        'global',
        prevGlobalSearch,
        desiredGlobalSearch
      );
      await globalState.update(STATE_KEY_GLOBAL_FILES, nextGlobalFiles);
      await globalState.update(STATE_KEY_GLOBAL_SEARCH, nextGlobalSearch);
      if (wsLegacyGlobalFiles.length > 0) {
        await wsState.update(STATE_KEY_GLOBAL_FILES, []);
      }
      if (wsLegacyGlobalSearch.length > 0) {
        await wsState.update(STATE_KEY_GLOBAL_SEARCH, []);
      }
      globalOk = true;
    } catch (err) {
      console.error('[hide-pycache] global exclude sync failed:', err);
    }

    let nextWsFiles = prevWsFiles;
    let nextWsSearch = prevWsSearch;
    let wsOk = !hasWorkspace;
    if (hasWorkspace) {
      try {
        nextWsFiles = await this.applySectionPatch(
          'files',
          'workspace',
          prevWsFiles,
          desiredWsFiles
        );
        nextWsSearch = await this.applySectionPatch(
          'search',
          'workspace',
          prevWsSearch,
          desiredWsSearch
        );
        await wsState.update(STATE_KEY_WS_FILES, nextWsFiles);
        await wsState.update(STATE_KEY_WS_SEARCH, nextWsSearch);
        wsOk = true;
      } catch (err) {
        console.error('[hide-pycache] workspace exclude sync failed:', err);
      }
    }

    if (globalOk && wsOk && (legacyFiles.length > 0 || legacySearch.length > 0)) {
      await wsState.update(LEGACY_KEY_FILES, []);
      await wsState.update(LEGACY_KEY_SEARCH, []);
    }

    this.host.onManagedStateChanged?.({
      globalFiles: nextGlobalFiles,
      globalSearch: nextGlobalSearch,
      workspaceFiles: hasWorkspace ? nextWsFiles : [],
      workspaceSearch: hasWorkspace ? nextWsSearch : [],
    });

    for (const listener of this.onDidChangeListeners) {
      listener();
    }
  }

  private async applySectionPatch(
    section: 'files' | 'search',
    scope: ResolvedScope,
    previouslyManaged: readonly string[],
    desiredPatterns: readonly string[]
  ): Promise<string[]> {
    const inspected = this.host.inspectExcludes(section);
    const currentMap = scope === 'workspace' ? inspected.workspaceValue : inspected.globalValue;

    const result = reconcileExcludes(currentMap, previouslyManaged, desiredPatterns);
    if (result.changed) {
      const nextValue =
        Object.keys(result.nextExcludes).length > 0 ? result.nextExcludes : undefined;
      await this.host.updateExcludes(section, nextValue, scope);
    }
    return result.nextManaged;
  }

  public toggleEnabled(): Promise<boolean> {
    return this.enqueue(async () => {
      const config = this.host.getExtensionConfig();
      const next = !config.enabled;
      const scope = this.resolveScope(config.targetScope);
      const valueToWrite = scope === 'global' && next === true ? undefined : next;
      await this.host.updateExtensionConfig('enabled', valueToWrite, scope);
      if (scope === 'global' && this.host.hasWorkspace()) {
        await this.host.updateExtensionConfig('enabled', undefined, 'workspace');
      }
      await this.performSync();
      return next;
    });
  }

  public togglePreset(key: PresetKey): Promise<boolean> {
    return this.enqueue(async () => {
      const config = this.host.getExtensionConfig();
      const nextValue = !isPresetEnabled(config.presets, key);
      await this.applySetPreset(key, nextValue);
      return nextValue;
    });
  }

  public setPreset(key: PresetKey, value: boolean): Promise<void> {
    return this.enqueue(() => this.applySetPreset(key, value));
  }

  private async applySetPreset(key: PresetKey, value: boolean): Promise<void> {
    const def = PRESET_DEFINITIONS.find((p) => p.key === key);
    if (!def) {
      throw new Error(`Unknown preset key: ${key}`);
    }
    const config = this.host.getExtensionConfig();
    const nextSet = new Set(config.presets);
    if (value) {
      nextSet.add(key);
    } else {
      nextSet.delete(key);
    }
    const ordered = PRESET_DEFINITIONS.map((p) => p.key).filter((k) => nextSet.has(k));
    const scope = this.resolveScope(config.targetScope);
    const isDefault =
      scope === 'global' &&
      ordered.length === DEFAULT_ENABLED_PRESETS.length &&
      ordered.every((k, i) => k === DEFAULT_ENABLED_PRESETS[i]);
    await this.host.updateExtensionConfig('presets', isDefault ? undefined : ordered, scope);
    if (scope === 'global' && this.host.hasWorkspace()) {
      await this.host.updateExtensionConfig('presets', undefined, 'workspace');
    }
    await this.performSync();
  }

  public setAllPresets(value: boolean): Promise<void> {
    return this.enqueue(async () => {
      const config = this.host.getExtensionConfig();
      const scope = this.resolveScope(config.targetScope);
      const next: PresetKey[] = value ? PRESET_DEFINITIONS.map((p) => p.key) : [];
      await this.host.updateExtensionConfig('presets', next, scope);
      if (scope === 'global' && this.host.hasWorkspace()) {
        await this.host.updateExtensionConfig('presets', undefined, 'workspace');
      }
      await this.performSync();
    });
  }

  public resetPresetsToDefaults(): Promise<void> {
    return this.enqueue(async () => {
      const config = this.host.getExtensionConfig();
      const scope = this.resolveScope(config.targetScope);
      await this.host.updateExtensionConfig('presets', undefined, scope);
      if (scope === 'global' && this.host.hasWorkspace()) {
        await this.host.updateExtensionConfig('presets', undefined, 'workspace');
      }
      await this.performSync();
    });
  }

  public getCustomPatternScope(raw: string): 'global' | 'workspace' | 'both' | null {
    const norm = normalizePattern(raw);
    if (!norm) {
      return null;
    }
    const inspected = this.host.inspectExtensionArray('additionalPatterns');
    const inGlobal = (inspected.globalValue ?? []).some((p) => normalizePattern(p) === norm);
    const inWorkspace = (inspected.workspaceValue ?? []).some(
      (p) => normalizePattern(p) === norm
    );
    if (inGlobal && inWorkspace) {
      return 'both';
    }
    if (inWorkspace) {
      return 'workspace';
    }
    if (inGlobal) {
      return 'global';
    }
    return null;
  }

  public hideWorkspaceResource(
    relativePath: string,
    scope: ResolvedScope = 'workspace'
  ): Promise<{ added: boolean; normalized: string | null; scope: ResolvedScope }> {
    return this.enqueue(async () => {
      const effectiveScope: ResolvedScope =
        scope === 'workspace' && !this.host.hasWorkspace() ? 'global' : scope;
      const storedRaw =
        effectiveScope === 'global'
          ? toGlobalResourceExcludePattern(relativePath)
          : toResourceExcludePattern(relativePath);
      if (!storedRaw) {
        return { added: false, normalized: null, scope: effectiveScope };
      }
      const res = await this.applyAddPattern(storedRaw, effectiveScope);
      return { ...res, scope: effectiveScope };
    });
  }

  public addAdditionalPattern(
    raw: string,
    scopeOverride?: ResolvedScope
  ): Promise<{ added: boolean; normalized: string | null }> {
    return this.enqueue(() => this.applyAddPattern(raw, scopeOverride));
  }

  private formatStoredPattern(raw: string): { stored: string; normalized: string } | null {
    const normalized = normalizePattern(raw);
    if (!normalized) {
      return null;
    }
    const trimmed = raw.trim().replace(/\\/g, '/');
    const stored =
      trimmed.startsWith('./') || trimmed.startsWith('/') ? `./${normalized}` : normalized;
    return { stored, normalized };
  }

  private async applyAddPattern(
    raw: string,
    scopeOverride?: ResolvedScope
  ): Promise<{ added: boolean; normalized: string | null }> {
    const formatted = this.formatStoredPattern(raw);
    if (!formatted) {
      return { added: false, normalized: null };
    }
    const { stored: storedValue, normalized } = formatted;

    const config = this.host.getExtensionConfig();
    const targetScope: ResolvedScope = scopeOverride
      ? scopeOverride === 'workspace' && !this.host.hasWorkspace()
        ? 'global'
        : scopeOverride
      : this.resolveScope(config.targetScope);

    const inspectedAdd = this.host.inspectExtensionArray('additionalPatterns');
    const scopedList =
      (targetScope === 'workspace' ? inspectedAdd.workspaceValue : inspectedAdd.globalValue) ?? [];
    const existingNormalized = new Set(
      scopedList.map((p) => normalizePattern(p)).filter(Boolean)
    );

    let changed = false;
    if (!existingNormalized.has(normalized)) {
      const nextScoped = [...scopedList, storedValue];
      await this.host.updateExtensionConfig('additionalPatterns', nextScoped, targetScope);
      changed = true;
    }

    const removedDisabled = await this.removeFromScopedArrays('disabledPatterns', normalized);
    if (removedDisabled) {
      changed = true;
    }

    if (changed) {
      await this.performSync();
    }
    return { added: changed, normalized };
  }

  public removeAdditionalPattern(raw: string): Promise<boolean> {
    return this.enqueue(async () => {
      const targetNorm = normalizePattern(raw);
      if (!targetNorm) {
        return false;
      }

      const removedAdd = await this.removeFromScopedArrays('additionalPatterns', targetNorm);
      const removedDisabled = await this.removeFromScopedArrays('disabledPatterns', targetNorm);

      if (!removedAdd && !removedDisabled) {
        return false;
      }

      await this.performSync();
      return true;
    });
  }

  public toggleAdditionalPattern(raw: string): Promise<boolean> {
    return this.enqueue(async () => {
      const targetNorm = normalizePattern(raw);
      if (!targetNorm) {
        return false;
      }
      const config = this.host.getExtensionConfig();
      const disabledSet = new Set(
        config.disabledPatterns
          .map((p) => normalizePattern(p))
          .filter((p): p is string => Boolean(p))
      );
      const nextEnabled = disabledSet.has(targetNorm);
      await this.applySetAdditionalPatternEnabled(raw, nextEnabled);
      return nextEnabled;
    });
  }

  public setAdditionalPatternEnabled(raw: string, enabled: boolean): Promise<void> {
    return this.enqueue(() => this.applySetAdditionalPatternEnabled(raw, enabled));
  }

  private async applySetAdditionalPatternEnabled(raw: string, enabled: boolean): Promise<void> {
    const formatted = this.formatStoredPattern(raw);
    if (!formatted) {
      return;
    }
    const { stored, normalized: targetNorm } = formatted;

    if (enabled) {
      const removed = await this.removeFromScopedArrays('disabledPatterns', targetNorm);
      if (removed) {
        await this.performSync();
      }
      return;
    }

    const ownerScope = this.getCustomPatternScope(raw);
    const targetScope: ResolvedScope =
      ownerScope === 'workspace' && this.host.hasWorkspace()
        ? 'workspace'
        : ownerScope === 'global'
          ? 'global'
          : this.resolveScope();

    const inspected = this.host.inspectExtensionArray('disabledPatterns');
    const scopedList =
      (targetScope === 'workspace' ? inspected.workspaceValue : inspected.globalValue) ?? [];
    const alreadyDisabled = scopedList.some((p) => normalizePattern(p) === targetNorm);
    if (!alreadyDisabled) {
      await this.host.updateExtensionConfig(
        'disabledPatterns',
        [...scopedList, stored],
        targetScope
      );
      await this.performSync();
    }
  }

  private async removeFromScopedArrays(
    key: 'additionalPatterns' | 'disabledPatterns',
    targetNorm: string
  ): Promise<boolean> {
    const inspected = this.host.inspectExtensionArray(key);
    let removed = false;

    const scopes: readonly ResolvedScope[] = this.host.hasWorkspace()
      ? ['workspace', 'global']
      : ['global'];

    for (const scope of scopes) {
      const current = scope === 'workspace' ? inspected.workspaceValue : inspected.globalValue;
      if (!current) {
        continue;
      }
      const next = current.filter((p) => normalizePattern(p) !== targetNorm);
      if (next.length !== current.length) {
        await this.host.updateExtensionConfig(key, next.length > 0 ? next : undefined, scope);
        removed = true;
      }
    }

    return removed;
  }
}
