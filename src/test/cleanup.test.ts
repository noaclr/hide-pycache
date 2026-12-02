import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stripManagedExcludesFromJsonc } from '../core/jsoncCleanup';
import {
  cleanupAllFromManifest,
  cleanupManifestScopes,
  registerActiveHost,
  saveManagedManifest,
  unregisterActiveHost,
} from '../core/managedStateStore';

describe('stripManagedExcludesFromJsonc', () => {
  it('removes only managed true entries while preserving comments, user excludes, when rules, and false overrides', () => {
    const input = [
      '\uFEFF{',
      '    // User comment',
      '    "editor.fontSize": 14,',
      '    "files.exclude": {',
      '        "**/.git": true,',
      '        "**/*.js": { "when": "$(basename).ts" },',
      '        "**/__pycache__": true,',
      '        "**/*.pyc": true,',
      '        "**/.pytest_cache": false',
      '    }',
      '}',
    ].join('\r\n');

    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__', '**/*.pyc', '**/.pytest_cache', '**/*.js'],
    });

    assert.equal(changed, true);
    assert.ok(content.includes('// User comment'));
    assert.ok(!content.includes('**/__pycache__'));
    assert.ok(!content.includes('**/*.pyc'));
    assert.ok(content.includes('"**/.git": true'));
    assert.ok(content.includes('"**/.pytest_cache": false'));
    assert.ok(content.includes('"when": "$(basename).ts"'));

    const parsed = JSON.parse(content.replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, ''));
    assert.deepEqual(parsed['files.exclude'], {
      '**/.git': true,
      '**/*.js': { when: '$(basename).ts' },
      '**/.pytest_cache': false,
    });
  });

  it('removes the entire files.exclude section cleanly when all entries were managed and no comments exist inside', () => {
    const input = [
      '{',
      '    "editor.tabSize": 2,',
      '    "files.exclude": {',
      '        "**/__pycache__": true,',
      '        "**/*.pyc": true',
      '    }',
      '}',
    ].join('\n');

    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__', '**/*.pyc'],
    });

    assert.equal(changed, true);
    assert.ok(!content.includes('files.exclude'));
    assert.deepEqual(JSON.parse(content), { 'editor.tabSize': 2 });
  });

  it('preserves user comments inside files.exclude when all active managed entries are removed', () => {
    const input = [
      '{',
      '    "files.exclude": {',
      '        // "**/dist": true,',
      '        "**/__pycache__": true',
      '    }',
      '}',
    ].join('\n');

    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__'],
    });

    assert.equal(changed, true);
    assert.ok(content.includes('// "**/dist": true,'));
    assert.ok(!content.includes('**/__pycache__'));
  });

  it('supports .code-workspace files where excludes live under settings', () => {
    const input = [
      '{',
      '    "folders": [{ "path": "frontend" }, { "path": "backend" }],',
      '    "settings": {',
      '        "editor.tabSize": 2,',
      '        "files.exclude": {',
      '            "src/generated": true',
      '        }',
      '    }',
      '}',
    ].join('\n');

    const { content, changed } = stripManagedExcludesFromJsonc(
      input,
      { 'files.exclude': ['src/generated'] },
      { nestedInSettings: true }
    );

    assert.equal(changed, true);
    assert.deepEqual(JSON.parse(content), {
      folders: [{ path: 'frontend' }, { path: 'backend' }],
      settings: { 'editor.tabSize': 2 },
    });
  });

  it('bails out safely on malformed missing-value JSONC without editing outside files.exclude', () => {
    const input = '{"files.exclude": {"broken": }, "**/__pycache__": true, "editor.fontSize": 14}';
    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__'],
    });

    assert.equal(changed, false);
    assert.equal(content, input);
  });

  it('handles trailing commas and cleans both files.exclude and search.exclude', () => {
    const input = [
      '{',
      '    "files.exclude": {',
      '        "**/__pycache__": true,',
      '        "**/keep": true,',
      '    },',
      '    "search.exclude": {',
      '        "**/__pycache__": true,',
      '    },',
      '}',
    ].join('\n');

    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__'],
      'search.exclude': ['**/__pycache__'],
    });

    assert.equal(changed, true);
    assert.ok(content.includes('"**/keep": true'));
    assert.ok(!content.includes('**/__pycache__'));
    assert.ok(!content.includes('search.exclude'));
  });

  it('handles compact single-line JSON cleanly', () => {
    const input = '{"files.exclude":{"**/__pycache__":true,"**/.git":true}}';
    const { content, changed } = stripManagedExcludesFromJsonc(input, {
      'files.exclude': ['**/__pycache__'],
    });

    assert.equal(changed, true);
    assert.deepEqual(JSON.parse(content), { 'files.exclude': { '**/.git': true } });
  });
});

describe('managedStateStore', () => {
  it('persists manifest and cleans both global and workspace settings files on uninstall', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hide-pycache-test-'));
    try {
      const userDir = path.join(tmpRoot, 'User');
      const storageDir = path.join(userDir, 'globalStorage', 'noaclr.hide-pycache');
      const userSettings = path.join(userDir, 'settings.json');
      const wsDir = path.join(tmpRoot, 'project', '.vscode');
      const wsSettings = path.join(wsDir, 'settings.json');

      fs.mkdirSync(storageDir, { recursive: true });
      fs.mkdirSync(wsDir, { recursive: true });

      fs.writeFileSync(
        userSettings,
        JSON.stringify(
          {
            'editor.fontSize': 14,
            'files.exclude': {
              '**/.git': true,
              '**/__pycache__': true,
              '**/*.pyc': true,
            },
          },
          null,
          4
        ),
        'utf8'
      );

      fs.writeFileSync(
        wsSettings,
        JSON.stringify(
          {
            'files.exclude': {
              'src/generated': true,
            },
          },
          null,
          4
        ),
        'utf8'
      );

      saveManagedManifest(storageDir, {
        globalFiles: ['**/__pycache__', '**/*.pyc'],
        globalSearch: [],
        workspaceSettingsPath: wsSettings,
        workspaceFiles: ['src/generated'],
        workspaceSearch: [],
      });

      const cleaned = cleanupAllFromManifest(storageDir);
      assert.equal(cleaned, 2);

      const userAfter = JSON.parse(fs.readFileSync(userSettings, 'utf8'));
      assert.deepEqual(userAfter, {
        'editor.fontSize': 14,
        'files.exclude': { '**/.git': true },
      });

      const wsAfter = JSON.parse(fs.readFileSync(wsSettings, 'utf8'));
      assert.deepEqual(wsAfter, {});
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('cleans workspace scope independently from global scope during multi-window deactivate', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hide-pycache-scopes-'));
    try {
      const userDir = path.join(tmpRoot, 'User');
      const storageDir = path.join(userDir, 'globalStorage', 'noaclr.hide-pycache');
      const userSettings = path.join(userDir, 'settings.json');
      const wsDir = path.join(tmpRoot, 'project', '.vscode');
      const wsSettings = path.join(wsDir, 'settings.json');

      fs.mkdirSync(storageDir, { recursive: true });
      fs.mkdirSync(wsDir, { recursive: true });

      fs.writeFileSync(
        userSettings,
        JSON.stringify({ 'files.exclude': { '**/__pycache__': true, '**/.git': true } }, null, 4),
        'utf8'
      );
      fs.writeFileSync(
        wsSettings,
        JSON.stringify({ 'files.exclude': { 'src/generated': true } }, null, 4),
        'utf8'
      );

      saveManagedManifest(storageDir, {
        globalFiles: ['**/__pycache__'],
        globalSearch: [],
        workspaceSettingsPath: wsSettings,
        workspaceFiles: ['src/generated'],
        workspaceSearch: [],
      });

      const wsCleaned = cleanupManifestScopes(storageDir, {
        includeGlobal: false,
        workspaceSettingsPath: wsSettings,
      });
      assert.equal(wsCleaned, 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(wsSettings, 'utf8')), {});
      assert.deepEqual(JSON.parse(fs.readFileSync(userSettings, 'utf8')), {
        'files.exclude': { '**/__pycache__': true, '**/.git': true },
      });

      const globalCleaned = cleanupManifestScopes(storageDir, {
        includeGlobal: true,
        workspaceSettingsPath: wsSettings,
      });
      assert.equal(globalCleaned, 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(userSettings, 'utf8')), {
        'files.exclude': { '**/.git': true },
      });
      assert.equal(fs.existsSync(path.join(storageDir, 'managed-excludes.json')), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('tracks per-workspace live PIDs and recovers safely from corrupt state files', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hide-pycache-hosts-'));
    try {
      fs.writeFileSync(path.join(tmpRoot, 'active-hosts.json'), 'null', 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'managed-excludes.json'), 'null', 'utf8');

      const wsPath = path.join(tmpRoot, 'repo', '.vscode', 'settings.json');
      registerActiveHost(tmpRoot, process.pid, wsPath);
      registerActiveHost(tmpRoot, 99999999, wsPath);
      const afterSingle = unregisterActiveHost(tmpRoot, process.pid, wsPath);
      assert.equal(afterSingle.otherHostsAlive, false);
      assert.equal(afterSingle.otherHostsInSameWorkspace, false);

      registerActiveHost(tmpRoot, process.pid, wsPath);
      registerActiveHost(tmpRoot, process.ppid, wsPath);
      const sameWs = unregisterActiveHost(tmpRoot, process.pid, wsPath);
      assert.equal(sameWs.otherHostsAlive, true);
      assert.equal(sameWs.otherHostsInSameWorkspace, true);

      const diffWs = unregisterActiveHost(
        tmpRoot,
        99999998,
        path.join(tmpRoot, 'other', '.vscode', 'settings.json')
      );
      assert.equal(diffWs.otherHostsAlive, true);
      assert.equal(diffWs.otherHostsInSameWorkspace, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
