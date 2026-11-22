/**
 * repository.ts
 * Shared type definitions for repository layer JSON interfaces and the
 * abstract contracts the application layer is allowed to depend on.
 *
 * Domain layer rule (CLAUDE.md): interfaces are defined in the *consuming*
 * layer, not the implementation layer. The handlers / orchestration code in
 * `src/tools/handlers/` are the consumers — these interfaces live here in
 * `src/types/` so the concrete repositories in `src/utils/` formally
 * implement them rather than the handlers being coupled to the
 * implementation.
 */

import type {
  Calendar,
  CalendarEvent,
  Reminder,
  ReminderList,
  ReminderRecurrenceInput,
} from './index.js';

/**
 * Recurrence rule JSON interface as emitted by the `event` CLI
 */
export interface RecurrenceRuleJSON {
  frequency: 'minutely' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval?: number; // Defaults to 1 if not provided
  endDate?: string | null;
  occurrenceCount?: number | null;
  daysOfWeek?: string[] | null; // Full English weekday names
  daysOfMonth?: number[] | null; // 1-31
  monthsOfYear?: number[] | null; // 1-12
}

/**
 * Location trigger JSON interface as emitted by the `event` CLI
 */
export interface LocationTriggerJSON {
  title: string; // Location name/title
  latitude: number;
  longitude: number;
  radius?: number; // Geofence radius in meters, defaults to 100
  proximity: 'enter' | 'leave' | 'none';
}

export interface StructuredLocationJSON {
  title: string;
  latitude?: number | null;
  longitude?: number | null;
  radius?: number | null;
}

export interface AlarmJSON {
  relativeOffset?: number | null;
  absoluteDate?: string | null;
  locationTrigger?: LocationTriggerJSON | null;
  alarmType?: string | null;
}

export interface ParticipantJSON {
  name?: string | null;
  url: string;
  status?: string | null;
  role?: string | null;
  type?: string | null;
  isCurrentUser?: boolean | null;
}

/**
 * JSON interfaces emitted by the `event` CLI
 */

export interface ReminderJSON {
  id: string;
  title: string;
  isCompleted: boolean;
  list: string;
  notes: string | null;
  url: string | null;
  location?: string | null;
  timeZone?: string | null;
  dueDate: string | null;
  startDate?: string | null;
  completionDate?: string | null;
  creationDate?: string | null;
  lastModifiedDate?: string | null;
  externalId?: string | null;
  priority: number;
  alarms?: AlarmJSON[] | null;
  recurrenceRules?: RecurrenceRuleJSON[] | null;
  locationTrigger: LocationTriggerJSON | null;
}

export interface ListJSON {
  id: string;
  title: string;
  color?: string | null;
}

/**
 * One entry of `event calendar calendars --json`.
 *
 * `id` is the EventKit calendar identifier. The MCP surface keys calendars by
 * title everywhere else (create, update, list filtering), so the repository
 * maps `id` to the title and keeps the identifier out of the domain type.
 * Fields after `title` are absent on the sync backends, which store events
 * only and cannot describe a calendar catalog.
 */
export interface CalendarJSON {
  id: string;
  title: string;
  source?: string | null;
  sourceType?: string | null;
  allowsContentModifications?: boolean | null;
  isImmutable?: boolean | null;
  color?: string | null;
}

export interface EventJSON {
  id: string;
  title: string;
  calendar: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  location: string | null;
  structuredLocation?: StructuredLocationJSON | null;
  url: string | null;
  isAllDay: boolean;
  timeZone?: string | null;
  dateFormatVersion?: number | null;
  availability?: string | null;
  alarms?: AlarmJSON[] | null;
  recurrenceRules?: RecurrenceRuleJSON[] | null;
  organizer?: ParticipantJSON | null;
  attendees?: ParticipantJSON[] | null;
  status?: string | null;
  isDetached?: boolean | null;
  occurrenceDate?: string | null;
  creationDate?: string | null;
  lastModifiedDate?: string | null;
  externalId?: string | null;
}

/**
 * Data interfaces for repository methods
 */

/**
 * Location-based alarm input accepted by `event reminders create|update`
 * via `--location/--latitude/--longitude/--radius/--proximity`.
 */
export interface LocationTriggerInput {
  title: string;
  latitude: number;
  longitude: number;
  radius?: number; // meters; the CLI defaults to 100
  proximity?: 'enter' | 'leave'; // the CLI defaults to 'enter'
}

/** Fields accepted by `event reminders create`. */
export interface CreateReminderData {
  title: string;
  list?: string;
  notes?: string;
  url?: string;
  dueDate?: string;
  priority?: number;
  recurrence?: ReminderRecurrenceInput;
  locationTrigger?: LocationTriggerInput;
}

/** Fields accepted by `event reminders update`. */
export interface UpdateReminderData {
  id: string;
  newTitle?: string;
  notes?: string;
  url?: string;
  isCompleted?: boolean;
  startDate?: string;
  dueDate?: string;
  priority?: number;
  recurrence?: ReminderRecurrenceInput;
  clearRecurrence?: boolean;
  locationTrigger?: LocationTriggerInput;
  clearLocationTrigger?: boolean;
}

/**
 * Fields accepted by `event calendar create`. All-day events are inferred
 * from the date format (bare `YYYY-MM-DD` without a time component).
 */
export interface CreateEventData {
  title: string;
  startDate: string;
  endDate: string;
  calendar?: string;
  notes?: string;
  location?: string;
  timeZone?: string;
  url?: string;
  alarms?: number[];
  availability?: 'busy' | 'free' | 'tentative' | 'unavailable';
}

/** Fields accepted by `event calendar update`. */
export interface UpdateEventData {
  id: string;
  title?: string;
  startDate?: string;
  endDate?: string;
  notes?: string;
  location?: string;
  timeZone?: string;
  url?: string;
  clearURL?: boolean;
  alarms?: number[];
  addAlarms?: number[];
  clearAlarms?: boolean;
  availability?: 'busy' | 'free' | 'tentative' | 'unavailable';
}

/**
 * Reminder repository contract. Implementations are responsible for talking
 * to the underlying EventKit data store (today: via the Swift CLI). The
 * application layer depends only on this interface.
 */
export interface IReminderRepository {
  findReminderById(id: string): Promise<Reminder>;
  findReminders(filters?: {
    list?: string;
    showCompleted?: boolean;
    search?: string;
    dueWithin?: string;
    priority?: 'high' | 'medium' | 'low' | 'none';
    recurring?: boolean;
    locationBased?: boolean;
    tags?: string[];
    startDate?: string;
    endDate?: string;
  }): Promise<Reminder[]>;
  findAllLists(): Promise<ReminderList[]>;
  createReminder(data: CreateReminderData): Promise<ReminderJSON>;
  updateReminder(data: UpdateReminderData): Promise<ReminderJSON>;
  deleteReminder(id: string): Promise<void>;
  createReminderList(name: string): Promise<ReminderList>;
  updateReminderList(
    currentName: string,
    newName: string,
  ): Promise<ReminderList>;
  deleteReminderList(name: string): Promise<void>;
}

/**
 * Calendar repository contract. Mirrors `IReminderRepository` for EventKit
 * calendar/event operations.
 */
export interface ICalendarRepository {
  findEventById(id: string): Promise<CalendarEvent>;
  findEvents(filters?: {
    startDate?: string;
    endDate?: string;
    calendarName?: string;
    search?: string;
    availability?: string;
  }): Promise<CalendarEvent[]>;
  findAllCalendars(): Promise<Calendar[]>;
  findCalendars(filters?: {
    startDate?: string;
    endDate?: string;
  }): Promise<Calendar[]>;
  createEvent(data: CreateEventData): Promise<EventJSON>;
  updateEvent(data: UpdateEventData): Promise<EventJSON>;
  deleteEvent(id: string, span?: 'this-event' | 'future-events'): Promise<void>;
  /**
   * Invites addresses to an existing event. Routed through Calendar.app
   * scripting rather than the `event` CLI, because EventKit exposes attendees
   * read-only and therefore cannot write them at all.
   */
  addAttendees(
    id: string,
    emails: string[],
  ): Promise<{ event: CalendarEvent; updated: number }>;
  /**
   * Excepts one occurrence of a recurring series. Routed over CalDAV because
   * every occurrence shares an EventKit identifier, so the CLI can only ever
   * except the series start.
   */
  exceptOccurrence(
    id: string,
    occurrenceDate: string,
  ): Promise<{ event: CalendarEvent; excepted: string }>;
}
