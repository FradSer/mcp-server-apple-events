import { randomUUID } from 'node:crypto';
import { SafeUrlSchema } from '../validation/schemas.js';
import { CliUserError } from './errorHandling.js';

export interface NetworkConfig {
  apiUrl: string;
  apiToken: string;
  deviceId: string;
  encryptionKey: Buffer;
}

export class ConfigurationError extends CliUserError {
  constructor(variable: string) {
    super(`Missing or invalid ${variable}. Check the server configuration.`);
    this.name = 'ConfigurationError';
  }
}

export class NotSupportedInThisModeError extends CliUserError {
  constructor(operation: string) {
    super(`${operation} is unavailable in network mode.`);
    this.name = 'NotSupportedInThisModeError';
  }
}

export type BackendConfig =
  | { mode: 'cli' }
  | ({ mode: 'network' } & NetworkConfig);

export function readBackendConfig(env: NodeJS.ProcessEnv): BackendConfig {
  const mode = env.EVENT_BACKEND_MODE ?? 'cli';
  if (mode === 'cli') return { mode };
  if (mode !== 'network') throw new ConfigurationError('EVENT_BACKEND_MODE');

  const origin = env.EVENT_SYNC_API_URL;
  if (
    !origin ||
    !SafeUrlSchema.safeParse(origin).success ||
    !/^https:\/\/[^/?#@\\]+\/?$/i.test(origin)
  ) {
    throw new ConfigurationError('EVENT_SYNC_API_URL');
  }
  const url = new URL(origin);
  if (url.hostname.endsWith('.') || !url.hostname.includes('.')) {
    throw new ConfigurationError('EVENT_SYNC_API_URL');
  }
  const apiToken = env.EVENT_SYNC_API_TOKEN;
  if (!apiToken || !/^[!-~]+$/.test(apiToken)) {
    throw new ConfigurationError('EVENT_SYNC_API_TOKEN');
  }
  const deviceId = env.EVENT_SYNC_DEVICE_ID ?? randomUUID();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(deviceId)) {
    throw new ConfigurationError('EVENT_SYNC_DEVICE_ID');
  }
  const encoded = env.EVENT_ENCRYPTION_KEY;
  if (encoded?.length !== 44)
    throw new ConfigurationError('EVENT_ENCRYPTION_KEY');
  const encryptionKey = Buffer.from(encoded, 'base64');
  if (
    encryptionKey.length !== 32 ||
    encryptionKey.toString('base64') !== encoded
  ) {
    throw new ConfigurationError('EVENT_ENCRYPTION_KEY');
  }
  return { mode, apiUrl: url.origin, apiToken, deviceId, encryptionKey };
}
