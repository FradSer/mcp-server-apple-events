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

// Swift interprets unversioned wall times in the sync host's time zone.
function syncZone(event: EventJSON) {
  return event.dateFormatVersion === 1 && event.timeZone
    ? event.timeZone
    : localZone();
}
function mapSyncedEvent(event: EventJSON) {
  return mapEvent(
    event.isAllDay ? event : { ...event, timeZone: syncZone(event) },
  );
}

function allDayRange(start: string, end: string) {
  if (day.test(start) !== day.test(end))
    throw new CliUserError(
      'Start and end must both be timed or both date-only.',
    );
  return day.test(start);
}

function validateDates(event: EventJSON) {
  const zone = syncZone(event);
  const start = instant(event.startDate, zone);
  const end = instant(event.endDate, zone);
  if (
    event.isAllDay !== day.test(event.startDate) ||
    event.isAllDay !== day.test(event.endDate) ||
    (event.isAllDay && event.timeZone != null) ||
    start > end ||
    (!event.isAllDay && start === end)
  ) {
    throw new CliUserError(
      'Use matching date formats, a later end, and a time zone only for timed events.',
    );
  }
}

function overlaps(
  row: EventJSON,
  start: number,
  end: number,
  window: { startDate: string; endDate: string },
) {
  const zone = syncZone(row);
  try {
    // The Swift exporter stores the final occupied date for all-day events.
    const finish = instant(row.endDate, zone);
    return (
      (row.isAllDay ? finish >= start : finish > start) &&
      instant(row.startDate, zone) < end
    );
  } catch (error) {
    if (!(error instanceof CliUserError)) throw error;
    // Read ambiguous local times using the stored date, without inventing an instant.
    return (
      row.endDate.slice(0, 10) >= window.startDate &&
      row.startDate.slice(0, 10) < window.endDate
    );
  }
}

function alarms(
  existing: AlarmJSON[] | null | undefined,
  data: Pick<UpdateEventData, 'alarms' | 'addAlarms' | 'clearAlarms'>,
) {
  // A missing list preserves local alarms in EventKit. An empty list removes them.
  if (data.clearAlarms) return [];
  if (!data.alarms && !data.addAlarms) return existing;
  if (
    data.addAlarms &&
    existing?.some(
      (a) =>
        a.absoluteDate != null ||
        a.locationTrigger != null ||
        (a.alarmType != null && a.alarmType !== 'display') ||
        a.relativeOffset == null ||
        a.relativeOffset > 0 ||
        !Number.isSafeInteger(a.relativeOffset / 60),
    )
  ) {
    throw new NotSupportedInThisModeError(
      'Appending to alarms that cannot sync as display minutes',
    );
  }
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
    return mapSyncedEvent(await this.load(id));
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
      if (!overlaps(row, start, end, window)) continue;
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
          dateFormatVersion,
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
          dateFormatVersion,
          availability,
          notes: '[Encrypted data unavailable]',
          location: null,
          url: null,
        };
      }
      const event = mapSyncedEvent(visible);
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
    const isAllDay = allDayRange(data.startDate, data.endDate);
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
    const isAllDay = allDayRange(
      data.startDate ?? existing.startDate,
      data.endDate ?? existing.endDate,
    );
    const timeZone = data.timeZone ?? (isAllDay ? null : existing.timeZone);
    const oldZone = syncZone(existing);
    // Legacy records can carry a zone that did not define their wall times.
    // Only an explicit zone change should convert untouched endpoints.
    const zone = data.timeZone ?? oldZone;
    const updateTime = (value: string | undefined, prior: string) => {
      if (isAllDay) return value ?? prior;
      if (value) return inZone(value, zone, zone);
      return oldZone === zone ? prior : inZone(prior, oldZone, zone);
    };
    if (
      existing.dateFormatVersion !== 1 &&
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
