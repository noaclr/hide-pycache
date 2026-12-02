import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENABLED_PRESETS,
  ExcludeMap,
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

  it('keeps explicit root-relative prefixes scoped to root and collapses slashes', () => {
    assert.equal(normalizePattern('./dist'), 'dist');
    assert.equal(normalizePattern('/README.md'), 'README.md');
    assert.equal(normalizePattern('src//generated/'), 'src/generated');
  });

  it('preserves explicit globs and path-based patterns', () => {
    assert.equal(normalizePattern('**/*.pyc'), '**/*.pyc');
    assert.equal(normalizePattern('src/generated/**'), 'src/generated/**');
    assert.equal(normalizePattern('*.log'), '*.log');
    assert.equal(normalizePattern('.cache/{a,b}'), '.cache/{a,b}');
  });

  it('returns null for empty, dot-only, or non-string inputs', () => {
    assert.equal(normalizePattern(''), null);
    assert.equal(normalizePattern('   '), null);
    assert.equal(normalizePattern('///'), null);
    assert.equal(normalizePattern('.'), null);
    assert.equal(normalizePattern('..'), null);
    assert.equal(normalizePattern(null), null);
    assert.equal(normalizePattern(42), null);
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
  it('normalizes slashes, keeps root items root-scoped, and escapes literal glob chars', () => {
    assert.equal(toResourceExcludePattern('src\\generated\\'), 'src/generated');
    assert.equal(toResourceExcludePattern('/docs/drafts/'), 'docs/drafts');
    assert.equal(toResourceExcludePattern('README.md'), './README.md');
    assert.equal(toResourceExcludePattern('app/blog/[slug]'), 'app/blog/[[]slug[]]');
    assert.equal(toResourceExcludePattern('   '), null);
  });
});

describe('toGlobalResourceExcludePattern', () => {
  it('extracts basename, escapes literal glob chars, and builds a recursive glob', () => {
    assert.equal(toGlobalResourceExcludePattern('src\\generated\\'), '**/generated');
    assert.equal(toGlobalResourceExcludePattern('.vscode'), '**/.vscode');
    assert.equal(toGlobalResourceExcludePattern('app/blog/[slug]'), '**/[[]slug[]]');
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
    const current: ExcludeMap = { '**/.git': true, '**/custom': false };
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

  it('never overwrites user false overrides, when clauses, or adopts pre-existing user true rules', () => {
    const current: ExcludeMap = {
      '**/__pycache__': false,
      '**/*.js': { when: '$(basename).ts' },
      '**/.DS_Store': true,
    };

    const synced = reconcileExcludes(current, [], [
      '**/__pycache__',
      '**/*.js',
      '**/.DS_Store',
      '**/.pytest_cache',
    ]);
    assert.equal(synced.changed, true);
    assert.deepEqual(synced.nextExcludes, {
      '**/__pycache__': false,
      '**/*.js': { when: '$(basename).ts' },
      '**/.DS_Store': true,
      '**/.pytest_cache': true,
    });
    assert.deepEqual(synced.nextManaged, ['**/.pytest_cache']);

    const disabled = reconcileExcludes(synced.nextExcludes, synced.nextManaged, []);
    assert.equal(disabled.changed, true);
    assert.deepEqual(disabled.nextExcludes, {
      '**/__pycache__': false,
      '**/*.js': { when: '$(basename).ts' },
      '**/.DS_Store': true,
    });
    assert.deepEqual(disabled.nextManaged, []);
  });

  it('removes only previously managed patterns when disabled or removed', () => {
    const current: ExcludeMap = {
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
});
