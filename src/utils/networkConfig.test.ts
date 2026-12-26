import { ConfigurationError, readBackendConfig } from './networkConfig.js';

const env = {
  EVENT_BACKEND_MODE: 'network',
  EVENT_SYNC_API_URL: 'https://sync.example.org/',
  EVENT_SYNC_API_TOKEN: 'test-private-value',
  EVENT_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
};
describe('sync backend configuration', () => {
  it('uses the CLI unless network mode is selected explicitly', () => {
    expect(readBackendConfig({})).toEqual({ mode: 'cli' });
    expect(readBackendConfig({ ...env, EVENT_BACKEND_MODE: 'cli' })).toEqual({
      mode: 'cli',
    });
    expect(() => readBackendConfig({ EVENT_BACKEND_MODE: 'wrong' })).toThrow(
      ConfigurationError,
    );
  });
  it('validates a dedicated HTTPS origin and decodes a 32-byte key', () => {
    expect(
      readBackendConfig({ ...env, EVENT_SYNC_DEVICE_ID: 'mcp-desktop' }),
    ).toEqual({
      mode: 'network',
      apiUrl: 'https://sync.example.org',
      apiToken: env.EVENT_SYNC_API_TOKEN,
      deviceId: 'mcp-desktop',
      encryptionKey: Buffer.alloc(32, 2),
    });
  });
  it.each([
    'http://example.org',
    'https://localhost',
    'https://127.1',
    'https://[::1]',
    'https://192.168.1.1',
    'https://user:pw@example.org',
    'https://example.org/a',
    'https://example.org?x=1',
    'https://example.org#fragment',
  ])('rejects %s', (value) => {
    expect(() =>
      readBackendConfig({ ...env, EVENT_SYNC_API_URL: value }),
    ).toThrow('EVENT_SYNC_API_URL');
  });
  it.each([
    'EVENT_SYNC_API_URL',
    'EVENT_ENCRYPTION_KEY',
    'EVENT_SYNC_API_TOKEN',
    'EVENT_SYNC_DEVICE_ID',
  ])('redacts invalid input for %s', (name) => {
    const run = () =>
      readBackendConfig({ ...env, [name]: 'sensitive\r\nvalue' });
    expect(run).toThrow(name);
    expect(run).not.toThrow(/sensitive|test-private-value/);
  });
  it.each([
    '',
    Buffer.alloc(24).toString('base64'),
    `${env.EVENT_ENCRYPTION_KEY}??`,
  ])('rejects missing or malformed keys', (key) => {
    expect(() =>
      readBackendConfig({ ...env, EVENT_ENCRYPTION_KEY: key }),
    ).toThrow('EVENT_ENCRYPTION_KEY');
  });
});
