import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ENABLED_PRESETS, HidePycacheConfig, mergeUniquePatterns } from '../core/patterns';
import {
  ExclusionController,
  ExclusionHost,
  HostMemento,
  ResolvedScope,
} from '../exclusionController';

interface MockHostState {
  hasWorkspace: boolean;
  config: HidePycacheConfig;
  scopedArrays: {
    additionalPatterns: Record<ResolvedScope, string[] | undefined>;
    disabledPatterns: Record<ResolvedScope, string[] | undefined>;
  };
  files: Record<ResolvedScope, Record<string, boolean> | undefined>;
  search: Record<ResolvedScope, Record<string, boolean> | undefined>;
  memento: Map<string, unknown>;
}

function createMockHost(initial: Partial<MockHostState> = {}): {
  host: ExclusionHost;
  state: MockHostState;
} {
  const state: MockHostState = {
    hasWorkspace: initial.hasWorkspace ?? true,
    config: initial.config ?? {
      enabled: true,
      presets: ['pycache'],
      additionalPatterns: [],
      disabledPatterns: [],
      syncSearchExclude: false,
      uiLocation: 'statusBar',
      targetScope: 'global',
    },
    scopedArrays: initial.scopedArrays ?? {
      additionalPatterns: { workspace: undefined, global: undefined },
      disabledPatterns: { workspace: undefined, global: undefined },
    },
    files: initial.files ?? { workspace: undefined, global: undefined },
    search: initial.search ?? { workspace: undefined, global: undefined },
    memento: initial.memento ?? new Map<string, unknown>(),
  };

  const mementoAdapter: HostMemento = {
    get<T>(key: string, defaultValue: T): T {
      return state.memento.has(key) ? (state.memento.get(key) as T) : defaultValue;
    },
    async update(key: string, value: unknown): Promise<void> {
      state.memento.set(key, value);
    },
  };

  const host: ExclusionHost = {
    hasWorkspace: () => state.hasWorkspace,
    getExtensionConfig: () => ({
      ...structuredClone(state.config),
      additionalPatterns: mergeUniquePatterns(
        state.scopedArrays.additionalPatterns.global,
        state.scopedArrays.additionalPatterns.workspace
      ),
      disabledPatterns: mergeUniquePatterns(
        state.scopedArrays.disabledPatterns.global,
        state.scopedArrays.disabledPatterns.workspace
      ),
    }),
    inspectExtensionArray: (key) => ({
      globalValue: state.scopedArrays[key].global
        ? [...state.scopedArrays[key].global]
        : undefined,
      workspaceValue: state.scopedArrays[key].workspace
        ? [...state.scopedArrays[key].workspace]
        : undefined,
    }),
    async updateExtensionConfig(key, value, scope) {
      if (key === 'additionalPatterns' || key === 'disabledPatterns') {
        state.scopedArrays[key][scope] = Array.isArray(value) ? [...value] : undefined;
        return;
      }
      if (value === undefined && scope === 'workspace') {
        return;
      }
      (state.config as unknown as Record<string, unknown>)[key] = structuredClone(value);
    },
    inspectExcludes: (section) => ({
      globalValue: state[section].global ? { ...state[section].global } : undefined,
      workspaceValue: state[section].workspace ? { ...state[section].workspace } : undefined,
    }),
    async updateExcludes(section, value, scope) {
      state[section][scope] = value ? { ...value } : undefined;
    },
    getState: () => mementoAdapter,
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

  it('adds, toggles, and removes custom patterns in global scope by default', async () => {
    const { host, state } = createMockHost();
    const controller = new ExclusionController(host);
    await controller.sync();

    const added = await controller.addAdditionalPattern('.venv');
    assert.deepEqual(added, { added: true, normalized: '**/.venv' });
    assert.equal(state.files.global?.['**/.venv'], true);
    assert.equal(state.files.workspace, undefined);

    const dup = await controller.addAdditionalPattern('.venv/');
    assert.deepEqual(dup, { added: false, normalized: '**/.venv' });

    const nowOn = await controller.toggleAdditionalPattern('.venv');
    assert.equal(nowOn, false);
    assert.equal(state.files.global?.['**/.venv'], undefined);
    assert.deepEqual(state.scopedArrays.additionalPatterns.global, ['**/.venv']);

    const backOn = await controller.toggleAdditionalPattern('**/.venv');
    assert.equal(backOn, true);
    assert.equal(state.files.global?.['**/.venv'], true);

    const removed = await controller.removeAdditionalPattern('.venv');
    assert.equal(removed, true);
    assert.equal(state.files.global?.['**/.venv'], undefined);
    assert.equal(state.scopedArrays.additionalPatterns.global, undefined);
  });

  it('keeps workspace right-click hides isolated to workspace and global hides isolated to global', async () => {
    const { host, state } = createMockHost();
    const controller = new ExclusionController(host);
    await controller.sync();

    const wsRes = await controller.hideWorkspaceResource('src\\generated\\', 'workspace');
    assert.deepEqual(wsRes, { added: true, normalized: 'src/generated', scope: 'workspace' });
    assert.deepEqual(state.scopedArrays.additionalPatterns.workspace, ['src/generated']);
    assert.equal(state.scopedArrays.additionalPatterns.global, undefined);
    assert.deepEqual(state.files.workspace, { 'src/generated': true });
    assert.deepEqual(state.files.global, { '**/__pycache__': true });

    const globalRes = await controller.hideWorkspaceResource('apps/web/dist', 'global');
    assert.deepEqual(globalRes, { added: true, normalized: '**/dist', scope: 'global' });
    assert.deepEqual(state.scopedArrays.additionalPatterns.global, ['**/dist']);
    assert.deepEqual(state.files.global, { '**/__pycache__': true, '**/dist': true });
    assert.deepEqual(state.files.workspace, { 'src/generated': true });

    const removed = await controller.removeAdditionalPattern('dist');
    assert.equal(removed, true);
    assert.equal(state.scopedArrays.additionalPatterns.global, undefined);
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
    assert.deepEqual(state.files.workspace, { 'src/generated': true });
  });

  it('toggles built-in presets and syncs search.exclude when enabled', async () => {
    const { host, state } = createMockHost();
    state.config.syncSearchExclude = true;
    const controller = new ExclusionController(host);

    await controller.sync();
    assert.deepEqual(state.search.global, { '**/__pycache__': true });

    const pytestOn = await controller.togglePreset('pytestCache');
    assert.equal(pytestOn, true);
    assert.deepEqual(state.config.presets, ['pycache', 'pytestCache']);
    assert.deepEqual(state.files.global, {
      '**/__pycache__': true,
      '**/.pytest_cache': true,
    });
    assert.deepEqual(state.search.global, {
      '**/__pycache__': true,
      '**/.pytest_cache': true,
    });

    state.config.syncSearchExclude = false;
    await controller.sync();
    assert.equal(state.search.global, undefined);
  });

  it('supports setPreset and setAllPresets bulk toggling', async () => {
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
    assert.deepEqual(state.config.presets, []);

    await controller.resetPresetsToDefaults();
    assert.deepEqual(state.config.presets, [...DEFAULT_ENABLED_PRESETS]);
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

  it('migrates managed exclusions cleanly when switching targetScope between global and workspace', async () => {
    const { host, state } = createMockHost({
      hasWorkspace: true,
    });
    const controller = new ExclusionController(host);

    await controller.sync();
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
    assert.equal(state.files.workspace, undefined);

    state.config.targetScope = 'workspace';
    await controller.sync();
    assert.equal(state.files.global, undefined);
    assert.deepEqual(state.files.workspace, { '**/__pycache__': true });

    state.config.targetScope = 'global';
    await controller.sync();
    assert.equal(state.files.workspace, undefined);
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
  });

  it('falls back to global scope when targetScope is workspace but no workspace is open', async () => {
    const { host, state } = createMockHost({
      hasWorkspace: false,
    });
    state.config.targetScope = 'workspace';
    const controller = new ExclusionController(host);

    await controller.sync();
    assert.equal(controller.resolveScope(), 'global');
    assert.deepEqual(state.files.global, { '**/__pycache__': true });
  });
});
