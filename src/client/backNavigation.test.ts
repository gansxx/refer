import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pushNavigationHistory,
  resolveBackNavigation,
  type NavigationSnapshot,
} from './backNavigation.ts';

function makeSnap(overrides: Partial<NavigationSnapshot> = {}): NavigationSnapshot {
  return {
    bottomTab: 'home',
    contentMode: 'articles',
    selectedSourceId: null,
    selectedCategory: '全部',
    activeTagFilter: null,
    mobileReaderOpen: false,
    ...overrides,
  };
}

test('resolveBackNavigation closes overlays before popping history', () => {
  const history = [makeSnap()];
  const current = makeSnap({ mobileReaderOpen: true });

  const surveyRes = resolveBackNavigation(
    current,
    { surveyOpen: true, popoverOpen: true, categoryMenuOpen: true },
    history,
  );
  assert.deepEqual(surveyRes, { handled: true, action: 'close-survey' });

  const popRes = resolveBackNavigation(
    current,
    { popoverOpen: true, categoryMenuOpen: true },
    history,
  );
  assert.deepEqual(popRes, { handled: true, action: 'close-popover' });

  const catRes = resolveBackNavigation(
    current,
    { popoverOpen: false, categoryMenuOpen: true },
    history,
  );
  assert.deepEqual(catRes, { handled: true, action: 'close-category-menu' });
});

test('resolveBackNavigation unwinds multi-level history stack home -> subscriptions -> source -> reader', () => {
  const sHome = makeSnap();
  const sSubs = makeSnap({ bottomTab: 'subscriptions' });
  const sSource = makeSnap({ bottomTab: 'home', selectedSourceId: 'sub-1' });
  const sReader = makeSnap({ bottomTab: 'home', selectedSourceId: 'sub-1', mobileReaderOpen: true });

  let history: NavigationSnapshot[] = [];
  history = pushNavigationHistory(history, sHome);
  history = pushNavigationHistory(history, sSubs);
  history = pushNavigationHistory(history, sSource);
  // Duplicate push is ignored
  history = pushNavigationHistory(history, sSource);
  assert.equal(history.length, 3);

  const r1 = resolveBackNavigation(sReader, { popoverOpen: false, categoryMenuOpen: false }, history);
  assert.equal(r1.handled, true);
  assert.equal(r1.action, 'restore-snapshot');
  assert.deepEqual(r1.nextState, sSource);

  const r2 = resolveBackNavigation(r1.nextState, { popoverOpen: false, categoryMenuOpen: false }, r1.nextHistory);
  assert.equal(r2.handled, true);
  assert.equal(r2.action, 'restore-snapshot');
  assert.deepEqual(r2.nextState, sSubs);

  const r3 = resolveBackNavigation(r2.nextState, { popoverOpen: false, categoryMenuOpen: false }, r2.nextHistory);
  assert.equal(r3.handled, true);
  assert.equal(r3.action, 'restore-snapshot');
  assert.deepEqual(r3.nextState, sHome);

  const r4 = resolveBackNavigation(r3.nextState, { popoverOpen: false, categoryMenuOpen: false }, r3.nextHistory);
  assert.deepEqual(r4, { handled: false, action: 'exit' });
});

test('resolveBackNavigation falls back hierarchically when history is empty', () => {
  const noOverlay = { popoverOpen: false, categoryMenuOpen: false };

  const fromReader = resolveBackNavigation(makeSnap({ mobileReaderOpen: true }), noOverlay, []);
  assert.equal(fromReader.action, 'restore-snapshot');
  if (fromReader.action === 'restore-snapshot') {
    assert.equal(fromReader.nextState.mobileReaderOpen, false);
  }

  const fromSource = resolveBackNavigation(
    makeSnap({ selectedSourceId: 'sub-1', contentMode: 'video' }),
    noOverlay,
    [],
  );
  assert.equal(fromSource.action, 'restore-snapshot');
  if (fromSource.action === 'restore-snapshot') {
    assert.equal(fromSource.nextState.selectedSourceId, null);
    assert.equal(fromSource.nextState.contentMode, 'articles');
  }

  const fromTag = resolveBackNavigation(
    makeSnap({ activeTagFilter: { kind: 'tag', label: 'LLM' }, selectedCategory: 'AI 前沿' }),
    noOverlay,
    [],
  );
  assert.equal(fromTag.action, 'restore-snapshot');
  if (fromTag.action === 'restore-snapshot') {
    assert.equal(fromTag.nextState.activeTagFilter, null);
    assert.equal(fromTag.nextState.selectedCategory, '全部');
  }

  const fromMode = resolveBackNavigation(makeSnap({ contentMode: 'chat' }), noOverlay, []);
  assert.equal(fromMode.action, 'restore-snapshot');
  if (fromMode.action === 'restore-snapshot') {
    assert.equal(fromMode.nextState.contentMode, 'articles');
  }

  const fromTab = resolveBackNavigation(makeSnap({ bottomTab: 'settings' }), noOverlay, []);
  assert.equal(fromTab.action, 'restore-snapshot');
  if (fromTab.action === 'restore-snapshot') {
    assert.equal(fromTab.nextState.bottomTab, 'home');
  }

  const fromRoot = resolveBackNavigation(makeSnap(), noOverlay, []);
  assert.deepEqual(fromRoot, { handled: false, action: 'exit' });
});
