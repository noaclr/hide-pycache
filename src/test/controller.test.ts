import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENABLED_PRESETS,
  ExcludeMap,
  HidePycacheConfig,
  mergeUniquePatterns,
} from '../core/patterns';
import {
  ExclusionController,
  ExclusionHost,
  HostMemento,
  ResolvedScope,
} from '../exclusionController';

interface MockHostState {
  hasWorkspace: boolean;
  globalConfig: HidePycacheConfig;
  workspaceOverrides: Partial<HidePycacheConfig>;
  scopedArrays: {
    additionalPatterns: Record<ResolvedScope, string[] | undefined>;
    disabledPatterns: Record<ResolvedScope, string[] | undefined>;
  };
  files: Record<ResolvedScope, ExcludeMap | undefined>;
  search: Record<ResolvedScope, ExcludeMap | undefined>;
  globalMemento: Map<string, unknown>;
  workspaceMemento: Map<string, unknown>;
}

function makeMemento(map: Map<string, unknown>): HostMemento {
  return {
    get<T>(key: string, defaultValue: T): T {
      return map.has(key) ? (map.get(key) as T) : defaultValue;
    },
    async update(key: string, value: unknown): Promise<void> {
      map.set(key, value);
    },
  };
}

function createMockHost(initial: Partial<MockHostState> = {}): {
  host: ExclusionHost;
  state: MockHostState;
} {
  const state: MockHostState = {
    hasWorkspace: initial.hasWorkspace ?? true,
    globalConfig: initial.globalConfig ?? {
      enabled: true,
      presets: ['pycache'],
      additionalPatterns: [],
      disabledPatterns: [],
      syncSearchExclude: false,
      uiLocation: 'statusBar',
      targetScope: 'global',
    },
    workspaceOverrides: initial.workspaceOverrides ?? {},
    scopedArrays: initial.scopedArrays ?? {
      additionalPatterns: { workspace: undefined, global: undefined },
      disabledPatterns: { workspace: undefined, global: undefined },
    },
    files: initial.files ?? { workspace: undefined, global: undefined },
    search: initial.search ?? { workspace: undefined, global: undefined },
    globalMemento: initial.globalMemento ?? new Map<string, unknown>(),
    workspaceMemento: initial.workspaceMemento ?? new Map<string, unknown>(),
  };

  const globalMementoAdapter = makeMemento(state.globalMemento);
  const wsMementoAdapter = makeMemento(state.workspaceMemento);

  const host: ExclusionHost = {
    hasWorkspace: () => state.hasWorkspace,
    getGlobalExtensionConfig: () => ({
      ...structuredClone(state.globalConfig),
      additionalPatterns: [...(state.scopedArrays.additionalPatterns.global ?? [])],
      disabledPatterns: [...(state.scopedArrays.disabledPatterns.global ?? [])],
    }),
    getExtensionConfig: () => ({
      ...structuredClone(state.globalConfig),
      ...(state.hasWorkspace ? structuredClone(state.workspaceOverrides) : {}),
      additionalPatterns: mergeUniquePatterns(
        state.scopedArrays.additionalPatterns.global,
        state.hasWorkspace ? state.scopedArrays.additionalPatterns.workspace : undefined
      ),
      disabledPatterns: mergeUniquePatterns(
        state.scopedArrays.disabledPatterns.global,
        state.hasWorkspace ? state.scopedArrays.disabledPatterns.workspace : undefined
      ),
    }),
    inspectExtensionArray: (key) => ({
      globalValue: state.scopedArrays[key].global
        ? [...state.scopedArrays[key].global]
        : undefined,
      workspaceValue:
        state.hasWorkspace && state.scopedArrays[key].workspace
          ? [...state.scopedArrays[key].workspace]
          : undefined,
    }),
    async updateExtensionConfig(key, value, scope) {
      if (key === 'additionalPatterns' || key === 'disabledPatterns') {
        state.scopedArrays[key][scope] = Array.isArray(value) ? [...value] : undefined;
        return;
      }
      if (scope === 'workspace') {
        if (value === undefined) {
          delete (state.workspaceOverrides as Record<string, unknown>)[key];
        } else {
          (state.workspaceOverrides as Record<string, unknown>)[key] = structuredClone(value);
        }
        return;
      }
      if (value === undefined && key === 'enabled') {
        state.globalConfig.enabled = true;
        return;
      }
      if (value === undefined && key === 'presets') {
        state.globalConfig.presets = [...DEFAULT_ENABLED_PRESETS];
        return;
      }
      (state.globalConfig as unknown as Record<string, unknown>)[key] = structuredClone(value);
    },
    inspectExcludes: (section) => ({
      globalValue: state[section].global ? { ...state[section].global } : undefined,
      workspaceValue: state[section].workspace ? { ...state[section].workspace } : undefined,
    }),
    async updateExcludes(section, value, scope) {
      state[section][scope] = value ? { ...value } : undefined;
    },
    getGlobalState: () => globalMementoAdapter,
    getWorkspaceState: () => wsMementoAdapter,
  };

  return { host, state };
}

describe('ExclusionController', () => {
  it('writes default presets to global scope without dirtying workspace files.exclude', async () => {
    const { host, state } = createMockHost({
      files: {
        workspace: undefined,
        global: { '**/user-global': true },
      },
    });
    const controller = new ExclusionController(host);

    await controller.sync();

    assert.deepEqual(state.files.global, {
      '**/user-global': true,
      '**/__pycache__': true,
    });
    assert.equal(state.files.workspace, undefined);
  });

  it('tracks global managed patterns in globalState across workspace switches', async () => {
    const sharedGlobalMemento = new Map<string, unknown>();
    const sharedGlobalFiles: ExcludeMap = {};

    const wsA = createMockHost({
      globalMemento: sharedGlobalMemento,
      workspaceMemento: new Map(),
      files: { global: sharedGlobalFiles, workspace: undefined },
    });
    const controllerA = new ExclusionController(wsA.host);
    await controllerA.sync();
    assert.equal(wsA.state.files.global?.['**/__pycache__'], true);

    const wsB = createMockHost({
      globalMemento: sharedGlobalMemento,
      workspaceMemento: new Map(),
      files: { global: { ...wsA.state.files.global }, workspace: undefined },
    });
    const controllerB = new ExclusionController(wsB.host);
    await controllerB.toggleEnabled();
    assert.equal(wsB.state.files.global, undefined);
  });

  it('does not let workspace overrides clobber global files.exclude for other windows', async () => {
    const { host, state } = createMockHost({
      workspaceOverrides: { targetScope: 'workspace', enabled: false },
    });
    const controller = new ExclusionController(host);

    await controller.sync();
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
    assert.equal(state.files.workspace, undefined);
  });

  it('toggles master enabled off and on cleanly across both global and workspace excludes', async () => {
    const { host, state } = createMockHost({
      files: {
        workspace: { '**/.git': true },
        global: { '**/keep-me': true },
      },
    });
    const controller = new ExclusionController(host);

    await controller.sync();
    await controller.hideWorkspaceResource('src/generated', 'workspace');

    assert.equal(state.files.global?.['**/__pycache__'], true);
    assert.equal(state.files.workspace?.['src/generated'], true);

    const afterDisable = await controller.toggleEnabled();
    assert.equal(afterDisable, false);
    assert.deepEqual(state.files.global, { '**/keep-me': true });
    assert.deepEqual(state.files.workspace, { '**/.git': true });

    const afterEnable = await controller.toggleEnabled();
    assert.equal(afterEnable, true);
    assert.deepEqual(state.files.global, {
      '**/keep-me': true,
      '**/__pycache__': true,
    });
    assert.deepEqual(state.files.workspace, {
      '**/.git': true,
      'src/generated': true,
    });
  });

  it('keeps root-level workspace right-click hides scoped to root and isolates workspace pauses', async () => {
    const { host, state } = createMockHost();
    const controller = new ExclusionController(host);
    await controller.sync();

    const rootRes = await controller.hideWorkspaceResource('README.md', 'workspace');
    assert.deepEqual(rootRes, { added: true, normalized: 'README.md', scope: 'workspace' });
    assert.deepEqual(state.scopedArrays.additionalPatterns.workspace, ['./README.md']);
    assert.deepEqual(state.files.workspace, { 'README.md': true });

    await controller.setAdditionalPatternEnabled('./README.md', false);
    assert.equal(state.files.workspace, undefined);
    assert.deepEqual(state.scopedArrays.disabledPatterns.workspace, ['./README.md']);
    assert.equal(state.scopedArrays.disabledPatterns.global, undefined);

    await controller.setAdditionalPatternEnabled('./README.md', true);
    assert.deepEqual(state.files.workspace, { 'README.md': true });
    assert.equal(state.scopedArrays.disabledPatterns.workspace, undefined);
  });

  it('clears stale workspace presets override when toggling presets in global mode', async () => {
    const { host, state } = createMockHost({
      workspaceOverrides: { presets: ['pycache'] },
    });
    const controller = new ExclusionController(host);

    await controller.setPreset('pytestCache', true);
    assert.equal(state.workspaceOverrides.presets, undefined);
    assert.equal(state.files.global?.['**/.pytest_cache'], true);
  });

  it('supports setPreset, setAllPresets, and resetPresetsToDefaults cleanly', async () => {
    const { host, state } = createMockHost();
    const controller = new ExclusionController(host);

    await controller.setAllPresets(true);
    assert.equal(state.files.global?.['**/node_modules'], true);
    assert.equal(state.files.global?.['**/.venv'], true);
    assert.equal(state.files.global?.['**/__pycache__'], true);

    await controller.setPreset('nodeModules', false);
    assert.equal(state.files.global?.['**/node_modules'], undefined);
    assert.equal(state.files.global?.['**/__pycache__'], true);

    await controller.setAllPresets(false);
    assert.equal(state.files.global, undefined);
    assert.deepEqual(state.globalConfig.presets, []);

    await controller.resetPresetsToDefaults();
    assert.deepEqual(state.globalConfig.presets, [...DEFAULT_ENABLED_PRESETS]);
    assert.equal(state.files.global?.['**/__pycache__'], true);
    assert.equal(state.files.global?.['**/node_modules'], undefined);
  });

  it('reports accurate custom pattern scopes across global, workspace, and both', async () => {
    const { host } = createMockHost();
    const controller = new ExclusionController(host);

    await controller.hideWorkspaceResource('src/generated', 'workspace');
    await controller.hideWorkspaceResource('dist', 'global');
    await controller.addAdditionalPattern('shared', 'workspace');
    await controller.addAdditionalPattern('shared', 'global');

    assert.equal(controller.getCustomPatternScope('src/generated'), 'workspace');
    assert.equal(controller.getCustomPatternScope('dist'), 'global');
    assert.equal(controller.getCustomPatternScope('shared'), 'both');
    assert.equal(controller.getCustomPatternScope('missing'), null);
  });

  it('migrates managed exclusions cleanly when switching global targetScope to workspace and back', async () => {
    const { host, state } = createMockHost({
      hasWorkspace: true,
    });
    const controller = new ExclusionController(host);

    await controller.sync();
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
    assert.equal(state.files.workspace, undefined);

    state.globalConfig.targetScope = 'workspace';
    await controller.sync();
    assert.equal(state.files.global, undefined);
    assert.deepEqual(state.files.workspace, { '**/__pycache__': true });

    state.globalConfig.targetScope = 'global';
    await controller.sync();
    assert.equal(state.files.workspace, undefined);
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
  });
});
