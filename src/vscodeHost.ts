import * as vscode from 'vscode';
import {
  DEFAULT_ENABLED_PRESETS,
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

export function createVscodeHost(context: vscode.ExtensionContext): ExclusionHost {
  const inspectExtensionArray = (
    key: 'additionalPatterns' | 'disabledPatterns'
  ): ScopedStringArray => {
    const inspected = vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .inspect<string[]>(key);
    return {
      globalValue: inspected?.globalValue,
      workspaceValue: inspected?.workspaceValue,
    };
  };

  return {
    hasWorkspace: () => (vscode.workspace.workspaceFolders?.length ?? 0) > 0,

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

    inspectExtensionArray,

    updateExtensionConfig: (
      key: keyof HidePycacheConfig,
      value: unknown,
      scope: ResolvedScope
    ) => {
      const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
      if (scope === 'workspace' && value === undefined) {
        if (cfg.inspect(key)?.workspaceValue === undefined) {
          return Promise.resolve();
        }
      }
      return cfg.update(key, value, toConfigTarget(scope));
    },

    inspectExcludes: (section) => {
      const inspected = vscode.workspace
        .getConfiguration(section)
        .inspect<Record<string, boolean>>('exclude');
      return {
        globalValue: inspected?.globalValue,
        workspaceValue: inspected?.workspaceValue,
      };
    },

    updateExcludes: (section, value, scope) => {
      const cfg = vscode.workspace.getConfiguration(section);
      if (scope === 'workspace' && value === undefined) {
        if (cfg.inspect('exclude')?.workspaceValue === undefined) {
          return Promise.resolve();
        }
      }
      return cfg.update('exclude', value, toConfigTarget(scope));
    },

    getState: () => context.workspaceState,
  };
}
