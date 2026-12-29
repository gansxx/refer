import type { ActiveTagFilter } from './tagCloud.ts';

export type BackBottomTab = 'home' | 'subscriptions' | 'discover' | 'settings';
export type BackContentFilterMode = 'articles' | 'social' | 'video' | 'vision' | 'chat';

export interface NavigationSnapshot {
  bottomTab: BackBottomTab;
  contentMode: BackContentFilterMode;
  selectedSourceId: string | null;
  selectedCategory: string;
  activeTagFilter: ActiveTagFilter | null;
  mobileReaderOpen: boolean;
}

export interface BackOverlayState {
  surveyOpen?: boolean;
  popoverOpen: boolean;
  categoryMenuOpen: boolean;
}

export type BackResolution =
  | { handled: true; action: 'close-survey' }
  | { handled: true; action: 'close-popover' }
  | { handled: true; action: 'close-category-menu' }
  | {
      handled: true;
      action: 'restore-snapshot';
      nextState: NavigationSnapshot;
      nextHistory: NavigationSnapshot[];
    }
  | { handled: false; action: 'exit' };

function tagFiltersEqual(a: ActiveTagFilter | null, b: ActiveTagFilter | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.label === b.label;
}

export function snapshotsEqual(a: NavigationSnapshot, b: NavigationSnapshot): boolean {
  return (
    a.bottomTab === b.bottomTab &&
    a.contentMode === b.contentMode &&
    a.selectedSourceId === b.selectedSourceId &&
    a.selectedCategory === b.selectedCategory &&
    a.mobileReaderOpen === b.mobileReaderOpen &&
    tagFiltersEqual(a.activeTagFilter, b.activeTagFilter)
  );
}

export function cloneSnapshot(snapshot: NavigationSnapshot): NavigationSnapshot {
  return {
    ...snapshot,
    activeTagFilter: snapshot.activeTagFilter ? { ...snapshot.activeTagFilter } : null,
  };
}

export function pushNavigationHistory(
  stack: NavigationSnapshot[],
  snapshot: NavigationSnapshot,
  maxSize = 30,
): NavigationSnapshot[] {
  const safeMax = Math.max(1, Math.floor(maxSize));
  const last = stack[stack.length - 1];
  if (last && snapshotsEqual(last, snapshot)) {
    return stack;
  }
  const next = [...stack, cloneSnapshot(snapshot)];
  return next.length > safeMax ? next.slice(next.length - safeMax) : next;
}

export function resolveBackNavigation(
  current: NavigationSnapshot,
  overlays: BackOverlayState,
  history: NavigationSnapshot[],
): BackResolution {
  if (overlays.surveyOpen) {
    return { handled: true, action: 'close-survey' };
  }
  if (overlays.popoverOpen) {
    return { handled: true, action: 'close-popover' };
  }
  if (overlays.categoryMenuOpen) {
    return { handled: true, action: 'close-category-menu' };
  }

  const nextHistory = history.slice();
  while (nextHistory.length > 0) {
    const candidate = nextHistory.pop()!;
    if (!snapshotsEqual(candidate, current)) {
      return {
        handled: true,
        action: 'restore-snapshot',
        nextState: cloneSnapshot(candidate),
        nextHistory,
      };
    }
  }

  // Hierarchical fallback when history stack is empty
  if (current.mobileReaderOpen) {
    return {
      handled: true,
      action: 'restore-snapshot',
      nextState: { ...cloneSnapshot(current), mobileReaderOpen: false },
      nextHistory: [],
    };
  }
  if (current.bottomTab === 'home' && current.selectedSourceId !== null) {
    return {
      handled: true,
      action: 'restore-snapshot',
      nextState: {
        ...cloneSnapshot(current),
        selectedSourceId: null,
        contentMode: 'articles',
      },
      nextHistory: [],
    };
  }
  if (
    current.bottomTab === 'home' &&
    (current.activeTagFilter !== null || current.selectedCategory !== '全部')
  ) {
    return {
      handled: true,
      action: 'restore-snapshot',
      nextState: {
        ...cloneSnapshot(current),
        activeTagFilter: null,
        selectedCategory: '全部',
      },
      nextHistory: [],
    };
  }
  if (current.bottomTab === 'home' && current.contentMode !== 'articles') {
    return {
      handled: true,
      action: 'restore-snapshot',
      nextState: { ...cloneSnapshot(current), contentMode: 'articles' },
      nextHistory: [],
    };
  }
  if (current.bottomTab !== 'home') {
    return {
      handled: true,
      action: 'restore-snapshot',
      nextState: { ...cloneSnapshot(current), bottomTab: 'home' },
      nextHistory: [],
    };
  }

  return { handled: false, action: 'exit' };
}
