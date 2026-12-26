import { D1SyncClient } from './d1SyncClient.js';

const config = {
  apiUrl: 'https://sync.example.invalid/prefix/',
  apiToken: 'synthetic-token',
  deviceId: 'mcp-test',
  encryptionKey: Buffer.alloc(32),
};
const base = 'https://sync.example.invalid/prefix/api/v1';
const fakeFetch = jest.fn() as jest.MockedFunction<typeof fetch>;
const client = new D1SyncClient(config, fakeFetch);
const reply = (value: unknown) =>
  fakeFetch.mockResolvedValueOnce(Response.json(value));
const requestBody = (index = 0) =>
  JSON.parse(String(fakeFetch.mock.calls[index]?.[1]?.body));

beforeEach(() => {
  fakeFetch.mockReset();
});

describe('D1SyncClient transport', () => {
  it('uses the platform fetch with a two-minute deadline', async () => {
    const transport = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ items: [], cursor: '0|', has_more: false }),
      );
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    try {
      await expect(
        new D1SyncClient(config).pullAll('reminders'),
      ).resolves.toEqual([]);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(timeout).toHaveBeenCalledWith(120_000);
    } finally {
      transport.mockRestore();
      timeout.mockRestore();
    }
  });

  it.each([
    200, 403,
  ])('does not leak failed stream cleanup for HTTP %i', async (status) => {
    const cancel = jest
      .fn()
      .mockRejectedValue(new Error('private cleanup details'));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    fakeFetch.mockResolvedValueOnce(new Response(stream, { status }));
    await expect(client.delete('reminders', 'id')).rejects.toThrow(
      status === 200
        ? /^Invalid sync response\.$/
        : /^Sync request failed \(HTTP 403\)\.$/,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    302, 401, 500,
  ])('does not retry or disclose server content on HTTP %i', async (status) => {
    fakeFetch.mockResolvedValueOnce(
      new Response('private details', { status }),
    );
    await expect(client.pullAll('reminders')).rejects.toThrow(
      new RegExp(`^Sync request failed \\(HTTP ${status}\\)\\.$`),
    );
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Error('synthetic-token or private URL'),
    new DOMException('synthetic-token', 'TimeoutError'),
  ])('redacts transport failures', async (error) => {
    fakeFetch.mockRejectedValueOnce(error);
    await expect(client.delete('reminders', 'private-id')).rejects.toThrow(
      error.name === 'TimeoutError'
        ? /^Sync request timed out\.$/
        : /^Sync request failed\.$/,
    );
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Response('not JSON private data'),
    new Response('null'),
    new Response(null),
    new Response(new Uint8Array(1024 * 1024 + 1)),
  ])('rejects invalid or oversized acknowledgements', async (response) => {
    fakeFetch.mockResolvedValueOnce(response);
    await expect(client.delete('reminders', 'id')).rejects.toThrow(
      /^Invalid sync response\.$/,
    );
  });
});

describe('pullAll', () => {
  it.each([
    { items: [], cursor: '', has_more: true },
    { items: [], cursor: '1|a', has_more: 'no' },
    { items: 'invalid', cursor: '1|a', has_more: false },
    {
      items: [{ id: 'a', deleted: false, data: { id: 'b' } }],
      cursor: '1|a',
      has_more: false,
    },
    {
      items: [{ id: 'a', deleted: false, data: null }],
      cursor: '1|a',
      has_more: false,
    },
  ])('rejects malformed pages or conflicting row identities', async (page) => {
    reply(page);
    await expect(client.pullAll('reminders')).rejects.toThrow(
      /Invalid sync response/,
    );
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('stops on cursor cycles instead of returning a partial collection', async () => {
    for (const cursor of ['1|a', '2|b', '1|a'])
      reply({ items: [], cursor, has_more: true });
    await expect(client.pullAll('reminders')).rejects.toThrow(
      /Invalid sync response/,
    );
    expect(fakeFetch).toHaveBeenCalledTimes(3);
  });

  it('loads all devices, escapes the cursor and omits tombstones', async () => {
    const data = { id: 'b', title: 'Keep', extra: { a: 1 } };
    reply({
      items: [{ id: 'a', deleted: true, data: { id: 'a' } }],
      cursor: '1|a&/?',
      has_more: true,
    });
    reply({
      items: [{ id: 'b', deleted: false, data }],
      cursor: '2|b',
      has_more: false,
    });
    await expect(client.pullAll('calendar_events')).resolves.toEqual([data]);
    expect(fakeFetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${base}/calendar_events/pull`,
      `${base}/calendar_events/pull?cursor=1%7Ca%26%2F%3F`,
    ]);
    for (const [, init] of fakeFetch.mock.calls) {
      expect(init).toMatchObject({
        method: 'GET',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      });
      expect(new Headers(init?.headers).get('Authorization')).toBe(
        'Bearer synthetic-token',
      );
      expect(init?.body).toBeUndefined();
    }
  });
});

describe('push', () => {
  it.each([
    { synced: 1, skipped: 1, synced_ids: ['a'] },
    { synced: 0, skipped: 2, synced_ids: [] },
  ])('reports skipped writes as conflicts', async (result) => {
    reply(result);
    await expect(
      client.push('reminders', [{ id: 'a' }, { id: 'b' }]),
    ).rejects.toThrow(/conflict/i);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { synced: 0, skipped: 0 },
    { synced: 1, skipped: 0, synced_ids: ['wrong'] },
    { synced: 1 },
  ])('checks batch acknowledgements', async (result) => {
    reply(result);
    await expect(client.push('reminders', [{ id: 'a' }])).rejects.toThrow(
      /Invalid sync response/,
    );
  });

  it('does not send empty batches', async () => {
    await client.push('reminders', []);
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it('sends at most 500 rows and accepts legacy successful acknowledgements', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({
      id: String(i),
      name: `List ${i}`,
    }));
    reply({
      synced: 500,
      skipped: 0,
      synced_ids: rows.slice(0, 500).map((row) => row.id),
    });
    reply({ synced: 1, skipped: 0 });
    await client.push('reminder_lists', rows);
    expect(fakeFetch).toHaveBeenCalledTimes(2);
    expect(fakeFetch).toHaveBeenCalledWith(
      `${base}/reminder_lists/push`,
      expect.objectContaining({ method: 'POST', redirect: 'error' }),
    );
    expect(requestBody().items).toHaveLength(500);
    expect(requestBody(1)).toEqual({
      device_id: 'mcp-test',
      items: [
        {
          id: '500',
          data: rows[500],
          last_modified: expect.stringMatching(/^\d{4}-.*Z$/),
        },
      ],
    });
  });
});

describe('delete', () => {
  it.each(['', '.', '..'])('rejects invalid row paths', async (id) => {
    await expect(client.delete('reminders', id)).rejects.toThrow(
      /Invalid sync/,
    );
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it.each([
    'deleted',
    'already_absent',
  ])('recognizes %s and submits a timestamped soft delete', async (result) => {
    reply({ result });
    await client.delete('reminders', 'a/b?#');
    expect(fakeFetch).toHaveBeenCalledWith(
      `${base}/reminders/a%2Fb%3F%23`,
      expect.objectContaining({ method: 'DELETE', redirect: 'error' }),
    );
    expect(requestBody()).toEqual({
      last_modified: expect.stringMatching(/^\d{4}-.*Z$/),
    });
  });

  it('never treats a rejected delete as successful', async () => {
    reply({ result: 'rejected' });
    await expect(client.delete('reminders', 'id')).rejects.toThrow(/conflict/i);
  });

  it('fails closed on an unknown server result', async () => {
    reply({ result: 'unknown' });
    await expect(client.delete('reminder_lists', 'id')).rejects.toThrow(
      /Invalid sync response/,
    );
  });
});
