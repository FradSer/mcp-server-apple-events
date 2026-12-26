import { randomUUID } from 'node:crypto';
import type { Calendar, CalendarEvent } from '../types/index.js';
import type {
  AlarmJSON,
  CreateEventData,
  EventJSON,
  ICalendarRepository,
  UpdateEventData,
} from '../types/repository.js';
import { mapEvent, resolveReadDateRange } from './calendarRepository.js';
import type { D1SyncClient } from './d1SyncClient.js';
import { CliUserError } from './errorHandling.js';
import { toEventDateISO } from './eventDateTime.js';
import type { EventEncryption } from './eventEncryption.js';
import { NotSupportedInThisModeError } from './networkConfig.js';
import { parseReminderDueDate } from './reminderDateParser.js';

type Filters = NonNullable<Parameters<ICalendarRepository['findEvents']>[0]>;
const entity = 'calendar_events';
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const day = /^\d{4}-\d{2}-\d{2}$/;

function instant(value: string, zone: string): number {
  const iso = toEventDateISO(value, zone);
  const ms = day.test(value)
    ? parseReminderDueDate(value)?.getTime()
    : iso && Date.parse(iso);
  if (typeof ms !== 'number' || !Number.isFinite(ms))
    throw new CliUserError('Invalid or ambiguous calendar date or time zone.');
  return ms;
}

function inZone(value: string, from: string, to: string): string {
  const ms = instant(value, from);
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: to,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const local = formatter.format(ms);
  // The Swift wire format carries wall time and zone separately. A repeated
  // hour or fractional timestamp cannot always round-trip without loss.
  if (instant(local, to) !== ms)
    throw new CliUserError(
      'Event time cannot be represented exactly in this time zone.',
    );
  return local;
}

function validateDates(event: EventJSON) {
  const zone = event.timeZone ?? localZone();
  if (
    event.isAllDay !== day.test(event.startDate) ||
    event.isAllDay !== day.test(event.endDate) ||
    (event.isAllDay && event.timeZone != null) ||
    instant(event.startDate, zone) >= instant(event.endDate, zone)
  ) {
    throw new CliUserError(
      'Use matching date formats, a later end, and a time zone only for timed events.',
    );
  }
}

function alarms(
  existing: AlarmJSON[] | null | undefined,
  data: Pick<UpdateEventData, 'alarms' | 'addAlarms' | 'clearAlarms'>,
) {
  if (data.clearAlarms) return null;
  if (!data.alarms && !data.addAlarms) return existing;
  const result: AlarmJSON[] = data.alarms ? [] : [...(existing ?? [])];
  for (const minutes of data.alarms ?? data.addAlarms ?? []) {
    const relativeOffset = minutes === 0 ? 0 : -minutes * 60;
    if (!result.some((a) => a.relativeOffset === relativeOffset))
      result.push({ relativeOffset });
  }
  return result;
}

export class HttpCalendarRepository implements ICalendarRepository {
  constructor(
    private readonly client: D1SyncClient,
    private readonly encryption: EventEncryption,
  ) {}

  private async load(id: string) {
    const matches = (await this.client.pullAll<EventJSON>(entity)).filter(
      (row) => row.id === id,
    );
    const [row] = matches;
    if (!row || matches.length !== 1)
      throw new CliUserError('Calendar event not found or ambiguous.');
    return this.encryption.decryptEvent(row);
  }

  async findEventById(id: string): Promise<CalendarEvent> {
    return mapEvent(await this.load(id));
  }

  async findEvents(filters: Filters = {}): Promise<CalendarEvent[]> {
    const window = resolveReadDateRange(filters);
    const start = instant(window.startDate, localZone());
    const end = instant(window.endDate, localZone());
    const needle = filters.search?.toLowerCase();
    const events: CalendarEvent[] = [];
    for (const row of await this.client.pullAll<EventJSON>(entity)) {
      if (filters.calendarName && filters.calendarName !== row.calendar)
        continue;
      const zone =
        row.dateFormatVersion === 1 && row.timeZone
          ? row.timeZone
          : localZone();
      if (
        instant(row.endDate, zone) <= start ||
        instant(row.startDate, zone) >= end
      )
        continue;
      let visible: EventJSON;
      try {
        visible = this.encryption.decryptEvent(row);
      } catch {
        // Only return allowlisted plaintext metadata for unreadable rows.
        const {
          id,
          title,
          calendar,
          startDate,
          endDate,
          isAllDay,
          timeZone,
          availability,
        } = row;
        visible = {
          id,
          title,
          calendar,
          startDate,
          endDate,
          isAllDay,
          timeZone,
          availability,
          notes: '[Encrypted data unavailable]',
          location: null,
          url: null,
        };
      }
      const event = mapEvent(visible);
      if (filters.availability && event.availability !== filters.availability)
        continue;
      if (
        needle &&
        ![event.title, event.notes, event.location].some((s) =>
          s?.toLowerCase().includes(needle),
        )
      )
        continue;
      events.push(event);
    }
    return events;
  }

  async findAllCalendars(): Promise<Calendar[]> {
    const rows = await this.client.pullAll<EventJSON>(entity);
    return [...new Set(rows.map((r) => r.calendar))]
      .sort()
      .map((title) => ({ title, id: title }));
  }

  async findCalendars(
    filters: Pick<Filters, 'startDate' | 'endDate'> = {},
  ): Promise<Calendar[]> {
    if (!filters.startDate && !filters.endDate) return this.findAllCalendars();
    const counts = new Map<string, number>();
    for (const event of await this.findEvents(filters))
      counts.set(event.calendar, (counts.get(event.calendar) ?? 0) + 1);
    return [...counts.keys()]
      .sort()
      .map((title) => ({ title, id: title, eventCount: counts.get(title) }));
  }

  private async save(event: EventJSON) {
    validateDates(event);
    await this.client.push(entity, [this.encryption.encryptEvent(event)]);
    return event;
  }

  async createEvent(data: CreateEventData) {
    const now = new Date().toISOString();
    const isAllDay = day.test(data.startDate);
    const timeZone = data.timeZone ?? (isAllDay ? null : localZone());
    return this.save({
      id: randomUUID().toUpperCase(),
      title: data.title,
      calendar: data.calendar ?? 'Calendar',
      startDate: isAllDay
        ? data.startDate
        : inZone(
            data.startDate,
            timeZone ?? localZone(),
            timeZone ?? localZone(),
          ),
      endDate: isAllDay
        ? data.endDate
        : inZone(
            data.endDate,
            timeZone ?? localZone(),
            timeZone ?? localZone(),
          ),
      timeZone,
      isAllDay,
      dateFormatVersion: 1,
      creationDate: now,
      lastModifiedDate: now,
      notes: data.notes ?? null,
      location: data.location ?? null,
      url: data.url ?? null,
      availability: data.availability ?? null,
      alarms: alarms(null, data),
    });
  }

  async updateEvent(data: UpdateEventData) {
    const existing = await this.load(data.id);
    const isAllDay = data.startDate
      ? day.test(data.startDate)
      : existing.isAllDay;
    const timeZone = data.timeZone ?? (isAllDay ? null : existing.timeZone);
    const zone = timeZone ?? localZone();
    const oldZone =
      existing.dateFormatVersion === 1
        ? (existing.timeZone ?? localZone())
        : localZone();
    const updateTime = (value: string | undefined, prior: string) => {
      if (isAllDay) return value ?? prior;
      if (value) return inZone(value, zone, zone);
      return oldZone === zone ? prior : inZone(prior, oldZone, zone);
    };
    if (
      !existing.dateFormatVersion &&
      (data.startDate || data.endDate || data.timeZone)
    )
      throw new NotSupportedInThisModeError('Changing times on legacy events');
    return this.save({
      ...existing,
      title: data.title ?? existing.title,
      notes: data.notes ?? existing.notes,
      location: data.location ?? existing.location,
      url: data.clearURL ? null : (data.url ?? existing.url),
      availability: data.availability ?? existing.availability,
      startDate: updateTime(data.startDate, existing.startDate),
      endDate: updateTime(data.endDate, existing.endDate),
      isAllDay,
      timeZone,
      alarms: alarms(existing.alarms, data),
      lastModifiedDate: new Date().toISOString(),
    });
  }

  async deleteEvent(id: string, span?: 'this-event' | 'future-events') {
    if (span === 'future-events')
      throw new NotSupportedInThisModeError('Deleting future occurrences');
    const event = await this.load(id);
    if (event.recurrenceRules?.length)
      throw new NotSupportedInThisModeError('Deleting a recurring event');
    await this.client.delete(entity, id);
  }

  async addAttendees(_id: string, _emails: string[]): Promise<never> {
    throw new NotSupportedInThisModeError('Inviting attendees');
  }

  async exceptOccurrence(_id: string, _occurrenceDate: string): Promise<never> {
    throw new NotSupportedInThisModeError('Editing a single occurrence');
  }
}
