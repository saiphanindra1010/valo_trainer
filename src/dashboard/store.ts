import { FetchResult } from '../data/types';
import { AdvancedStats, CoachPlan } from '../analytics/types';
import { DashboardReport } from './report';
import { loadPersisted, savePersisted } from '../persist';
import { config } from '../config';
import { newShareToken } from '../util';

export interface DashboardSnapshot {
  key: string;
  riotId: string;
  res: FetchResult;
  report: DashboardReport;
  advanced: AdvancedStats | null;
  plan: CoachPlan;
  html?: string;
  png?: Buffer;
  /** Unguessable share token used when DASHBOARD_TOKENS=1. */
  shareToken?: string;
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
  const existing = snapshots.get(keyFor(snapshot.riotId));
  const saved: DashboardSnapshot = {
    ...snapshot,
    shareToken: snapshot.shareToken ?? existing?.shareToken ?? newShareToken(),
    key: keyFor(snapshot.riotId),
    createdAt: Date.now()
  };
  snapshots.set(saved.key, saved);
  prune();
  persistSnapshotsNow();
  return saved;
}

function persistSnapshotsNow(): void {
  if (!config.dataFile) return;
  const data = loadPersisted();
  data.snapshots = [...snapshots.values()].map((s) => ({
    riotId: s.riotId,
    shareToken: s.shareToken,
    createdAt: s.createdAt,
    res: s.res,
    report: s.report,
    advanced: s.advanced,
    plan: s.plan
  }));
  savePersisted(data);
}

/** Load persisted snapshots (DATA_FILE opt-in). Returns how many were restored. */
export function hydrateSnapshotsFromDisk(): number {
  if (!config.dataFile) return 0;
  const { snapshots: stored } = loadPersisted();
  let restored = 0;
  for (const item of stored) {
    const s = item as Partial<DashboardSnapshot>;
    if (!s.riotId || !s.res || !s.report || !s.plan) continue;
    snapshots.set(keyFor(s.riotId), {
      key: keyFor(s.riotId),
      riotId: s.riotId,
      res: s.res,
      report: s.report,
      advanced: s.advanced ?? null,
      plan: s.plan,
      shareToken: s.shareToken ?? newShareToken(),
      createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now()
    });
    restored += 1;
  }
  prune();
  return restored;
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
