import { FetchResult } from '../data/types';
import { AdvancedStats, CoachPlan } from '../analytics/types';
import { DashboardReport } from './report';

export interface DashboardSnapshot {
  key: string;
  riotId: string;
  res: FetchResult;
  report: DashboardReport;
  advanced: AdvancedStats | null;
  plan: CoachPlan;
  html?: string;
  png?: Buffer;
  createdAt: number;
}

const snapshots = new Map<string, DashboardSnapshot>();
const MAX_SNAPSHOTS = 60;
const TTL_MS = 24 * 60 * 60 * 1000;

function keyFor(riotId: string): string {
  return riotId.trim().toLowerCase();
}

function prune(): void {
  const now = Date.now();
  for (const [key, snapshot] of snapshots) {
    if (now - snapshot.createdAt > TTL_MS) snapshots.delete(key);
  }
  if (snapshots.size <= MAX_SNAPSHOTS) return;
  const oldest = [...snapshots.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
  for (const [key] of oldest.slice(0, snapshots.size - MAX_SNAPSHOTS)) snapshots.delete(key);
}

export function saveSnapshot(snapshot: Omit<DashboardSnapshot, 'key' | 'createdAt'>): DashboardSnapshot {
  const saved: DashboardSnapshot = {
    ...snapshot,
    key: keyFor(snapshot.riotId),
    createdAt: Date.now()
  };
  snapshots.set(saved.key, saved);
  prune();
  return saved;
}

export function getSnapshot(riotId: string): DashboardSnapshot | undefined {
  const key = keyFor(riotId);
  const snapshot = snapshots.get(key);
  if (!snapshot) return undefined;
  if (Date.now() - snapshot.createdAt > TTL_MS) {
    snapshots.delete(key);
    return undefined;
  }
  return snapshot;
}

export function listSnapshots(): DashboardSnapshot[] {
  prune();
  return [...snapshots.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function clearSnapshotsForTests(): void {
  snapshots.clear();
}
