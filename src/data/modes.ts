import { QueueClass } from './types';

/**
 * Only full-length, economy-driven modes count toward win rate and coach metrics.
 * Deathmatch and custom games are deliberately excluded: their "teams" are not
 * real teams and their round data would corrupt every aggregate.
 */
const STANDARD = new Set(['competitive', 'unrated']);

export function normalizeMode(mode: unknown): string {
  return String(mode ?? 'unknown').trim();
}

export function queueClass(mode: string): QueueClass {
  const m = normalizeMode(mode).toLowerCase();
  if (STANDARD.has(m)) return 'standard';
  if (m === 'swiftplay') return 'swiftplay';
  if (m === 'deathmatch' || m === 'team deathmatch') return 'deathmatch';
  return 'other';
}

export function isStandardMode(mode: string): boolean {
  return queueClass(mode) === 'standard';
}

export function modeLabel(mode: string): string {
  const m = normalizeMode(mode);
  return m.charAt(0).toUpperCase() + m.slice(1);
}
