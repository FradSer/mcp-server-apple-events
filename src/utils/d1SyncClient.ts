import { z } from 'zod/v3';
import { CliUserError } from './errorHandling.js';
import type { NetworkConfig } from './networkConfig.js';

type Entity = 'reminders' | 'calendar_events' | 'reminder_lists';
const MAX_BATCH = 500;
const MIB = 1024 * 1024;
const TIMEOUT_MS = 120_000;

const pageSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      deleted: z.boolean(),
      data: z.unknown(),
    }),
  ),
  cursor: z.string().min(1),
  has_more: z.boolean(),
});
const pushSchema = z.object({
  synced: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  synced_ids: z.array(z.string()).optional(),
});
const deleteSchema = z.object({
  result: z.enum(['deleted', 'already_absent', 'rejected']),
});

class D1ResponseError extends CliUserError {}

const invalidResponse = () => new D1ResponseError('Invalid sync response.');
const conflict = () =>
  new CliUserError('Sync conflict. Refresh the records before retrying.');

// Enforce Swift's 10 MiB pull / 1 MiB acknowledgement limits while streaming,
// including responses without Content-Length or with compressed bodies.
async function readJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw invalidResponse();
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    void reader.cancel().catch(() => undefined);
    throw invalidResponse();
  } finally {
    reader.releaseLock();
  }
}

/** HTTP contract of apple-sync-kit 0.5.0. Payload encryption belongs to the repositories. */
export class D1SyncClient {
  constructor(
    private readonly config: NetworkConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    payload?: unknown,
  ): Promise<unknown> {
    const url = `${this.config.apiUrl.replace(/\/+$/, '')}/api/v1/${path}`;
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await this.fetchFn(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          ...(payload === undefined
            ? {}
            : { 'Content-Type': 'application/json' }),
        },
        body: JSON.stringify(payload),
        signal,
        redirect: 'error',
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => undefined);
        throw new D1ResponseError(
          `Sync request failed (HTTP ${response.status}).`,
        );
      }
      return await readJson(response, method === 'GET' ? 10 * MIB : MIB);
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof DOMException && error.name === 'TimeoutError')
      ) {
        throw new CliUserError('Sync request timed out.');
      }
      // Neither network exceptions nor remote error bodies are safe to display.
      if (error instanceof D1ResponseError) throw error;
      throw new CliUserError('Sync request failed.');
    }
  }

  async pullAll<T>(entity: Entity): Promise<T[]> {
    const records: T[] = [];
    const cursors = new Set<string>();
    let query = '';
    while (true) {
      // Omitting "device" includes records written by this very client.
      const page = pageSchema.safeParse(
        await this.request('GET', `${entity}/pull${query}`),
      );
      if (!page.success) throw invalidResponse();
      const { items, cursor, has_more: more } = page.data;
      for (const { id, deleted, data } of items) {
        if (deleted) continue;
        // A mapped D1 id must never be silently replaced with a device-local
        // id. A subsequent push/delete would otherwise target the wrong row.
        if (
          !data ||
          typeof data !== 'object' ||
          !('id' in data) ||
          data.id !== id
        ) {
          throw invalidResponse();
        }
        records.push(data as T);
      }
      if (!more) return records;
      if (cursors.has(cursor)) throw invalidResponse();
      cursors.add(cursor);
      query = `?cursor=${encodeURIComponent(cursor)}`;
    }
  }

  async push<T extends { id: string }>(
    entity: Entity,
    items: T[],
  ): Promise<void> {
    const now = new Date().toISOString();
    for (let offset = 0; offset < items.length; offset += MAX_BATCH) {
      const batch = items.slice(offset, offset + MAX_BATCH);
      const result = pushSchema.safeParse(
        await this.request('POST', `${entity}/push`, {
          device_id: this.config.deviceId,
          items: batch.map((data) => ({
            id: data.id,
            data,
            last_modified: now,
          })),
        }),
      );
      if (!result.success) throw invalidResponse();
      const { synced, skipped, synced_ids: ids } = result.data;
      if (skipped > 0) throw conflict();
      // Older Workers acknowledge complete batches without listing row ids.
      if (
        synced !== batch.length ||
        (ids?.length &&
          (ids.length !== batch.length ||
            ids.some((id, index) => id !== batch[index]?.id)))
      ) {
        throw invalidResponse();
      }
    }
  }

  async delete(entity: Entity, id: string): Promise<void> {
    if (!id || id === '.' || id === '..')
      throw new CliUserError('Invalid sync record ID.');
    const result = deleteSchema.safeParse(
      await this.request('DELETE', `${entity}/${encodeURIComponent(id)}`, {
        last_modified: new Date().toISOString(),
      }),
    );
    if (!result.success) throw invalidResponse();
    if (result.data.result === 'rejected') throw conflict();
  }
}
