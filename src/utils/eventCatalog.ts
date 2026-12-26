import { executeEventCliJson } from './eventCli.js';

/** EventKit may briefly return no sources on cold start. Only retry empty
 * catalog reads, once; errors, writes, and date-scoped reads do not retry. */
export async function readEventCatalog<T>(args: string[]): Promise<T[]> {
  const records = await executeEventCliJson<T[]>(args);
  return records.length === 0 ? executeEventCliJson<T[]>(args) : records;
}
