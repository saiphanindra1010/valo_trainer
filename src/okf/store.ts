import { OkfRecord } from './types';

const store = new Map<string, OkfRecord[]>();

export function putOkf(riotId: string, records: OkfRecord[]): void {
  const key = riotId.toLowerCase();
  const existing = store.get(key) ?? [];
  // dedupe by id
  const byId = new Map<string, OkfRecord>();
  for (const r of [...existing, ...records]) byId.set(r.id, r);
  store.set(key, [...byId.values()].slice(-200)); // keep last 200
}

export function getOkf(riotId: string): OkfRecord[] | undefined {
  return store.get(riotId.toLowerCase());
}

export function getAllOkf(): Record<string, OkfRecord[]> {
  const out: Record<string, OkfRecord[]> = {};
  for (const [k, v] of store.entries()) out[k] = v;
  return out;
}
