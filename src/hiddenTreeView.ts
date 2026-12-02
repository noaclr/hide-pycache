import * as vscode from 'vscode';
import {
  PRESET_DEFINITIONS,
  PresetKey,
  isPresetEnabled,
  normalizePattern,
} from './core/patterns';
import { ExclusionController } from './exclusionController';

export type HiddenTreeNode =
  | { kind: 'master' }
  | { kind: 'group'; group: 'presets' | 'custom' }
  | { kind: 'preset'; key: PresetKey }
  | { kind: 'custom'; raw: string; normalized: string };

export class HiddenTreeDataProvider
  implements vscode.TreeDataProvider<HiddenTreeNode>, vscode.Disposable
{
  private readonly onDidChangeTreeDataEmitter =
    new vscode.EventEmitter<HiddenTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  constructor(private readonly controller: ExclusionController) {}

  public dispose(): void {
    this.onDidChangeTreeDataEmitter.dispose();
  }

  public refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  public getTreeItem(element: HiddenTreeNode): vscode.TreeItem {
    const { config, activePatterns } = this.controller.getStateSnapshot();

    switch (element.kind) {
      case 'master': {
        const item = new vscode.TreeItem(
          config.enabled ? 'Hiding Enabled' : 'Hiding Disabled',
          vscode.TreeItemCollapsibleState.None
        );
        item.id = 'hidePycache:master';
        item.description = `${activePatterns.length} active`;
        item.checkboxState = config.enabled
          ? vscode.TreeItemCheckboxState.Checked
          : vscode.TreeItemCheckboxState.Unchecked;
        item.iconPath = new vscode.ThemeIcon(config.enabled ? 'eye-closed' : 'eye');
        item.tooltip = 'Toggle all managed hidden folders and patterns';
        return item;
      }

      case 'group': {
        const isPresets = element.group === 'presets';
        const item = new vscode.TreeItem(
          isPresets ? 'Built-in Presets' : 'Custom Patterns',
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.id = `hidePycache:group:${element.group}`;
        if (!isPresets) {
          item.description = `${config.additionalPatterns.length}`;
        }
        return item;
      }

      case 'preset': {
        const def = PRESET_DEFINITIONS.find((p) => p.key === element.key)!;
        const on = isPresetEnabled(config.presets, def.key);
        const item = new vscode.TreeItem(def.label, vscode.TreeItemCollapsibleState.None);
        item.id = `hidePycache:preset:${def.key}`;
        item.description = def.description;
        item.checkboxState = on
          ? vscode.TreeItemCheckboxState.Checked
          : vscode.TreeItemCheckboxState.Unchecked;
        item.tooltip = `Toggle ${def.label} (${def.patterns.join(', ')})`;
        return item;
      }

      case 'custom': {
        const disabledSet = new Set(
          config.disabledPatterns
            .map((p) => normalizePattern(p))
            .filter((p): p is string => Boolean(p))
        );
        const on = !disabledSet.has(element.normalized);
        const item = new vscode.TreeItem(
          element.normalized,
          vscode.TreeItemCollapsibleState.None
        );
        item.id = `hidePycache:custom:${element.normalized}`;
        const patternScope = this.controller.getCustomPatternScope(element.raw);
        const scopeTag =
          patternScope === 'both'
            ? 'Global & Workspace'
            : patternScope === 'workspace'
              ? 'Workspace'
              : 'Global';
        item.description = scopeTag;
        item.contextValue = 'customPattern';
        item.checkboxState = on
          ? vscode.TreeItemCheckboxState.Checked
          : vscode.TreeItemCheckboxState.Unchecked;
        item.tooltip = `Toggle ${element.normalized}`;
        return item;
      }
    }
  }

  public getChildren(element?: HiddenTreeNode): HiddenTreeNode[] {
    if (!element) {
      return [
        { kind: 'master' },
        { kind: 'group', group: 'presets' },
        { kind: 'group', group: 'custom' },
      ];
    }

    if (element.kind === 'group') {
      if (element.group === 'presets') {
        return PRESET_DEFINITIONS.map((def) => ({ kind: 'preset', key: def.key }));
      }
      const { config } = this.controller.getStateSnapshot();
      return config.additionalPatterns.map((raw) => ({
        kind: 'custom',
        raw,
        normalized: normalizePattern(raw) ?? raw,
      }));
    }

    return [];
  }
}
