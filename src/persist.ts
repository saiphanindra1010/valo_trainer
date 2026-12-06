import * as fs from 'fs';
import * as path from 'path';
import { config } from './config';
import { log } from './logger';

/**
 * Opt-in JSON persistence (DATA_FILE). Disabled by default: with no DATA_FILE
 * set, every function here is a no-op and the bot stays fully in-memory.
 * Stores Discord-user links and dashboard snapshots (without PNG binaries,
 * which regenerate on demand). Writes are atomic via temp file + rename.
 */
export interface PersistedData {
  version: 1;
  links: Record<string, string>;
  snapshots: Array<Record<string, unknown>>;
}

const EMPTY: PersistedData = { version: 1, links: {}, snapshots: [] };

export function persistEnabled(file: string = config.dataFile): boolean {
  return Boolean(file.trim());
}

export function loadPersisted(file: string = config.dataFile): PersistedData {
  if (!persistEnabled(file)) return { ...EMPTY, links: {}, snapshots: [] };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedData>;
    return {
      version: 1,
      links: parsed.links && typeof parsed.links === 'object' ? parsed.links : {},
      snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : []
    };
  } catch {
    return { ...EMPTY, links: {}, snapshots: [] };
  }
}

export function savePersisted(data: PersistedData, file: string = config.dataFile): boolean {
  if (!persistEnabled(file)) return false;
  try {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
    return true;
  } catch (error) {
    log('warn', 'persist save failed', { error: String(error).slice(0, 200) });
    return false;
  }
}

/** Directory that holds per-match detail cache files, next to DATA_FILE. */
export function detailCacheDir(file: string = config.dataFile): string | null {
  if (!persistEnabled(file)) return null;
  return `${path.resolve(file)}.details`;
}
