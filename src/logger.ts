import { config } from './config';

type LogLevel = 'info' | 'warn' | 'error';

export function log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  if (config.logFormatJson) {
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg: message, ...(meta ?? {}) });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    return;
  }
  const suffix = meta ? ` ${JSON.stringify(meta)}` : '';
  if (level === 'error') console.error(`[${level}] ${message}${suffix}`);
  else if (level === 'warn') console.warn(`[${level}] ${message}${suffix}`);
  else console.log(`[${level}] ${message}${suffix}`);
}
