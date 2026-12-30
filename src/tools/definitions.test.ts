/**
 * Tests for tools/definitions.ts
 */

import { TOOLS, toolsForBackend } from './definitions.js';

describe('Tools Definitions', () => {
  describe('TOOLS export', () => {
    it.each([
      {
        name: 'reminders_tasks',
        description: 'Manages reminder tasks',
        actions: ['read', 'create', 'update', 'delete'],
      },
      {
        name: 'reminders_lists',
        description: 'Manages reminder lists',
        actions: ['read', 'create', 'update', 'delete'],
      },
      {
        name: 'calendar_events',
        description: 'Manages calendar events',
        actions: ['read', 'create', 'update', 'delete'],
      },
      {
        name: 'calendar_calendars',
        description: 'Reads calendar collections',
        actions: ['read'],
      },
    ])('should define $name tool with correct schema and actions', ({
      name,
      description,
      actions,
    }) => {
      const tool = TOOLS.find((t) => t.name === name);
      expect(tool).toBeDefined();
      expect(tool?.description).toContain(description);
      expect(tool?.inputSchema).toBeDefined();
      expect(tool?.inputSchema.type).toBe('object');

      const actionEnum = (
        tool?.inputSchema.properties?.action as
          | { enum?: readonly string[] }
          | undefined
      )?.enum;
      expect(actionEnum).toEqual(actions);
    });

    it('should have correct dueWithin options enum', () => {
      const remindersTool = TOOLS.find(
        (tool) => tool.name === 'reminders_tasks',
      );
      const dueWithinEnum = (
        remindersTool?.inputSchema.properties?.dueWithin as
          | { enum?: readonly string[] }
          | undefined
      )?.enum;
      expect(dueWithinEnum).toEqual([
        'today',
        'tomorrow',
        'this-week',
        'overdue',
        'no-date',
      ]);
    });

    it('exposes the event-CLI-supported reminder and event fields', () => {
      const remindersTool = TOOLS.find(
        (tool) => tool.name === 'reminders_tasks',
      );
      const remindersProps = remindersTool?.inputSchema.properties ?? {};

      // Reminder write fields still wired through `event reminders create|update`
      // (`startDate` is shared with the read-window filter below).
      expect(remindersProps).toHaveProperty('startDate');
      expect(remindersProps).toHaveProperty('dueDate');
      expect(remindersProps).toHaveProperty('priority');
      expect(remindersProps).toHaveProperty('recurrence');
      expect(remindersProps).toHaveProperty('clearRecurrence');
      expect(remindersProps).toHaveProperty('tags');
      expect(remindersProps).toHaveProperty('subtasks');

      // Reminder read filters: a due-date window is passed to the CLI.
      expect(remindersProps).toHaveProperty('startDate');
      expect(remindersProps).toHaveProperty('endDate');

      const calendarEventsTool = TOOLS.find(
        (tool) => tool.name === 'calendar_events',
      );
      const calendarProps = calendarEventsTool?.inputSchema.properties ?? {};

      // Calendar write fields still wired through `event calendar create|update`
      expect(calendarProps).toHaveProperty('location');
      expect(calendarProps).toHaveProperty('note');
      expect(calendarProps).toHaveProperty('targetCalendar');
      expect(calendarProps).toHaveProperty('span');
      expect(calendarProps).toHaveProperty('url');
      expect(calendarProps).toHaveProperty('alarms');
      expect(calendarProps).toHaveProperty('addAlarms');
      expect(calendarProps).toHaveProperty('clearAlarms');
      expect(calendarProps).toHaveProperty('availability');
    });

    it('advertises case-insensitive recurrence frequency validation', () => {
      const properties = TOOLS.find((tool) => tool.name === 'reminders_tasks')
        ?.inputSchema.properties;
      const recurrence = properties?.recurrence as {
        properties: { frequency: { pattern: string; description: string } };
      };
      const frequency = recurrence.properties.frequency;
      expect(new RegExp(frequency.pattern).test('WeEkLy')).toBe(true);
      expect(new RegExp(frequency.pattern).test('hourly')).toBe(false);
      expect(frequency.description).toMatch(/case-insensitive/i);
    });

    it('only advertises writes the sync backend can perform', () => {
      const remote = toolsForBackend(true);
      const tasks = remote.find((tool) => tool.name === 'reminders_tasks');
      const events = remote.find((tool) => tool.name === 'calendar_events');
      expect(remote.map((tool) => tool.name)).toEqual(
        TOOLS.map((tool) => tool.name),
      );
      expect(JSON.stringify(remote)).not.toMatch(
        /pass alarms|through EventKit|the CLI|per instance/i,
      );
      expect(tasks?.inputSchema.properties?.targetList).toMatchObject({
        description: expect.stringMatching(/create only/i),
      });
      for (const key of [
        'alarms',
        'addAlarms',
        'clearAlarms',
        'locationTrigger',
        'clearLocationTrigger',
        'recurrence',
        'clearRecurrence',
      ]) {
        expect(tasks?.inputSchema.properties).not.toHaveProperty(key);
      }
      expect(events?.inputSchema.properties).toHaveProperty('alarms');
      for (const key of ['attendees', 'span', 'occurrenceDate']) {
        expect(events?.inputSchema.properties).not.toHaveProperty(key);
      }
      expect(toolsForBackend(false)).toBe(TOOLS);
    });

    it('advertises writable reminder alarms and list moves', () => {
      const tool = TOOLS.find((t) => t.name === 'reminders_tasks');
      const properties = tool?.inputSchema.properties as Record<
        string,
        { description: string }
      >;
      expect(tool?.description).toMatch(
        /does not notify unless `alarms` is set/,
      );
      expect(tool?.description).toContain(
        'pass alarms: [0] (at the due time) whenever the user expects a notification.',
      );
      expect(tool?.description).toMatch(
        /Location-based alarms can be set or cleared/,
      );
      expect(properties).toHaveProperty('alarms');
      expect(properties).toHaveProperty('addAlarms');
      expect(properties).toHaveProperty('clearAlarms');
      expect(properties.targetList?.description).toMatch(/returned id/i);
    });

    it('exposes the remaining unsupported fields as read-only or absent', () => {
      const remindersTool = TOOLS.find(
        (tool) => tool.name === 'reminders_tasks',
      );
      const remindersProps = remindersTool?.inputSchema.properties ?? {};
      for (const removed of ['completionDate', 'location', 'recurrenceRules']) {
        expect(remindersProps).not.toHaveProperty(removed);
      }
      expect(remindersProps).toHaveProperty('locationTrigger');
      expect(remindersProps).toHaveProperty('clearLocationTrigger');

      const calendarEventsTool = TOOLS.find(
        (tool) => tool.name === 'calendar_events',
      );
      const calendarProps = calendarEventsTool?.inputSchema.properties ?? {};
      expect(calendarProps).toHaveProperty('url');
      expect(calendarProps).toHaveProperty('alarms');
      expect(calendarProps).toHaveProperty('availability');
      for (const removed of [
        'recurrenceRules',
        'clearRecurrence',
        'structuredLocation',
        'isAllDay',
        'filterAccount',
      ]) {
        expect(calendarProps).not.toHaveProperty(removed);
      }

      const remindersListsTool = TOOLS.find(
        (tool) => tool.name === 'reminders_lists',
      );
      const listProps = remindersListsTool?.inputSchema.properties ?? {};
      expect(listProps).not.toHaveProperty('color');
    });

    it('should enforce tool name pattern compliance', () => {
      const pattern = /^[a-zA-Z0-9_-]+$/;
      const invalidTool = TOOLS.find((tool) => !pattern.test(tool.name));
      expect(invalidTool).toBeUndefined();
    });

    it('should document default read date window behavior for calendar events', () => {
      const calendarEventsTool = TOOLS.find(
        (tool) => tool.name === 'calendar_events',
      );
      const startDateDescription = (
        calendarEventsTool?.inputSchema.properties?.startDate as
          | { description?: string }
          | undefined
      )?.description;
      const endDateDescription = (
        calendarEventsTool?.inputSchema.properties?.endDate as
          | { description?: string }
          | undefined
      )?.description;

      expect(startDateDescription).toContain('defaults to today');
      expect(startDateDescription).toContain('truncated to the date prefix');
      expect(endDateDescription).toContain('defaults to today + 14 days');
      expect(endDateDescription).toContain(
        'a midnight end is an exclusive boundary',
      );
    });

    it('should expose optional date range filters for calendar collections', () => {
      const calendarsTool = TOOLS.find(
        (tool) => tool.name === 'calendar_calendars',
      );
      const calendarProps = calendarsTool?.inputSchema.properties ?? {};

      expect(calendarProps).toHaveProperty('startDate');
      expect(calendarProps).toHaveProperty('endDate');
      // `event` has no EventKit account info to filter by.
      expect(calendarProps).not.toHaveProperty('filterAccount');
    });
  });
});
