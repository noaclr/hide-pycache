import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENABLED_PRESETS,
  HidePycacheConfig,
  mergeUniquePatterns,
  normalizePattern,
  normalizePresetList,
  reconcileExcludes,
  resolveDesiredPatterns,
  toGlobalResourceExcludePattern,
  toResourceExcludePattern,
} from '../core/patterns';

function makeConfig(overrides: Partial<HidePycacheConfig> = {}): HidePycacheConfig {
  return {
    enabled: true,
    presets: ['pycache'],
    additionalPatterns: [],
    disabledPatterns: [],
    syncSearchExclude: false,
    uiLocation: 'statusBar',
    targetScope: 'global',
    ...overrides,
  };
}

describe('normalizePattern', () => {
  it('expands bare folder names to match at any depth', () => {
    assert.equal(normalizePattern('__pycache__'), '**/__pycache__');
    assert.equal(normalizePattern('  .venv  '), '**/.venv');
    assert.equal(normalizePattern('dist/'), '**/dist');
    assert.equal(normalizePattern('build\\'), '**/build');
  });

  it('preserves explicit globs and path-based patterns', () => {
    assert.equal(normalizePattern('**/*.pyc'), '**/*.pyc');
    assert.equal(normalizePattern('src/generated/**'), 'src/generated/**');
    assert.equal(normalizePattern('*.log'), '*.log');
    assert.equal(normalizePattern('.cache/{a,b}'), '.cache/{a,b}');
  });

  it('returns null for empty or whitespace-only inputs', () => {
    assert.equal(normalizePattern(''), null);
    assert.equal(normalizePattern('   '), null);
    assert.equal(normalizePattern('///'), null);
  });
});

describe('normalizePresetList', () => {
  it('deduplicates and filters invalid preset keys from arrays', () => {
    assert.deepEqual(
      normalizePresetList(['pycache', 'invalidKey', 'pyc', 'pycache', 123]),
      ['pycache', 'pyc']
    );
  });

  it('gracefully migrates legacy v1.0.0 object preset maps', () => {
    const migrated = normalizePresetList({
      pycache: true,
      pyc: false,
      pytestCache: true,
      mypyCache: false,
      ruffCache: false,
      eggInfo: false,
      dsStore: true,
    });
    assert.deepEqual(migrated, ['pycache', 'pytestCache', 'osJunk']);
  });

  it('falls back to default enabled presets when unset', () => {
    assert.deepEqual(normalizePresetList(undefined), [...DEFAULT_ENABLED_PRESETS]);
  });
});

describe('toResourceExcludePattern', () => {
  it('normalizes slashes and trims leading/trailing separators', () => {
    assert.equal(toResourceExcludePattern('src\\generated\\'), 'src/generated');
    assert.equal(toResourceExcludePattern('/docs/drafts/'), 'docs/drafts');
    assert.equal(toResourceExcludePattern('   '), null);
  });
});

describe('toGlobalResourceExcludePattern', () => {
  it('extracts basename and converts to a global recursive glob', () => {
    assert.equal(toGlobalResourceExcludePattern('src\\generated\\'), '**/generated');
    assert.equal(toGlobalResourceExcludePattern('.vscode'), '**/.vscode');
    assert.equal(toGlobalResourceExcludePattern('   '), null);
  });
});

describe('mergeUniquePatterns', () => {
  it('merges global and workspace arrays without normalized duplicates', () => {
    assert.deepEqual(
      mergeUniquePatterns(['**/dist', '**/.cache'], ['dist/', 'src/generated']),
      ['**/dist', '**/.cache', 'src/generated']
    );
  });
});

describe('resolveDesiredPatterns', () => {
  it('returns empty array when master enabled is false', () => {
    const cfg = makeConfig({
      enabled: false,
      additionalPatterns: ['.venv', 'dist'],
    });
    assert.deepEqual(resolveDesiredPatterns(cfg), []);
  });

  it('includes enabled presets and active additionalPatterns deduplicated', () => {
    const cfg = makeConfig({
      presets: ['pycache', 'pyc'],
      additionalPatterns: ['.venv', '__pycache__', '**/*.log', '.venv/'],
      disabledPatterns: [],
    });
    assert.deepEqual(resolveDesiredPatterns(cfg), [
      '**/__pycache__',
      '**/*.pyc',
      '**/*.pyo',
      '**/*.pyd',
      '**/.venv',
      '**/*.log',
    ]);
  });

  it('excludes patterns listed in disabledPatterns even when normalized differently', () => {
    const cfg = makeConfig({
      presets: ['pycache'],
      additionalPatterns: ['.venv', 'dist'],
      disabledPatterns: ['**/.venv'],
    });
    assert.deepEqual(resolveDesiredPatterns(cfg), ['**/__pycache__', '**/dist']);
  });
});

describe('reconcileExcludes', () => {
  it('adds desired patterns while preserving unrelated user entries', () => {
    const current = { '**/.git': true, '**/custom': false };
    const result = reconcileExcludes(current, [], ['**/__pycache__', '**/.venv']);

    assert.equal(result.changed, true);
    assert.deepEqual(result.nextExcludes, {
      '**/.git': true,
      '**/custom': false,
      '**/__pycache__': true,
      '**/.venv': true,
    });
    assert.deepEqual(result.nextManaged, ['**/__pycache__', '**/.venv']);
  });

  it('removes only previously managed patterns when disabled or removed', () => {
    const current = {
      '**/.git': true,
      '**/__pycache__': true,
      '**/.venv': true,
    };
    const result = reconcileExcludes(current, ['**/__pycache__', '**/.venv'], ['**/__pycache__']);

    assert.equal(result.changed, true);
    assert.deepEqual(result.nextExcludes, {
      '**/.git': true,
      '**/__pycache__': true,
    });
    assert.deepEqual(result.nextManaged, ['**/__pycache__']);
  });

  it('does not delete a pattern if the user explicitly set it to false', () => {
    const current = { '**/__pycache__': false };
    const result = reconcileExcludes(current, ['**/__pycache__'], []);

    assert.equal(result.changed, false);
    assert.deepEqual(result.nextExcludes, { '**/__pycache__': false });
  });
});
