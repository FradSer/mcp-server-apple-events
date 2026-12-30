/**
 * tools/definitions.ts
 * MCP tool definitions for the Apple Reminders / Calendar server.
 *
 * The schema is the cross-action property union for each tool; the per-action
 * validator (src/validation/schemas.ts) narrows the accepted fields.
 */

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  CALENDAR_ACTIONS,
  DUE_WITHIN_OPTIONS,
  LIST_ACTIONS,
  REMINDER_ACTIONS,
} from '../types/index.js';

export const TOOLS: Tool[] = [
  {
    name: 'reminders_tasks',
    description:
      'Manages reminder tasks. Supports reading, creating, updating, and deleting reminders. Repeat rules can be created, replaced, or cleared. A timed reminder does not notify unless `alarms` is set; pass alarms: [0] (at the due time) whenever the user expects a notification. Reminders can be moved between lists. EventKit does not expose Reminders sections. Location-based alarms can be set or cleared independently of time alarms.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: REMINDER_ACTIONS,
          description: 'The operation to perform.',
        },
        // ID-based operations
        id: {
          type: 'string',
          description:
            'The unique identifier of the reminder (REQUIRED for update, delete; optional for read to get single reminder).',
        },
        // Creation/Update properties
        title: {
          type: 'string',
          description:
            'The title of the reminder (REQUIRED for create, optional for update).',
        },
        dueDate: {
          type: 'string',
          description:
            "Due date. Use 'YYYY-MM-DD' (no time) for an all-day reminder, which Reminders.app shows as a day without a time. For a specific time use 'YYYY-MM-DD HH:mm:ss' (local time without timezone, e.g., '2025-11-04 18:00:00'). Also supports 'YYYY-MM-DDTHH:mm:ss' or ISO 8601 with timezone (e.g., '2025-10-30T04:00:00Z'). When no timezone is specified, the time is interpreted as local time.",
        },
        note: {
          type: 'string',
          description: 'Additional notes for the reminder.',
        },
        url: {
          type: 'string',
          description:
            'A URL to associate with the reminder. This sets the EventKit URL field, which Reminders.app does not show in the note; it is visible to EventKit clients and to the Shortcut the CLI can invoke.',
          format: 'uri',
        },
        completed: {
          type: 'boolean',
          description:
            'Mark the reminder as completed/uncompleted (update only).',
        },
        locationTrigger: {
          type: 'object',
          description:
            "Location-based alarm (create/update). Reminders.app shows this as the reminder's Location and alerts when arriving at or leaving the place. Coordinates are required; street addresses are not geocoded. On update, replaces any existing location alarm.",
          properties: {
            title: {
              type: 'string',
              description:
                'Place name or address shown in Reminders.app (e.g., "Home" or "North Library").',
            },
            latitude: {
              type: 'number',
              minimum: -90,
              maximum: 90,
              description: 'Latitude in decimal degrees.',
            },
            longitude: {
              type: 'number',
              minimum: -180,
              maximum: 180,
              description: 'Longitude in decimal degrees.',
            },
            radius: {
              type: 'number',
              exclusiveMinimum: 0,
              maximum: 100000,
              description: 'Geofence radius in meters (default 100).',
            },
            proximity: {
              type: 'string',
              enum: ['enter', 'leave'],
              description:
                "Alert when arriving ('enter', default) or leaving ('leave').",
            },
          },
          required: ['title', 'latitude', 'longitude'],
          additionalProperties: false,
        },
        clearLocationTrigger: {
          type: 'boolean',
          description:
            'Update only. Remove all location-based alarms from the reminder. Cannot be combined with locationTrigger.',
        },
        priority: {
          type: 'integer',
          enum: [0, 1, 5, 9],
          description:
            'Priority level: 0=none, 1=high, 5=medium, 9=low (for create/update).',
        },
        targetList: {
          type: 'string',
          description:
            'List name for create. On update, moves the reminder to this list. A move may give the reminder a new ID on some systems, so use the returned id afterwards.',
        },
        recurrence: {
          type: 'object',
          description:
            'Replace the repeat rule on create/update. A due date is required: supply dueDate on create; update can use the existing due date. Omit this object to preserve the rule. Supports one rule, with the same constraints as the event CLI.',
          properties: {
            frequency: {
              type: 'string',
              pattern:
                '^(?:[dD][aA][iI][lL][yY]|[wW][eE][eE][kK][lL][yY]|[mM][oO][nN][tT][hH][lL][yY]|[yY][eE][aA][rR][lL][yY])$',
              description:
                'Repeat frequency: daily, weekly, monthly, or yearly (case-insensitive; normalized to lowercase).',
            },
            interval: {
              type: 'integer',
              minimum: 1,
              description: 'Repeat every N periods. Defaults to 1.',
            },
            endDate: {
              type: 'string',
              description:
                'Inclusive final day, YYYY-MM-DD. Mutually exclusive with occurrenceCount.',
            },
            occurrenceCount: {
              type: 'integer',
              minimum: 1,
              description:
                'Stop after N occurrences. Mutually exclusive with endDate.',
            },
            daysOfWeek: {
              type: 'array',
              minItems: 1,
              items: {
                anyOf: [
                  { type: 'string' },
                  { type: 'integer', minimum: 1, maximum: 7 },
                ],
              },
              description:
                'Weekdays for weekly/monthly/yearly rules. Use English names, three-letter abbreviations (case-insensitive), or 1-7 (Sunday=1).',
            },
            daysOfMonth: {
              type: 'array',
              minItems: 1,
              items: { type: 'integer', minimum: 1, maximum: 31 },
              description: 'Days 1-31, for monthly rules only.',
            },
            monthsOfYear: {
              type: 'array',
              minItems: 1,
              items: { type: 'integer', minimum: 1, maximum: 12 },
              description: 'Months 1-12, for yearly rules only.',
            },
          },
          required: ['frequency'],
        },
        clearRecurrence: {
          type: 'boolean',
          description:
            'Remove the repeat rule (update only). Cannot be true when recurrence is supplied.',
        },
        alarms: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description:
            'Notification times, in minutes before the due date; [0] notifies at the due time. Without alarms a timed reminder does not notify. Needs a due date with a time. Create sets these alarms; update replaces all time-based alarms. On update, use an empty array or clearAlarms=true to remove them. Location alarms are not changed.',
        },
        addAlarms: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description:
            'Update only. Append these minutes-before-due alarms without removing existing alarms. Needs a due date with a time.',
        },
        clearAlarms: {
          type: 'boolean',
          description:
            'Update only. Remove all time-based alarms; location alarms are not changed.',
        },
        // Read filters
        filterList: {
          type: 'string',
          description: 'Filter reminders by a specific list name.',
        },
        showCompleted: {
          type: 'boolean',
          description: 'Include completed reminders in the results.',
          default: false,
        },
        search: {
          type: 'string',
          description:
            'A search term to filter reminders by title or notes (applied in TS after fetch).',
        },
        dueWithin: {
          type: 'string',
          enum: DUE_WITHIN_OPTIONS,
          description:
            'Filter reminders by a due date range (applied in TS after fetch).',
        },
        startDate: {
          type: 'string',
          description:
            "Start date. When action='update': sets the reminder's start date (the CLI cannot set it at create time) — 'YYYY-MM-DD' (no time) keeps it all-day, 'YYYY-MM-DD HH:mm:ss' or ISO 8601 set a time. When action='read': start of the due-date window, passed to the CLI as `--start` (start day inclusive). For read, only the date part is used — any time/zone component is truncated to the date prefix, so a window is resolved at day granularity. If only one of startDate/endDate is supplied for read, the other is filled in as a 14-day window.",
        },
        endDate: {
          type: 'string',
          description:
            "End of the due-date window (READ-only, action='read'). Passed to the CLI as `--end`; the end day is exclusive. Only the date part is used — any time/zone component is truncated to the date prefix (day granularity). If only one of startDate/endDate is supplied, the other is filled in as a 14-day window.",
        },
        filterPriority: {
          type: 'string',
          enum: ['high', 'medium', 'low', 'none'],
          description: 'Filter reminders by priority level.',
        },
        filterRecurring: {
          type: 'boolean',
          description: 'Filter to only show recurring reminders when true.',
        },
        filterLocationBased: {
          type: 'boolean',
          description:
            'Filter to only show location-based reminders when true.',
        },
        // Tag filtering
        filterTags: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Filter reminders by tags (must have ALL specified tags). Example: ["work", "urgent"]',
        },
        // Tag properties for create/update
        tags: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Tags to set on the reminder (for create). Replaces any existing tags. Example: ["work", "urgent"]',
        },
        addTags: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Tags to add to the reminder (for update). Merges with existing tags. Example: ["followup"]',
        },
        removeTags: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Tags to remove from the reminder (for update). Example: ["urgent"]',
        },
        // Subtask properties for create
        subtasks: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Initial subtasks to create with the reminder (for create action). Provide an array of subtask titles. Example: ["Buy milk", "Get eggs", "Pick up bread"]',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'reminders_lists',
    description:
      'Manages reminder lists. Supports reading, creating, updating, and deleting reminder lists.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: LIST_ACTIONS,
          description: 'The operation to perform on a list.',
        },
        name: {
          type: 'string',
          description:
            'The current name of the list (for update, delete) or the name of the new list (for create).',
        },
        newName: {
          type: 'string',
          description: 'The new name for the list (for update).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'calendar_events',
    description:
      'Manages calendar events (time blocks). Supports reading, creating, updating, and deleting events. Event URLs, alarms, and scheduling availability can be written. Structured locations, all-day toggles, and recurrence rules remain read-only. All-day events are inferred from the date format ("YYYY-MM-DD" without a time component). On reads, startDate and endDate are wall-clock values in the event timeZone. Timed events also include startDateISO and endDateISO as UTC timestamps when the source zone resolves unambiguously; use those fields to schedule or compare events. All-day events do not include ISO timestamps.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: CALENDAR_ACTIONS,
          description: 'The operation to perform.',
        },
        // ID-based operations
        id: {
          type: 'string',
          description:
            'The unique identifier of the event (REQUIRED for update, delete; optional for read to get single event). A read by id resolves the event directly through EventKit and needs no date range.',
        },
        // Creation/Update properties
        title: {
          type: 'string',
          description:
            'The title of the event (REQUIRED for create, optional for update).',
        },
        startDate: {
          type: 'string',
          description:
            "Start date and time. RECOMMENDED format: 'YYYY-MM-DD HH:mm:ss' (local time, e.g., '2025-11-04 09:00:00'). Use 'YYYY-MM-DD' (no time) for all-day events. Also supports 'YYYY-MM-DDTHH:mm:ss' or ISO 8601 with timezone. For action='read', the CLI uses date-only bounds, so any time or timezone is truncated to the date prefix. If omitted and endDate is omitted, defaults to today; if only endDate is provided, startDate defaults to a 14-day window ending at that bound.",
        },
        endDate: {
          type: 'string',
          description:
            "End date and time. RECOMMENDED format: 'YYYY-MM-DD HH:mm:ss' (local time). Use 'YYYY-MM-DD' (no time) for all-day events. Also supports 'YYYY-MM-DDTHH:mm:ss' or ISO 8601 with timezone. For action='read', the CLI uses date-only bounds: a date-only or non-midnight end includes its named day, while a midnight end is an exclusive boundary. If omitted and startDate is omitted, defaults to today + 14 days; if only startDate is provided, endDate defaults to startDate + 14 days.",
        },
        note: {
          type: 'string',
          description: 'Additional notes for the event.',
        },
        location: {
          type: 'string',
          description: 'Location text for the event.',
        },
        timezone: {
          type: 'string',
          description:
            "IANA timezone identifier for a timed event (e.g., 'America/New_York', 'Asia/Shanghai'). Timed events' start and end times are interpreted in this timezone. All-day events ignore this option.",
        },
        url: {
          type: ['string', 'null'],
          description:
            'Event URL. Supply null on update to remove the URL. Unsafe schemes and blocked network addresses are rejected.',
        },
        alarms: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description:
            'Minutes before the event start. Create sets these alarms; update replaces all alarms. Use an empty array or clearAlarms=true to remove all alarms.',
        },
        addAlarms: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description:
            'Update only. Append these minutes-before-start alarms without removing existing alarms.',
        },
        clearAlarms: {
          type: 'boolean',
          description: 'Update only. Remove all alarms from the event.',
        },
        availability: {
          type: 'string',
          enum: ['not-supported', 'busy', 'free', 'tentative', 'unavailable'],
          description:
            'Read filter, or create/update value. Writable values are busy, free, tentative, and unavailable. The selected calendar must support the requested value.',
        },
        span: {
          type: 'string',
          enum: ['this-event', 'future-events'],
          description:
            'Scope for changes to recurring events: this-event or future-events.',
        },
        attendees: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Update only. Email addresses to invite to an existing event. ' +
            'Adding an attendee causes iCloud to send a real invitation, and ' +
            'links the event so later moves and deletions propagate to them.',
        },
        occurrenceDate: {
          type: 'string',
          description:
            'Delete only. Start of the single occurrence to except from a ' +
            'recurring series, e.g. 2026-09-21T09:00:00. Without it, a ' +
            'this-event delete can only ever except the series start.',
        },
        targetCalendar: {
          type: 'string',
          description:
            'The name of the calendar for the create action. Events cannot be moved across calendars via update — delete and recreate instead.',
        },
        // Read filters
        filterCalendar: {
          type: 'string',
          description: 'Filter events by a specific calendar name.',
        },
        search: {
          type: 'string',
          description:
            'A search term to filter events by title, notes, or location (applied in TS after fetch).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'calendar_calendars',
    description:
      'Reads calendar collections. Use to inspect available calendars before creating or updating events. Without a date range, returns every calendar EventKit reports, each with its source (so two same-named calendars stay apart) and whether it allows content modifications. Optional date range filters return only calendars with events in that range.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['read'],
          description: 'The operation to perform on calendars.',
        },
        startDate: {
          type: 'string',
          description:
            "Optional range start for scoped calendar discovery. Format: 'YYYY-MM-DD', 'YYYY-MM-DD HH:mm:ss', or ISO 8601. The CLI uses date-only bounds, so any time or timezone is truncated to the date prefix. If only one of startDate/endDate is supplied, the other is filled in to make a 14-day window.",
        },
        endDate: {
          type: 'string',
          description:
            'Optional range end for scoped calendar discovery. A date-only or non-midnight value includes its named day; a midnight value is an exclusive boundary. When used with startDate, only calendars with at least one event in the range are returned, each annotated with the in-range event count (recurring events count as one per instance). endDate must be on or after startDate.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'reminders_subtasks',
    description:
      'Manages subtasks/checklists within reminders. Subtasks are stored in the notes field and visible in the native Reminders app. Use this to create checklist items for a reminder.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'create', 'update', 'delete', 'toggle', 'reorder'],
          description:
            'The operation to perform: read (list subtasks), create (add new), update (modify), delete (remove), toggle (flip completion), reorder (change order).',
        },
        reminderId: {
          type: 'string',
          description:
            'The unique identifier of the parent reminder (REQUIRED for all operations).',
        },
        subtaskId: {
          type: 'string',
          description:
            'The unique identifier of the subtask (REQUIRED for update, delete, toggle).',
        },
        title: {
          type: 'string',
          description:
            'The title of the subtask (REQUIRED for create, optional for update).',
        },
        completed: {
          type: 'boolean',
          description: 'The completion status of the subtask (for update).',
        },
        order: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Array of subtask IDs in desired order (REQUIRED for reorder). Must include all subtask IDs.',
        },
      },
      required: ['action', 'reminderId'],
    },
  },
];

// The sync service applies only a subset of EventKit writes on device.
// Keep the local schema intact and leave read filters available in both modes.
export function toolsForBackend(network: boolean): Tool[] {
  if (!network) return TOOLS;
  return TOOLS.map((tool) => {
    if (tool.name === 'calendar_calendars') {
      return {
        ...tool,
        description:
          'Lists calendar names inferred from synced events. A date range adds event counts. Empty calendars, accounts and permissions are unavailable.',
      };
    }
    if (tool.name === 'reminders_lists') {
      return {
        ...tool,
        description:
          'Manages synced reminder lists. Renaming or deleting a list requires a unique name and an empty, writable list.',
      };
    }
    const reminder = tool.name === 'reminders_tasks';
    if (!reminder && tool.name !== 'calendar_events') return tool;
    const unavailable = reminder
      ? [
          'alarms',
          'addAlarms',
          'clearAlarms',
          'locationTrigger',
          'clearLocationTrigger',
          'recurrence',
          'clearRecurrence',
        ]
      : ['attendees', 'span', 'occurrenceDate'];
    const properties = Object.fromEntries(
      Object.entries(tool.inputSchema.properties ?? {}).filter(
        ([key]) => !unavailable.includes(key),
      ),
    );
    if (reminder) {
      properties.targetList = {
        type: 'string',
        description:
          'Create only. Use the exact name of an existing writable list.',
      };
    }
    return {
      ...tool,
      description: reminder
        ? 'Manages synced reminders. Network mode cannot schedule notifications, change repeat rules or move reminders. A due date alone does not schedule an alert.'
        : 'Manages synced calendar events, including relative alarms. Network mode cannot invite attendees, edit occurrences or delete recurring events.',
      inputSchema: { ...tool.inputSchema, properties },
    };
  });
}
