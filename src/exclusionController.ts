import {
  DEFAULT_ENABLED_PRESETS,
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
  globalValue?: Record<string, boolean>;
  workspaceValue?: Record<string, boolean>;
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
  getExtensionConfig(): HidePycacheConfig;
  inspectExtensionArray(key: 'additionalPatterns' | 'disabledPatterns'): ScopedStringArray;
  updateExtensionConfig(
    key: keyof HidePycacheConfig,
    value: unknown,
    scope: ResolvedScope
  ): PromiseLike<void>;
  inspectExcludes(section: 'files' | 'search'): ScopedExcludes;
  updateExcludes(
    section: 'files' | 'search',
    value: Record<string, boolean> | undefined,
    scope: ResolvedScope
  ): PromiseLike<void>;
  getState(): HostMemento;
}

export class ExclusionController {
  private readonly host: ExclusionHost;
  private readonly onDidChangeListeners = new Set<() => void>();
  private syncQueue: Promise<void> = Promise.resolve();
  private isWritingExcludes = false;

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

  public get isInternalWrite(): boolean {
    return this.isWritingExcludes;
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
    this.syncQueue = this.syncQueue
      .then(() => this.performSync())
      .catch((err) => {
        console.error('[hide-pycache] sync failed:', err);
      });
    return this.syncQueue;
  }

  private async performSync(): Promise<void> {
    const config = this.host.getExtensionConfig();
    const primaryScope = this.resolveScope(config.targetScope);
    const hasWorkspace = this.host.hasWorkspace();

    const inspectedAdd = this.host.inspectExtensionArray('additionalPatterns');
    const globalAdditional = inspectedAdd.globalValue ?? [];
    const wsAdditional = inspectedAdd.workspaceValue ?? [];

    let desiredGlobalFiles: string[];
    let desiredWsFiles: string[];

    if (primaryScope === 'global') {
      desiredGlobalFiles = resolveDesiredPatternsForInputs(
        config.enabled,
        config.presets,
        globalAdditional,
        config.disabledPatterns
      );
      desiredWsFiles = hasWorkspace
        ? resolveDesiredPatternsForInputs(
            config.enabled,
            [],
            wsAdditional,
            config.disabledPatterns
          )
        : [];
    } else {
      desiredGlobalFiles = [];
      desiredWsFiles = resolveDesiredPatterns(config);
    }

    const desiredGlobalSearch = config.syncSearchExclude ? desiredGlobalFiles : [];
    const desiredWsSearch = config.syncSearchExclude ? desiredWsFiles : [];

    const state = this.host.getState();
    let prevGlobalFiles = state.get<string[]>(STATE_KEY_GLOBAL_FILES, []);
    let prevGlobalSearch = state.get<string[]>(STATE_KEY_GLOBAL_SEARCH, []);
    let prevWsFiles = state.get<string[]>(STATE_KEY_WS_FILES, []);
    let prevWsSearch = state.get<string[]>(STATE_KEY_WS_SEARCH, []);

    const legacyFiles = state.get<string[]>(LEGACY_KEY_FILES, []);
    const legacySearch = state.get<string[]>(LEGACY_KEY_SEARCH, []);
    if (legacyFiles.length > 0 || legacySearch.length > 0) {
      const legacyScope = state.get<ResolvedScope>(LEGACY_KEY_SCOPE, 'workspace');
      if (legacyScope === 'workspace') {
        prevWsFiles = Array.from(new Set([...prevWsFiles, ...legacyFiles]));
        prevWsSearch = Array.from(new Set([...prevWsSearch, ...legacySearch]));
      } else {
        prevGlobalFiles = Array.from(new Set([...prevGlobalFiles, ...legacyFiles]));
        prevGlobalSearch = Array.from(new Set([...prevGlobalSearch, ...legacySearch]));
      }
      await state.update(LEGACY_KEY_FILES, []);
      await state.update(LEGACY_KEY_SEARCH, []);
    }

    this.isWritingExcludes = true;
    try {
      const nextGlobalFiles = await this.applySectionPatch(
        'files',
        'global',
        prevGlobalFiles,
        desiredGlobalFiles
      );
      const nextGlobalSearch = await this.applySectionPatch(
        'search',
        'global',
        prevGlobalSearch,
        desiredGlobalSearch
      );

      let nextWsFiles = prevWsFiles;
      let nextWsSearch = prevWsSearch;
      if (hasWorkspace) {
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
      }

      await state.update(STATE_KEY_GLOBAL_FILES, nextGlobalFiles);
      await state.update(STATE_KEY_GLOBAL_SEARCH, nextGlobalSearch);
      await state.update(STATE_KEY_WS_FILES, nextWsFiles);
      await state.update(STATE_KEY_WS_SEARCH, nextWsSearch);
    } finally {
      this.isWritingExcludes = false;
    }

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

  public async toggleEnabled(): Promise<boolean> {
    const config = this.host.getExtensionConfig();
    const next = !config.enabled;
    const scope = this.resolveScope(config.targetScope);
    await this.host.updateExtensionConfig('enabled', next, scope);
    if (scope === 'global' && this.host.hasWorkspace()) {
      await this.host.updateExtensionConfig('enabled', undefined, 'workspace');
    }
    await this.sync();
    return next;
  }

  public async togglePreset(key: PresetKey): Promise<boolean> {
    const config = this.host.getExtensionConfig();
    const nextValue = !isPresetEnabled(config.presets, key);
    await this.setPreset(key, nextValue);
    return nextValue;
  }

  public async setPreset(key: PresetKey, value: boolean): Promise<void> {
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
    await this.host.updateExtensionConfig('presets', ordered, scope);
    await this.sync();
  }

  public async setAllPresets(value: boolean): Promise<void> {
    const config = this.host.getExtensionConfig();
    const scope = this.resolveScope(config.targetScope);
    const next: PresetKey[] = value ? PRESET_DEFINITIONS.map((p) => p.key) : [];
    await this.host.updateExtensionConfig('presets', next, scope);
    await this.sync();
  }

  public async resetPresetsToDefaults(): Promise<void> {
    const config = this.host.getExtensionConfig();
    const scope = this.resolveScope(config.targetScope);
    await this.host.updateExtensionConfig('presets', [...DEFAULT_ENABLED_PRESETS], scope);
    await this.sync();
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

  public async hideWorkspaceResource(
    relativePath: string,
    scope: ResolvedScope = 'workspace'
  ): Promise<{ added: boolean; normalized: string | null; scope: ResolvedScope }> {
    const effectiveScope: ResolvedScope =
      scope === 'workspace' && !this.host.hasWorkspace() ? 'global' : scope;
    const pattern =
      effectiveScope === 'global'
        ? toGlobalResourceExcludePattern(relativePath)
        : toResourceExcludePattern(relativePath);
    if (!pattern) {
      return { added: false, normalized: null, scope: effectiveScope };
    }
    const res = await this.addAdditionalPattern(pattern, effectiveScope);
    return { ...res, scope: effectiveScope };
  }

  public async addAdditionalPattern(
    raw: string,
    scopeOverride?: ResolvedScope
  ): Promise<{ added: boolean; normalized: string | null }> {
    const normalized = normalizePattern(raw);
    if (!normalized) {
      return { added: false, normalized: null };
    }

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
      const nextScoped = [...scopedList, normalized];
      await this.host.updateExtensionConfig('additionalPatterns', nextScoped, targetScope);
      changed = true;
    }

    const removedDisabled = await this.removeFromScopedArrays('disabledPatterns', normalized);
    if (removedDisabled) {
      changed = true;
    }

    if (changed) {
      await this.sync();
    }
    return { added: changed, normalized };
  }

  public async removeAdditionalPattern(raw: string): Promise<boolean> {
    const targetNorm = normalizePattern(raw);
    if (!targetNorm) {
      return false;
    }

    const removedAdd = await this.removeFromScopedArrays('additionalPatterns', targetNorm);
    const removedDisabled = await this.removeFromScopedArrays('disabledPatterns', targetNorm);

    if (!removedAdd && !removedDisabled) {
      return false;
    }

    await this.sync();
    return true;
  }

  public async toggleAdditionalPattern(raw: string): Promise<boolean> {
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

    let nowEnabled: boolean;
    if (disabledSet.has(targetNorm)) {
      await this.removeFromScopedArrays('disabledPatterns', targetNorm);
      nowEnabled = true;
    } else {
      const scope = this.resolveScope(config.targetScope);
      const inspected = this.host.inspectExtensionArray('disabledPatterns');
      const scopedList =
        (scope === 'workspace' ? inspected.workspaceValue : inspected.globalValue) ?? [];
      await this.host.updateExtensionConfig(
        'disabledPatterns',
        [...scopedList, targetNorm],
        scope
      );
      nowEnabled = false;
    }

    await this.sync();
    return nowEnabled;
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
