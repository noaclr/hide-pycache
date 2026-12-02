import * as vscode from 'vscode';
import {
  PRESET_DEFINITIONS,
  PresetKey,
  isPresetEnabled,
  normalizePattern,
} from './core/patterns';
import { ExclusionController, ResolvedScope } from './exclusionController';
import { HiddenTreeDataProvider, HiddenTreeNode } from './hiddenTreeView';
import { createVscodeHost } from './vscodeHost';

interface ManageItem extends vscode.QuickPickItem {
  action:
    | { type: 'toggleMaster' }
    | { type: 'togglePreset'; key: PresetKey }
    | { type: 'toggleCustom'; pattern: string }
    | { type: 'enableAllPresets' }
    | { type: 'disableAllPresets' }
    | { type: 'resetPresets' }
    | { type: 'addPattern' }
    | { type: 'openSettings' };
}

const REMOVE_BUTTON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('trash'),
  tooltip: 'Remove pattern',
};

function updateStatusBar(
  statusBar: vscode.StatusBarItem,
  controller: ExclusionController
): void {
  const { config, activePatterns, scope } = controller.getStateSnapshot();
  const showStatusBar = config.uiLocation === 'statusBar' || config.uiLocation === 'both';
  if (!showStatusBar) {
    statusBar.hide();
    return;
  }

  if (config.enabled) {
    statusBar.text = `$(eye-closed) ${activePatterns.length} hidden`;
    statusBar.tooltip = `Hide PyCache: Hiding ${activePatterns.length} pattern(s) (${scope} scope)\nClick to manage or toggle`;
  } else {
    statusBar.text = '$(eye) Hidden off';
    statusBar.tooltip = `Hide PyCache: Disabled (${scope} scope)\nClick to manage or toggle`;
  }
  statusBar.show();
}

function buildManageItems(controller: ExclusionController): ManageItem[] {
  const { config, activePatterns } = controller.getStateSnapshot();
  const items: ManageItem[] = [];

  items.push({
    label: config.enabled
      ? '$(eye-closed) Hiding: Enabled'
      : '$(eye) Hiding: Disabled',
    description: config.enabled
      ? `${activePatterns.length} active pattern(s) — click to turn off`
      : 'Click to turn on hiding',
    action: { type: 'toggleMaster' },
  });

  items.push({
    label: 'Built-in Presets',
    kind: vscode.QuickPickItemKind.Separator,
    action: { type: 'openSettings' },
  });

  for (const def of PRESET_DEFINITIONS) {
    const on = isPresetEnabled(config.presets, def.key);
    items.push({
      label: `${on ? '$(check)' : '$(circle-outline)'} ${def.label}`,
      description: def.description,
      action: { type: 'togglePreset', key: def.key },
    });
  }

  if (config.additionalPatterns.length > 0) {
    items.push({
      label: 'Custom Patterns',
      kind: vscode.QuickPickItemKind.Separator,
      action: { type: 'openSettings' },
    });

    const disabledSet = new Set(
      config.disabledPatterns
        .map((p) => normalizePattern(p))
        .filter((p): p is string => Boolean(p))
    );

    for (const raw of config.additionalPatterns) {
      const norm = normalizePattern(raw) ?? raw;
      const on = !disabledSet.has(norm);
      const patternScope = controller.getCustomPatternScope(raw);
      const scopeTag =
        patternScope === 'both'
          ? 'Global & Workspace'
          : patternScope === 'workspace'
            ? 'Workspace'
            : 'Global';
      items.push({
        label: `${on ? '$(check)' : '$(circle-outline)'} ${norm}`,
        description: `${scopeTag} · ${on ? 'Hidden' : 'Paused'}`,
        buttons: [REMOVE_BUTTON],
        action: { type: 'toggleCustom', pattern: raw },
      });
    }
  }

  items.push({
    label: 'Quick Actions',
    kind: vscode.QuickPickItemKind.Separator,
    action: { type: 'openSettings' },
  });

  items.push({
    label: '$(add) Add folder or glob pattern...',
    description: 'Hide another folder (e.g. dist, build) or glob',
    action: { type: 'addPattern' },
  });

  items.push({
    label: '$(check-all) Enable All Presets',
    description: 'Turn on every built-in preset',
    action: { type: 'enableAllPresets' },
  });

  items.push({
    label: '$(clear-all) Disable All Presets',
    description: 'Turn off every built-in preset',
    action: { type: 'disableAllPresets' },
  });

  items.push({
    label: '$(discard) Reset Presets to Defaults',
    description: 'Restore the 7 default cache and clutter presets',
    action: { type: 'resetPresets' },
  });

  items.push({
    label: '$(gear) Open Hide PyCache Settings',
    description: 'Configure presets, search.exclude sync, and scope',
    action: { type: 'openSettings' },
  });

  return items;
}

async function promptAddPattern(controller: ExclusionController): Promise<void> {
  const input = await vscode.window.showInputBox({
    title: 'Hide Folder or Pattern',
    prompt:
      'Enter a folder name (e.g. .venv, dist) or glob pattern (e.g. **/*.log). Bare names match anywhere.',
    placeHolder: '.venv',
    validateInput: (val) => {
      return normalizePattern(val) ? undefined : 'Enter a non-empty folder name or glob pattern.';
    },
  });

  if (!input) {
    return;
  }

  const { added, normalized } = await controller.addAdditionalPattern(input);
  if (normalized) {
    const msg = added
      ? `Hiding "${normalized}"`
      : `"${normalized}" is already in your hidden patterns`;
    vscode.window.setStatusBarMessage(msg, 3000);
  }
}

async function promptRemovePattern(
  controller: ExclusionController,
  targetNode?: HiddenTreeNode
): Promise<void> {
  if (targetNode && targetNode.kind === 'custom') {
    const removed = await controller.removeAdditionalPattern(targetNode.raw);
    if (removed) {
      vscode.window.setStatusBarMessage(`Removed "${targetNode.normalized}"`, 3000);
    }
    return;
  }

  const { config } = controller.getStateSnapshot();
  if (config.additionalPatterns.length === 0) {
    vscode.window.showInformationMessage('No custom hidden patterns are configured.');
    return;
  }

  const picked = await vscode.window.showQuickPick(
    config.additionalPatterns.map((raw) => ({
      label: normalizePattern(raw) ?? raw,
      description: raw,
      raw,
    })),
    {
      title: 'Remove Hidden Folder or Pattern',
      placeHolder: 'Select a custom pattern to stop hiding and remove',
    }
  );

  if (!picked) {
    return;
  }

  const removed = await controller.removeAdditionalPattern(picked.raw);
  if (removed) {
    vscode.window.setStatusBarMessage(`Removed "${picked.label}"`, 3000);
  }
}

function openManagerQuickPick(controller: ExclusionController): void {
  const qp = vscode.window.createQuickPick<ManageItem>();
  const setTitle = () => {
    const { scope } = controller.getStateSnapshot();
    qp.title =
      scope === 'global'
        ? 'Hide PyCache & Files (Global)'
        : 'Hide PyCache & Files (Workspace)';
  };
  setTitle();
  qp.placeholder = 'Click any item to toggle it immediately';
  qp.matchOnDescription = true;
  qp.items = buildManageItems(controller);

  const refresh = () => {
    setTitle();
    qp.items = buildManageItems(controller);
  };

  qp.onDidTriggerItemButton(async (event) => {
    if (event.item.action.type === 'toggleCustom') {
      await controller.removeAdditionalPattern(event.item.action.pattern);
      refresh();
    }
  });

  qp.onDidAccept(async () => {
    const selected = qp.selectedItems[0];
    if (!selected) {
      return;
    }

    switch (selected.action.type) {
      case 'toggleMaster':
        await controller.toggleEnabled();
        refresh();
        break;
      case 'togglePreset':
        await controller.togglePreset(selected.action.key);
        refresh();
        break;
      case 'toggleCustom':
        await controller.toggleAdditionalPattern(selected.action.pattern);
        refresh();
        break;
      case 'enableAllPresets':
        await controller.setAllPresets(true);
        refresh();
        break;
      case 'disableAllPresets':
        await controller.setAllPresets(false);
        refresh();
        break;
      case 'resetPresets':
        await controller.resetPresetsToDefaults();
        refresh();
        break;
      case 'addPattern':
        qp.hide();
        await promptAddPattern(controller);
        break;
      case 'openSettings':
        qp.hide();
        await vscode.commands.executeCommand('workbench.action.openSettings', 'hidePycache');
        break;
    }
  });

  qp.onDidHide(() => {
    qp.dispose();
  });

  qp.show();
}

async function handleHideResources(
  controller: ExclusionController,
  scope: ResolvedScope,
  uri?: vscode.Uri,
  selectedUris?: vscode.Uri[]
): Promise<void> {
  const targets = selectedUris && selectedUris.length > 0 ? selectedUris : uri ? [uri] : [];
  if (targets.length === 0) {
    await promptAddPattern(controller);
    return;
  }
  let addedCount = 0;
  let lastPattern = '';
  let usedScope: ResolvedScope = scope;
  for (const target of targets) {
    const rel = vscode.workspace.asRelativePath(target, false);
    const res = await controller.hideWorkspaceResource(rel, scope);
    if (res.added && res.normalized) {
      addedCount++;
      lastPattern = res.normalized;
      usedScope = res.scope;
    }
  }
  const scopeLabel = usedScope === 'global' ? 'globally' : 'in workspace';
  if (addedCount === 1) {
    vscode.window.setStatusBarMessage(`Hidden "${lastPattern}" ${scopeLabel}`, 3000);
  } else if (addedCount > 1) {
    vscode.window.setStatusBarMessage(`Hidden ${addedCount} items ${scopeLabel}`, 3000);
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const controller = new ExclusionController(createVscodeHost(context));

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  statusBar.command = 'hidePycache.manage';

  const treeProvider = new HiddenTreeDataProvider(controller);
  const treeView = vscode.window.createTreeView('hidePycache.explorerView', {
    treeDataProvider: treeProvider,
    manageCheckboxStateManually: true,
  });

  const refreshUi = () => {
    updateStatusBar(statusBar, controller);
    treeProvider.refresh();
  };

  context.subscriptions.push(
    statusBar,
    treeView,
    treeView.onDidChangeCheckboxState(async (event) => {
      for (const [node, state] of event.items) {
        const checked = state === vscode.TreeItemCheckboxState.Checked;
        if (node.kind === 'master') {
          const current = controller.getStateSnapshot().config.enabled;
          if (current !== checked) {
            await controller.toggleEnabled();
          }
        } else if (node.kind === 'preset') {
          await controller.setPreset(node.key, checked);
        } else if (node.kind === 'custom') {
          await controller.toggleAdditionalPattern(node.raw);
        }
      }
    }),
    controller.onDidChange(refreshUi),
    vscode.commands.registerCommand('hidePycache.toggle', async () => {
      const enabled = await controller.toggleEnabled();
      vscode.window.setStatusBarMessage(
        enabled ? 'Hide PyCache: Enabled' : 'Hide PyCache: Disabled',
        2500
      );
    }),
    vscode.commands.registerCommand('hidePycache.manage', () => {
      openManagerQuickPick(controller);
    }),
    vscode.commands.registerCommand(
      'hidePycache.hideResourceWorkspace',
      async (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => {
        await handleHideResources(controller, 'workspace', uri, selectedUris);
      }
    ),
    vscode.commands.registerCommand(
      'hidePycache.hideResourceGlobal',
      async (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => {
        await handleHideResources(controller, 'global', uri, selectedUris);
      }
    ),
    vscode.commands.registerCommand('hidePycache.addPattern', async () => {
      await promptAddPattern(controller);
    }),
    vscode.commands.registerCommand('hidePycache.removePattern', async (node?: HiddenTreeNode) => {
      await promptRemovePattern(controller, node);
    }),
    vscode.commands.registerCommand('hidePycache.enableAllPresets', async () => {
      await controller.setAllPresets(true);
      vscode.window.setStatusBarMessage('Hide PyCache: Enabled all presets', 2500);
    }),
    vscode.commands.registerCommand('hidePycache.disableAllPresets', async () => {
      await controller.setAllPresets(false);
      vscode.window.setStatusBarMessage('Hide PyCache: Disabled all presets', 2500);
    }),
    vscode.commands.registerCommand('hidePycache.resetPresets', async () => {
      await controller.resetPresetsToDefaults();
      vscode.window.setStatusBarMessage('Hide PyCache: Reset presets to defaults', 2500);
    }),
    vscode.commands.registerCommand('hidePycache.openSettings', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'hidePycache');
    }),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (controller.isInternalWrite) {
        return;
      }
      if (event.affectsConfiguration('hidePycache')) {
        await controller.sync();
        refreshUi();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await controller.sync();
      refreshUi();
    })
  );

  await controller.sync();
  refreshUi();
}

export function deactivate(): void {}
