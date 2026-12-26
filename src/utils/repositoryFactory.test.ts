import { calendarRepository } from './calendarRepository.js';
import { reminderRepository } from './reminderRepository.js';
import { getRepositories } from './repositoryFactory.js';

it('uses existing CLI repositories by default', () => {
  expect(getRepositories().calendar).toBe(calendarRepository);
  expect(getRepositories().reminder).toBe(reminderRepository);
});
it('never falls back to the CLI on a network configuration error', () => {
  jest.isolateModules(() => {
    const before = process.env;
    try {
      process.env = {
        ...before,
        EVENT_BACKEND_MODE: 'network',
        EVENT_SYNC_API_URL: '',
      };
      const factory = jest.requireActual<
        typeof import('./repositoryFactory.js')
      >('./repositoryFactory.js');
      expect(() => factory.getRepositories()).toThrow('EVENT_SYNC_API_URL');
    } finally {
      process.env = before;
    }
  });
});

it('routes handler writes and reads only through the selected network backend', async () => {
  const before = process.env;
  const items: {
    id: string;
    data: Record<string, unknown>;
    deleted: boolean;
  }[] = [];
  const send = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url, init) => {
      if (url === 'https://sync.example.org/api/v1/calendar_events/push') {
        const { items: batch } = JSON.parse(String(init?.body));
        items.push({ ...batch[0], deleted: false });
        return Response.json({ synced: 1, skipped: 0 });
      }
      if (url === 'https://sync.example.org/api/v1/calendar_events/pull')
        return Response.json({ items, has_more: false, cursor: '1|row' });
      throw new Error('Unexpected endpoint');
    });
  try {
    process.env = {
      ...before,
      EVENT_BACKEND_MODE: 'network',
      EVENT_SYNC_API_URL: 'https://sync.example.org',
      EVENT_SYNC_API_TOKEN: 'test-token',
      EVENT_SYNC_DEVICE_ID: 'test-process',
      EVENT_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
    };
    await jest.isolateModulesAsync(async () => {
      const handlers = jest.requireActual<
        typeof import('../tools/handlers/calendarHandlers.js')
      >('../tools/handlers/calendarHandlers.js');
      const created = await handlers.handleCreateCalendarEvent({
        action: 'create',
        title: 'Trip',
        startDate: '2027-02-01',
        endDate: '2027-02-02',
        note: 'private notes',
        location: 'private place',
      });
      expect(created.isError).toBe(false);
      expect(items).toHaveLength(1);
      expect(JSON.stringify(items)).not.toMatch(
        /private notes|private place|test-token/,
      );
      const read = await handlers.handleReadCalendarEvents({
        action: 'read',
        id: items[0]?.id,
      });
      expect(read.structuredContent).toMatchObject({
        provenance: { trust: 'untrusted' },
        records: [{ notes: 'private notes', location: 'private place' }],
      });
      expect(send).toHaveBeenCalledTimes(2);
    });
  } finally {
    process.env = before;
    send.mockRestore();
  }
});
