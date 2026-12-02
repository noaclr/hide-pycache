import * as path from 'node:path';
import * as vscode from 'vscode';
import { saveManagedManifest } from './core/managedStateStore';
import {
  DEFAULT_ENABLED_PRESETS,
  ExcludeMap,
  HidePycacheConfig,
  TargetScopeSetting,
  UiLocationSetting,
  mergeUniquePatterns,
  normalizePresetList,
} from './core/patterns';
import { ExclusionHost, ResolvedScope, ScopedStringArray } from './exclusionController';

const CONFIG_SECTION = 'hidePycache';

function toConfigTarget(scope: ResolvedScope): vscode.ConfigurationTarget {
  return scope === 'workspace'
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
}

export function getWorkspaceSettingsTarget():
  | { settingsPath: string; nestedInSettings: boolean }
  | undefined {
  const wsFile = vscode.workspace.workspaceFile;
  if (wsFile && wsFile.scheme === 'file') {
    return { settingsPath: wsFile.fsPath, nestedInSettings: true };
  }
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || folder.uri.scheme !== 'file') {
    return undefined;
  }
  return {
    settingsPath: path.join(folder.uri.fsPath, '.vscode', 'settings.json'),
    nestedInSettings: false,
  };
}

export function createVscodeHost(context: vscode.ExtensionContext): ExclusionHost {
  const inspectExtensionArray = (
    key: 'additionalPatterns' | 'disabledPatterns'
  ): ScopedStringArray => {
    const inspected = vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .inspect<string[]>(key);
    return {
      globalValue: Array.isArray(inspected?.globalValue) ? inspected.globalValue : undefined,
      workspaceValue: Array.isArray(inspected?.workspaceValue)
        ? inspected.workspaceValue
        : undefined,
    };
  };

  return {
    hasWorkspace: () => (vscode.workspace.workspaceFolders?.length ?? 0) > 0,

    onManagedStateChanged: ({ globalFiles, globalSearch, workspaceFiles, workspaceSearch }) => {
      const wsTarget = getWorkspaceSettingsTarget();
      saveManagedManifest(context.globalStorageUri.fsPath, {
        globalFiles,
        globalSearch,
        workspaceSettingsPath: wsTarget?.settingsPath,
        workspaceNestedInSettings: wsTarget?.nestedInSettings,
        workspaceFiles,
        workspaceSearch,
      });
    },

    getExtensionConfig: (): HidePycacheConfig => {
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
      const rawPresets = cfg.get<unknown>('presets', DEFAULT_ENABLED_PRESETS);
      const additional = inspectExtensionArray('additionalPatterns');
      const disabled = inspectExtensionArray('disabledPatterns');
      const rawTargetScope = cfg.get<string>('targetScope', 'global');
      const targetScope: TargetScopeSetting =
        rawTargetScope === 'workspace' ? 'workspace' : 'global';

      return {
        enabled: cfg.get<boolean>('enabled', true),
        presets: normalizePresetList(rawPresets),
        additionalPatterns: mergeUniquePatterns(additional.globalValue, additional.workspaceValue),
        disabledPatterns: mergeUniquePatterns(disabled.globalValue, disabled.workspaceValue),
        syncSearchExclude: cfg.get<boolean>('syncSearchExclude', false),
        uiLocation: cfg.get<UiLocationSetting>('uiLocation', 'statusBar'),
        targetScope,
      };
    },

    getGlobalExtensionConfig: (): HidePycacheConfig => {
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
      const enabledVal = cfg.inspect<boolean>('enabled')?.globalValue;
      const presetsVal = cfg.inspect<unknown>('presets')?.globalValue;
      const syncSearchVal = cfg.inspect<boolean>('syncSearchExclude')?.globalValue;
      const uiLocVal = cfg.inspect<UiLocationSetting>('uiLocation')?.globalValue;
      const scopeVal = cfg.inspect<string>('targetScope')?.globalValue;
      const additional = inspectExtensionArray('additionalPatterns');
      const disabled = inspectExtensionArray('disabledPatterns');

      return {
        enabled: typeof enabledVal === 'boolean' ? enabledVal : true,
        presets:
          presetsVal !== undefined
            ? normalizePresetList(presetsVal)
            : [...DEFAULT_ENABLED_PRESETS],
        additionalPatterns: additional.globalValue ?? [],
        disabledPatterns: disabled.globalValue ?? [],
        syncSearchExclude: typeof syncSearchVal === 'boolean' ? syncSearchVal : false,
        uiLocation: uiLocVal ?? 'statusBar',
        targetScope: scopeVal === 'workspace' ? 'workspace' : 'global',
      };
    },

    inspectExtensionArray,

    updateExtensionConfig: (
      key: keyof HidePycacheConfig,
      value: unknown,
      scope: ResolvedScope
    ) => {
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
      if (value === undefined) {
        const inspected = cfg.inspect(key);
        const existing = scope === 'workspace' ? inspected?.workspaceValue : inspected?.globalValue;
        if (existing === undefined) {
          return Promise.resolve();
        }
      }
      return cfg.update(key, value, toConfigTarget(scope));
    },

    inspectExcludes: (section) => {
      const inspected = vscode.workspace
        .getConfiguration(section)
        .inspect<ExcludeMap>('exclude');
      return {
        globalValue: inspected?.globalValue,
        workspaceValue: inspected?.workspaceValue,
      };
    },

    updateExcludes: (section, value, scope) => {
      const cfg = vscode.workspace.getConfiguration(section);
      if (value === undefined) {
        const inspected = cfg.inspect('exclude');
        const existing = scope === 'workspace' ? inspected?.workspaceValue : inspected?.globalValue;
        if (existing === undefined) {
          return Promise.resolve();
        }
      }
      return cfg.update('exclude', value, toConfigTarget(scope));
    },

    getGlobalState: () => context.globalState,
    getWorkspaceState: () => context.workspaceState,
  };
}
