import { randomUUID } from 'crypto';

/**
 * Minimal Discord permission bits the bot needs in a channel it posts to.
 * Kept as pure helpers so tests can verify invite URLs and preflight logic
 * without a live gateway connection.
 */
export const REQUIRED_PERMISSIONS = {
  ViewChannel: 1n << 10n,
  SendMessages: 1n << 11n,
  EmbedLinks: 1n << 14n,
  AttachFiles: 1n << 15n,
  ReadMessageHistory: 1n << 16n,
  UseApplicationCommands: 1n << 31n
} as const;

export function requiredPermissionBits(): bigint {
  return Object.values(REQUIRED_PERMISSIONS).reduce((acc, bit) => acc | bit, 0n);
}

export function missingPermissions(granted: bigint): string[] {
  return Object.entries(REQUIRED_PERMISSIONS)
    .filter(([, bit]) => (granted & bit) === 0n)
    .map(([name]) => name);
}

export function buildInviteUrl(clientId: string, guildId?: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    permissions: requiredPermissionBits().toString(),
    scope: 'bot applications.commands'
  });
  if (guildId) {
    params.set('guild_id', guildId);
    params.set('disable_guild_select', 'true');
  }
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export function newShareToken(): string {
  return randomUUID().replace(/-/g, '');
}

export function tokenMatches(expected: string | undefined, given: string | null | undefined): boolean {
  if (!expected) return true;
  if (!given) return false;
  // Constant-ish comparison without pulling in timing utilities.
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}
