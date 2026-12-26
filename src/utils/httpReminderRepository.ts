import { randomUUID } from 'node:crypto';
import type { Reminder, ReminderList } from '../types/index.js';
import type {
  CreateReminderData,
  IReminderRepository,
  ListJSON,
  ReminderJSON,
  UpdateReminderData,
} from '../types/repository.js';
import {
  RequiredListNameSchema,
  SafeDateSchema,
} from '../validation/schemas.js';
import type { D1SyncClient } from './d1SyncClient.js';
import {
  applyReminderFilters,
  dueDateForDayFilter,
  prefilterReminderJsons,
  type ReminderFilters,
} from './dateFiltering.js';
import { CliUserError } from './errorHandling.js';
import { toEventDateISO } from './eventDateTime.js';
import type { EventEncryption } from './eventEncryption.js';
import { NotSupportedInThisModeError } from './networkConfig.js';
import { parseReminderDueDate } from './reminderDateParser.js';
import {
  mapList,
  ReminderRepository,
  resolveReadDateWindow,
  toCliDate,
} from './reminderRepository.js';

// These Swift Codable fields are absent from the CLI's presentation types.
type SyncReminder = ReminderJSON & { isFlagged?: boolean };
type SyncList = ListJSON & { isImmutable?: boolean };

function unique<T>(matches: T[], kind: string): T {
  if (matches.length > 1)
    throw new CliUserError(`Ambiguous ${kind}. Refresh the synced records.`);
  const [match] = matches;
  if (!match) throw new CliUserError(`${kind} not found.`);
  return match;
}

function validateDate(value?: string) {
  if (value === undefined) return;
  // A wall clock can be valid in the reminder's zone but skipped on the host.
  // Check the calendar fields here and resolve the clock only in writeDate.
  const year = Number(value.slice(0, 4));
  if (!SafeDateSchema.safeParse(value).success || year < 1900 || year > 2100) {
    throw new CliUserError('Invalid reminder date.');
  }
}

// Swift stores a wall clock and its zone separately. An offset-bearing edit
// must retain its instant even when the server and reminder zones differ.
function writeDate(value?: string, timeZone?: string | null) {
  validateDate(value);
  if (!value || value.length === 10) return value;
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const absolute = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
  if (absolute) {
    const instant = parseReminderDueDate(value);
    if (!instant) throw new CliUserError('Invalid reminder date.');
    let wall: string;
    try {
      wall = new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).format(instant);
    } catch {
      throw new CliUserError('Invalid reminder time zone.');
    }
    validateDate(wall);
    if (toEventDateISO(wall, zone) === instant.toISOString()) return wall;
  } else {
    const wall = toCliDate(value);
    if (toEventDateISO(wall, zone)) return wall;
  }
  throw new CliUserError(
    'Reminder time cannot be represented exactly in this time zone.',
  );
}

const writable = ['notes', 'url', 'dueDate', 'priority'];

function checkFields(input: object, supported: string[]) {
  const fields = Object.entries(input).filter(
    ([, value]) => value !== undefined,
  );
  if (fields.some(([field]) => !supported.includes(field))) {
    throw new NotSupportedInThisModeError('The requested reminder field');
  }
  if (!fields.some(([field]) => field !== 'id')) {
    throw new CliUserError('No reminder changes supplied.');
  }
}

function listKey(name: string) {
  if (!RequiredListNameSchema.safeParse(name).success || !name.trim()) {
    throw new CliUserError('Invalid reminder list name.');
  }
  return name.trim().normalize('NFC').toLowerCase();
}

export class HttpReminderRepository implements IReminderRepository {
  constructor(
    private readonly client: D1SyncClient,
    private readonly encryption: EventEncryption,
  ) {}

  private decrypt(record: SyncReminder, batch = false): SyncReminder {
    try {
      return this.encryption.decryptReminder(record);
    } catch {
      if (!batch)
        throw new CliUserError(
          'Cannot decrypt this reminder. Check the encryption key.',
        );
      // Never expose a damaged carrier, legacy plaintext fields or arbitrary
      // extra payload keys. Only the public summary survives a batch failure.
      const {
        id,
        title,
        list,
        isCompleted,
        priority,
        dueDate,
        startDate,
        completionDate,
        creationDate,
        lastModifiedDate,
        timeZone,
      } = record;
      return {
        id,
        title,
        list,
        isCompleted,
        priority,
        dueDate,
        startDate,
        completionDate,
        creationDate,
        lastModifiedDate,
        timeZone,
        notes: '[Encrypted data unavailable]',
        url: null,
        locationTrigger: null,
      };
    }
  }

  private async existing(id: string): Promise<SyncReminder> {
    const records = await this.client.pullAll<SyncReminder>('reminders');
    return this.decrypt(
      unique(
        records.filter((r) => r.id === id),
        'Reminder',
      ),
    );
  }

  async findReminderById(id: string): Promise<Reminder> {
    return ReminderRepository.mapReminder(await this.existing(id));
  }

  async findReminders(filters: ReminderFilters = {}): Promise<Reminder[]> {
    validateDate(filters.startDate);
    validateDate(filters.endDate);
    const window = resolveReadDateWindow(filters);
    const start = parseReminderDueDate(window.startDate);
    const end = parseReminderDueDate(window.endDate);
    if (start && end && end < start)
      throw new CliUserError('Invalid reminder date window.');
    const records = await this.client.pullAll<SyncReminder>('reminders');
    const visible = records.filter((record) => {
      if (!filters.showCompleted && record.isCompleted) return false;
      if (filters.list && record.list !== filters.list) return false;
      if (!start || !end) return true;
      const due = record.dueDate;
      if (!due || !SafeDateSchema.safeParse(due).success) return false;
      const date = dueDateForDayFilter(due, record.timeZone);
      return date && date >= start && date < end;
    });
    // Both recurrence and geofence metadata can live inside encrypted notes.
    const plain = visible.map((record) => this.decrypt(record, true));
    const projected = prefilterReminderJsons(plain, filters).map(
      ReminderRepository.mapReminder,
    );
    return applyReminderFilters(projected, {
      search: filters.search,
      dueWithin: filters.dueWithin,
      tags: filters.tags,
    });
  }

  private async save(plain: SyncReminder): Promise<ReminderJSON> {
    let sealed: ReminderJSON;
    try {
      sealed = this.encryption.encryptReminder(plain);
      if (
        sealed.id !== plain.id ||
        (plain.notes != null && sealed.notes === plain.notes) ||
        sealed.url != null ||
        sealed.location != null ||
        sealed.locationTrigger != null ||
        sealed.alarms != null ||
        sealed.recurrenceRules != null
      ) {
        throw new Error();
      }
    } catch {
      throw new CliUserError(
        'Cannot encrypt the reminder. No changes were sent.',
      );
    }
    await this.client.push('reminders', [sealed]);
    return plain;
  }

  async createReminder(data: CreateReminderData): Promise<ReminderJSON> {
    checkFields(data, [...writable, 'title', 'list']);
    const dueDate = writeDate(data.dueDate) ?? null;
    const list =
      data.list === undefined
        ? 'Reminders'
        : (await this.resolveList(data.list)).title;
    const now = new Date().toISOString();
    return this.save({
      id: randomUUID(),
      title: data.title,
      isCompleted: false,
      isFlagged: false,
      list,
      notes: data.notes ?? null,
      url: data.url ?? null,
      location: null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dueDate,
      startDate: null,
      completionDate: null,
      creationDate: now,
      lastModifiedDate: now,
      externalId: null,
      priority: data.priority ?? 0,
      alarms: null,
      recurrenceRules: null,
      locationTrigger: null,
    });
  }

  async updateReminder(data: UpdateReminderData): Promise<ReminderJSON> {
    checkFields(data, [
      ...writable,
      'id',
      'newTitle',
      'isCompleted',
      'startDate',
    ]);
    const record = await this.existing(data.id);
    const due = writeDate(data.dueDate, record.timeZone);
    const start = writeDate(data.startDate, record.timeZone);
    const now = new Date().toISOString();
    const isCompleted = data.isCompleted ?? record.isCompleted;
    // Re-seal the original DTO. The UI projection drops sync-only fields.
    return this.save({
      ...record,
      title: data.newTitle ?? record.title,
      isCompleted,
      notes: data.notes ?? record.notes,
      url: data.url ?? record.url,
      startDate: start ?? record.startDate,
      dueDate: due ?? record.dueDate,
      priority: data.priority ?? record.priority,
      lastModifiedDate: now,
      completionDate: isCompleted ? (record.completionDate ?? now) : null,
    });
  }

  async deleteReminder(id: string): Promise<void> {
    await this.existing(id);
    await this.client.delete('reminders', id);
  }

  async findAllLists(): Promise<ReminderList[]> {
    return (await this.client.pullAll<SyncList>('reminder_lists')).map(mapList);
  }

  private async resolveList(name: string, newName?: string): Promise<SyncList> {
    const key = listKey(name);
    const lists = await this.client.pullAll<SyncList>('reminder_lists');
    const match = unique(
      lists.filter((list) => listKey(list.title) === key),
      'Reminder list',
    );
    unique(
      lists.filter((list) => list.id === match.id),
      'Reminder list identifier',
    );
    if (match.title !== name)
      throw new CliUserError('Use the exact reminder list name.');
    if (match.isImmutable)
      throw new CliUserError('This reminder list is immutable.');
    checkFields(match, ['id', 'title', 'color', 'isImmutable']);
    if (newName !== undefined) this.checkNewName(lists, newName);
    return match;
  }

  private checkNewName(lists: SyncList[], title: string) {
    const key = listKey(title);
    if (lists.some((list) => listKey(list.title) === key)) {
      throw new CliUserError('A reminder list with this name already exists.');
    }
  }

  async createReminderList(title: string): Promise<ReminderList> {
    this.checkNewName(
      await this.client.pullAll<SyncList>('reminder_lists'),
      title,
    );
    const list = { id: randomUUID(), title, color: null, isImmutable: false };
    await this.client.push('reminder_lists', [list]);
    return mapList(list);
  }

  private async emptyList(name: string, newName?: string) {
    const list = await this.resolveList(name, newName);
    // D1 links by title and has no atomic rename/cascade across these entities.
    const records = await this.client.pullAll<SyncReminder>('reminders');
    const key = listKey(name);
    if (records.some((record) => listKey(record.list) === key)) {
      throw new NotSupportedInThisModeError(
        'Renaming or deleting a nonempty list',
      );
    }
    return list;
  }

  async updateReminderList(
    currentName: string,
    newName: string,
  ): Promise<ReminderList> {
    const list = await this.emptyList(currentName, newName);
    const updated = { ...list, title: newName };
    await this.client.push('reminder_lists', [updated]);
    return mapList(updated);
  }

  async deleteReminderList(name: string): Promise<void> {
    const list = await this.emptyList(name);
    await this.client.delete('reminder_lists', list.id);
  }
}
