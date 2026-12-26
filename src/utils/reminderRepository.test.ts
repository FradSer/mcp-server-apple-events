/**
 * reminderRepository.test.ts
 * Tests for the reminder repository against the vendored `event` CLI.
 *
 * Scenarios are organized by the four shapes the repository exposes:
 *   - read     → `event reminders get --id <id> --json` for individual
 *               reminders and `event reminders list ... --json` for collections.
 *   - mutate   → `event reminders create|update|delete` with the trimmed flag
 *               set, including reminder recurrence rules.
 *   - lists    → `event reminders lists list|create|update|delete` with
 *               name→id resolution for update/delete.
 *   - alarms   → minutes-before-due flags and list moves on update
 *               (un-completing passes straight through).
 */

import type { Reminder, ReminderList } from '../types/index.js';
import type { ListJSON, ReminderJSON } from '../types/repository.js';
import type { ReminderFilters } from './dateFiltering.js';
import {
  applyReminderFilters,
  prefilterReminderJsons,
} from './dateFiltering.js';
import { CliUserError } from './errorHandling.js';
import { executeEventCliJson, executeEventCliPlain } from './eventCli.js';
import { reminderRepository } from './reminderRepository.js';

jest.mock('./eventCli.js');
jest.mock('./dateFiltering.js');

const mockJson = executeEventCliJson as jest.MockedFunction<
  typeof executeEventCliJson
>;
const mockPlain = executeEventCliPlain as jest.MockedFunction<
  typeof executeEventCliPlain
>;
const mockApplyReminderFilters = applyReminderFilters as jest.MockedFunction<
  typeof applyReminderFilters
>;
const mockPrefilterReminderJsons =
  prefilterReminderJsons as jest.MockedFunction<typeof prefilterReminderJsons>;

/**
 * Reads one option value from an argv array built by the repository.
 *
 * `addArg` attaches values to their flag (`--start=2026-08-10`) so a value
 * that starts with `-` cannot be read as the next option; an empty value keeps
 * the separated form.
 */
const optionValue = (args: string[], flag: string): string | undefined => {
  const attached = args.find((arg) => arg.startsWith(`${flag}=`));
  if (attached !== undefined) return attached.slice(flag.length + 1);
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};

const reminderFixture = (overrides: Partial<ReminderJSON> = {}): ReminderJSON =>
  ({
    id: 'rem-1',
    title: 'Test',
    isCompleted: false,
    list: 'Default',
    notes: null,
    url: null,
    dueDate: null,
    priority: 0,
    locationTrigger: null,
    ...overrides,
  }) as ReminderJSON;

describe('ReminderRepository (event CLI backend)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockJson.mockReset();
    mockApplyReminderFilters.mockImplementation(
      (reminders: Reminder[], _filters: ReminderFilters) => reminders,
    );
    mockPrefilterReminderJsons.mockImplementation(
      (reminders: ReminderJSON[], _filters: ReminderFilters) => reminders,
    );
  });

  describe('findReminderById', () => {
    it('reads one reminder through the direct by-id CLI command', async () => {
      const rem = reminderFixture({
        id: 'rem-2',
        title: 'Test 2',
        isCompleted: true,
        list: 'Work',
      });
      mockJson.mockResolvedValueOnce(rem);

      const result = await reminderRepository.findReminderById('rem-2');

      expect(mockJson).toHaveBeenCalledTimes(1);
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'get',
        '--id=rem-2',
        '--json',
      ]);
      expect(result.id).toBe('rem-2');
      expect(result.title).toBe('Test 2');
      expect(result.list).toBe('Work');
      expect(result.isCompleted).toBe(true);
    });

    it('reads canonical weekdays and count limits through a JSON round trip', async () => {
      const rule = {
        frequency: 'weekly' as const,
        interval: 2,
        daysOfWeek: ['Monday', 'Wednesday'],
        occurrenceCount: 5,
      };
      mockJson.mockResolvedValueOnce(
        JSON.parse(
          JSON.stringify(reminderFixture({ recurrenceRules: [rule] })),
        ),
      );
      const result = await reminderRepository.findReminderById('rem-1');
      expect(JSON.parse(JSON.stringify(result)).recurrenceRules).toEqual([
        rule,
      ]);
    });

    it('propagates the CLI not-found error without falling back to a full scan', async () => {
      mockJson.mockRejectedValueOnce(
        new CliUserError("Not found: Reminder with ID 'missing' not found"),
      );

      await expect(
        reminderRepository.findReminderById('missing'),
      ).rejects.toThrow("Not found: Reminder with ID 'missing' not found");
      expect(mockJson).toHaveBeenCalledTimes(1);
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'get',
        '--id=missing',
        '--json',
      ]);
    });

    it('coerces null notes/url/dueDate to undefined on the domain type', async () => {
      mockJson.mockResolvedValueOnce([
        reminderFixture({ id: 'rem-1', notes: null, url: null, dueDate: null }),
      ]);
      const result = await reminderRepository.findReminderById('rem-1');
      expect(result.notes).toBeUndefined();
      expect(result.url).toBeUndefined();
      expect(result.dueDate).toBeUndefined();
    });
  });

  describe('findReminders', () => {
    it('issues a plain `reminders list --json` when no filters are provided', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders();

      expect(mockJson).toHaveBeenCalledWith(['reminders', 'list', '--json']);
    });

    it('passes --list and --completed when filters set them', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({
        list: 'Work',
        showCompleted: true,
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'list',
        '--list=Work',
        '--completed',
        '--json',
      ]);
    });

    it('passes --start/--end to the CLI when a full window is supplied', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({
        startDate: '2026-08-10',
        endDate: '2026-08-24',
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'list',
        '--start=2026-08-10',
        '--end=2026-08-24',
        '--json',
      ]);
    });

    it('trims time components off window bounds before passing to the CLI', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({
        startDate: '2026-08-10 09:30:00',
        endDate: '2026-08-24 18:00:00',
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'list',
        '--start=2026-08-10',
        '--end=2026-08-24',
        '--json',
      ]);
    });

    it('fills a missing end from a 14-day window when only startDate is given', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({ startDate: '2026-08-10' });

      // Start is passed through untouched; the end is today+14 as date-only.
      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(call).toEqual([
        'reminders',
        'list',
        '--start=2026-08-10',
        expect.stringMatching(/^--end=\d{4}-\d{2}-\d{2}$/),
        '--json',
      ]);
      expect(optionValue(call, '--end')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('fills a missing start from a 14-day window when only endDate is given', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({ endDate: '2026-08-24' });

      // End is passed through untouched; the start is end-14 as date-only.
      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(call).toEqual([
        'reminders',
        'list',
        expect.stringMatching(/^--start=\d{4}-\d{2}-\d{2}$/),
        '--end=2026-08-24',
        '--json',
      ]);
      const startDate = optionValue(call, '--start');
      expect(startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(startDate).not.toBe('2026-08-24');
    });

    it('keeps an inferred end within four digits for the maximum start date', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({ startDate: '9999-12-31' });

      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(optionValue(call, '--end')).toBe('9999-12-31');
      expect(optionValue(call, '--end')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('keeps an inferred start within four digits for a year-zero end', async () => {
      mockJson.mockResolvedValueOnce([]);

      await reminderRepository.findReminders({ endDate: '0000-01-01' });

      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(optionValue(call, '--start')).toBe('0000-01-01');
      expect(optionValue(call, '--start')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(optionValue(call, '--end')).toBe('0000-01-01');
    });

    it('falls back to today when an unparseable bound is used to size the window', async () => {
      mockJson.mockResolvedValueOnce([]);

      // `parseReminderDueDate` rejects this string, so the window is sized from
      // `new Date()`; the passed-through bound is still forwarded untouched.
      await reminderRepository.findReminders({
        startDate: 'not-a-real-date',
      });

      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(call).toEqual([
        'reminders',
        'list',
        '--start=not-a-real-date',
        expect.stringMatching(/^--end=\d{4}-\d{2}-\d{2}$/),
        '--json',
      ]);
    });

    it('anchors a one-sided fill to the date prefix even when the time is a DST gap', async () => {
      mockJson.mockResolvedValueOnce([]);

      // A spring-forward time like 2026-03-08 02:30:00 is rejected by
      // `parseReminderDueDate` (the hour normalizes away), but the truncated
      // date prefix 2026-03-08 parses fine, so the filled end derives from
      // March 8 (plus 14 days), not today.
      await reminderRepository.findReminders({
        startDate: '2026-03-08 02:30:00',
      });

      const call = mockJson.mock.calls[0]?.[0] as string[];
      expect(call).toEqual([
        'reminders',
        'list',
        '--start=2026-03-08',
        '--end=2026-03-22',
        '--json',
      ]);
    });

    it('pre-filters raw JSON for the structural filters (priority/recurring/locationBased) before mapReminder', async () => {
      mockJson.mockResolvedValueOnce([reminderFixture()]);
      const filters = {
        priority: 'high' as const,
        recurring: true,
        locationBased: true,
      };

      await reminderRepository.findReminders(filters);

      expect(mockPrefilterReminderJsons).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining(filters),
      );
    });

    it('routes notes-dependent filters (search/dueWithin/tags) through applyReminderFilters after mapping', async () => {
      mockJson.mockResolvedValueOnce([reminderFixture()]);
      const filters = {
        search: 'meeting',
        dueWithin: 'today' as const,
        priority: 'high' as const,
        recurring: true,
        locationBased: true,
        tags: ['urgent'],
      };

      await reminderRepository.findReminders(filters);

      expect(mockApplyReminderFilters).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          search: 'meeting',
          dueWithin: 'today',
          tags: ['urgent'],
          // Filters applied by prefilter (priority/recurring/locationBased)
          // are blanked so applyReminderFilters doesn't redo them.
          priority: undefined,
          recurring: undefined,
          locationBased: undefined,
          showCompleted: undefined,
          list: undefined,
        }),
      );
    });

    it('extracts tags from notes via tagUtils integration', async () => {
      mockJson.mockResolvedValueOnce([
        reminderFixture({ notes: 'Some text\n\n[#work] [#urgent]' }),
      ]);

      const [result] = await reminderRepository.findReminders();
      expect(result!.tags).toEqual(['work', 'urgent']);
    });

    it('parses subtasks from notes via subtaskUtils integration', async () => {
      const notes =
        'Some text\n\n---SUBTASKS---\n[ ] {abc12345} First\n[x] {def67890} Second\n---END SUBTASKS---';
      mockJson.mockResolvedValueOnce([reminderFixture({ notes })]);

      const [result] = await reminderRepository.findReminders();
      expect(result!.subtasks).toEqual([
        { id: 'abc12345', title: 'First', isCompleted: false },
        { id: 'def67890', title: 'Second', isCompleted: true },
      ]);
      expect(result!.subtaskProgress).toEqual({
        completed: 1,
        total: 2,
        percentage: 50,
      });
    });

    it("derives a top-level locationTrigger from the first alarm's location trigger", async () => {
      mockJson.mockResolvedValueOnce([
        reminderFixture({
          alarms: [
            {
              locationTrigger: {
                title: 'Office',
                latitude: 37.7749,
                longitude: -122.4194,
                radius: 100,
                proximity: 'enter',
              },
            },
          ],
        }),
      ]);

      const [result] = await reminderRepository.findReminders();
      expect(result!.locationTrigger).toEqual({
        title: 'Office',
        latitude: 37.7749,
        longitude: -122.4194,
        radius: 100,
        proximity: 'enter',
      });
    });
  });

  describe('findAllLists', () => {
    it('checks again when the first catalog read is empty', async () => {
      mockJson
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'list-1', title: 'Shared' }]);

      await expect(reminderRepository.findAllLists()).resolves.toEqual([
        { id: 'list-1', title: 'Shared' },
      ]);
      expect(mockJson).toHaveBeenCalledTimes(2);
    });

    it('does not retry a catalog error', async () => {
      const error = new Error('permission denied');
      mockJson.mockRejectedValueOnce(error);

      await expect(reminderRepository.findAllLists()).rejects.toBe(error);
      expect(mockJson).toHaveBeenCalledTimes(1);
    });

    it('issues `reminders lists list --json` and normalizes color', async () => {
      const lists: ListJSON[] = [
        { id: 'list-1', title: 'Work', color: '#FF0000' },
        { id: 'list-2', title: 'Personal' },
      ];
      mockJson.mockResolvedValueOnce(lists);

      const result = await reminderRepository.findAllLists();

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'lists',
        'list',
        '--json',
      ]);
      expect(result).toEqual<ReminderList[]>([
        { id: 'list-1', title: 'Work', color: '#FF0000' },
        { id: 'list-2', title: 'Personal' },
      ]);
    });
  });

  describe('createReminder', () => {
    it('passes only the event-supported flag subset', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'created' }));

      await reminderRepository.createReminder({
        title: 'Buy milk',
        list: 'Shopping',
        notes: 'whole milk',
        url: 'https://example.com',
        dueDate: '2024-03-25 18:00:00',
        priority: 1,
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Buy milk',
        '--list=Shopping',
        '--notes=whole milk',
        '--url=https://example.com',
        '--due=2024-03-25 18:00:00',
        '--priority=1',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it.each([
      'daily',
      'weekly',
      'monthly',
      'yearly',
    ] as const)('writes a %s rule and preserves the CLI JSON response', async (frequency) => {
      const saved = reminderFixture({
        recurrenceRules: [{ frequency, interval: 2, occurrenceCount: 5 }],
      });
      mockJson.mockResolvedValueOnce(saved);

      const result = await reminderRepository.createReminder({
        title: 'Repeat',
        dueDate: '2027-01-15',
        recurrence: { frequency, interval: 2, occurrenceCount: 5 },
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Repeat',
        '--due=2027-01-15',
        `--recurrence=${frequency}`,
        '--recurrence-interval=2',
        '--recurrence-count=5',
        '--no-shortcuts',
        '--json',
      ]);
      expect(result).toEqual(saved);
    });

    it('sends recurrence and location together', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());
      await reminderRepository.createReminder({
        title: 'Combined',
        dueDate: '2027-01-15',
        recurrence: { frequency: 'weekly' },
        locationTrigger: { title: 'Home', latitude: 41, longitude: -82 },
      });
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Combined',
        '--due=2027-01-15',
        '--recurrence=weekly',
        '--location=Home',
        '--latitude=41',
        '--longitude=-82',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('maps monthly dates and mixed weekday tokens to CSV', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());
      await reminderRepository.createReminder({
        title: 'Monthly',
        dueDate: '2027-01-15',
        recurrence: {
          frequency: 'monthly',
          endDate: '2027-12-31',
          daysOfWeek: ['mon', 'Wednesday', 7],
          daysOfMonth: [1, 15, 31],
        },
      });
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Monthly',
        '--due=2027-01-15',
        '--recurrence=monthly',
        '--recurrence-end=2027-12-31',
        '--recurrence-days=mon,Wednesday,7',
        '--recurrence-days-of-month=1,15,31',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('omits all optional flags when none are provided', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'created' }));

      await reminderRepository.createReminder({ title: 'Bare' });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Bare',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('appends location-alarm flags, using the attached form for negative coordinates', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'created' }));

      await reminderRepository.createReminder({
        title: 'Visit shop',
        locationTrigger: {
          title: 'North Library',
          latitude: 41.4028486,
          longitude: -82.1197902,
          radius: 150,
          proximity: 'leave',
        },
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Visit shop',
        '--location=North Library',
        '--latitude=41.4028486',
        '--longitude=-82.1197902',
        '--radius=150',
        '--proximity=leave',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('leaves radius and proximity to the CLI defaults when omitted', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'created' }));

      await reminderRepository.createReminder({
        title: 'Home',
        locationTrigger: { title: 'Home', latitude: 41.4, longitude: -82.2 },
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'create',
        '--title=Home',
        '--location=Home',
        '--latitude=41.4',
        '--longitude=-82.2',
        '--no-shortcuts',
        '--json',
      ]);
    });
  });

  describe('updateReminder', () => {
    it('passes location-alarm flags on update', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'rem-loc' }));

      await reminderRepository.updateReminder({
        id: 'rem-loc',
        locationTrigger: {
          title: 'Office',
          latitude: 40.7128,
          longitude: -74.006,
          proximity: 'enter',
        },
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-loc',
        '--location=Office',
        '--latitude=40.7128',
        '--longitude=-74.006',
        '--proximity=enter',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('combines a move with both alarm types without enabling Shortcuts', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'moved' }));
      const saved = await reminderRepository.updateReminder({
        id: 'original',
        list: 'Errands',
        alarms: [0, 60],
        locationTrigger: {
          title: 'Library',
          latitude: 10,
          longitude: -20,
          proximity: 'leave',
        },
      });
      expect(mockJson).toHaveBeenCalledTimes(1);
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=original',
        '--list=Errands',
        '--alarm=0',
        '--alarm=60',
        '--location=Library',
        '--latitude=10',
        '--longitude=-20',
        '--proximity=leave',
        '--no-shortcuts',
        '--json',
      ]);
      expect(saved.id).toBe('moved');
    });

    it('passes --clear-location when clearLocationTrigger is set', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'rem-loc' }));

      await reminderRepository.updateReminder({
        id: 'rem-loc',
        clearLocationTrigger: true,
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-loc',
        '--clear-location',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('passes the supported flag subset and adds --completed <bool> when isCompleted is set', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'rem-1' }));

      await reminderRepository.updateReminder({
        id: 'rem-1',
        newTitle: 'New Title',
        notes: 'updated notes',
        url: 'https://example.com',
        dueDate: '2024-03-26 09:00:00',
        startDate: '2024-03-26 08:00:00',
        priority: 5,
        isCompleted: true,
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-1',
        '--title=New Title',
        '--notes=updated notes',
        '--url=https://example.com',
        '--due=2024-03-26 09:00:00',
        '--start=2024-03-26 08:00:00',
        '--priority=5',
        '--completed=true',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('replaces a yearly rule without requiring a new due date', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());
      await reminderRepository.updateReminder({
        id: 'rem-1',
        recurrence: { frequency: 'yearly', monthsOfYear: [1, 6, 12] },
      });
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-1',
        '--recurrence=yearly',
        '--recurrence-months=1,6,12',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('clears a rule only when requested', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ recurrenceRules: [] }));
      const result = await reminderRepository.updateReminder({
        id: 'rem-1',
        clearRecurrence: true,
      });
      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-1',
        '--clear-recurrence',
        '--no-shortcuts',
        '--json',
      ]);
      expect(result.recurrenceRules).toEqual([]);
    });

    it('preserves CLI missing-due errors without retrying the mutation', async () => {
      const error = new CliUserError(
        'A repeat rule needs a due date; set --due as well.',
      );
      mockJson.mockRejectedValueOnce(error);
      await expect(
        reminderRepository.updateReminder({
          id: 'rem-1',
          recurrence: { frequency: 'daily' },
        }),
      ).rejects.toBe(error);
      expect(mockJson).toHaveBeenCalledTimes(1);
    });

    it('passes --completed false when isCompleted=false (un-complete)', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'rem-uc' }));

      await reminderRepository.updateReminder({
        id: 'rem-uc',
        isCompleted: false,
      });

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'update',
        '--id=rem-uc',
        '--completed=false',
        '--no-shortcuts',
        '--json',
      ]);
    });

    it('omits --completed entirely when isCompleted is undefined', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture({ id: 'rem-np' }));

      await reminderRepository.updateReminder({
        id: 'rem-np',
        newTitle: 'No completion change',
      });

      expect(mockJson).toHaveBeenCalled();
      const callArgs = mockJson.mock.calls[0]?.[0] ?? [];
      expect(callArgs).not.toContain('--completed');
    });

    // Un-completing (`--completed false`) is
    // supported by the `event` CLI since v0.5.0 (commit 564bd4b) — the test
    // above pins the value-passing contract.
  });

  describe('alarms and list moves', () => {
    const argv = (): string[] => mockJson.mock.calls[0]?.[0] ?? [];
    const optionValues = (flag: string): string[] =>
      argv()
        .filter((arg) => arg.startsWith(`${flag}=`))
        .map((arg) => arg.slice(flag.length + 1));

    it('repeats --alarm on create', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.createReminder({
        title: 'Notify',
        dueDate: '2027-01-15 10:00:00',
        alarms: [0, 60],
      });

      expect(optionValues('--alarm')).toEqual(['0', '60']);
    });

    it('repeats --alarm on update to replace alarms', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({
        id: 'rem-1',
        alarms: [0, 60],
      });

      expect(optionValues('--alarm')).toEqual(['0', '60']);
      expect(argv()).not.toContain('--clear-alarms');
    });

    it.each([
      { alarms: [] },
      { clearAlarms: true },
    ])('sends --clear-alarms for %j', async (fields) => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({ id: 'rem-1', ...fields });

      expect(argv()).toContain('--clear-alarms');
      expect(optionValues('--alarm')).toEqual([]);
    });

    it('repeats --add-alarm to append', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({
        id: 'rem-1',
        addAlarms: [5, 20],
      });

      expect(optionValues('--add-alarm')).toEqual(['5', '20']);
      expect(argv()).not.toContain('--clear-alarms');
    });

    it('sends --list and returns the id the CLI reports', async () => {
      mockJson.mockResolvedValueOnce(
        reminderFixture({ id: 'rem-new-id', list: 'Personal' }),
      );

      const result = await reminderRepository.updateReminder({
        id: 'rem-1',
        list: 'Personal',
      });

      expect(optionValues('--list')).toEqual(['Personal']);
      expect(result.id).toBe('rem-new-id');
    });

    it('sends no alarm or list flags when none are given', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({ id: 'rem-1' });

      expect(argv().join(' ')).not.toMatch(/alarm|--list/);
    });
  });

  // The `dueDate` and `startDate` tool schemas advertise more shapes than the
  // CLI's `reminderDateComponents` parser accepts, so writes translate them
  // into the two shapes `event` parses. Expectations hold in every time zone:
  // a value without a zone keeps its wall clock, a zoned value keeps its
  // instant.
  describe('advertised date shapes', () => {
    const forwarded = (flag: string): string =>
      optionValue(mockJson.mock.calls[0]?.[0] ?? [], flag) ?? '';

    // The CLI reads the value as local time and has no fractional seconds.
    const expectLocalInstant = (
      value: string,
      forwardedValue: string,
    ): void => {
      expect(forwardedValue).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(new Date(forwardedValue.replace(' ', 'T')).getTime()).toBe(
        Math.floor(new Date(value).getTime() / 1000) * 1000,
      );
    };

    it.each([
      ['2027-01-15', '2027-01-15'],
      ['2027-01-15 10:00:00', '2027-01-15 10:00:00'],
      ['2027-01-15T10:00:00', '2027-01-15 10:00:00'],
      ['2027-01-15 10:00', '2027-01-15 10:00:00'],
    ])('creates a repeating reminder with %s as --due=%s', async (dueDate, expected) => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.createReminder({
        title: 'Repeat',
        dueDate,
        recurrence: { frequency: 'daily' },
      });

      expect(forwarded('--due')).toBe(expected);
    });

    it.each([
      '2027-01-15T10:00:00Z',
      '2027-07-15T10:00:00Z',
      '2027-01-15T10:00:00+08:00',
      '2027-01-15T10:00:00+0800',
      '2027-01-15T10:00:00.500Z',
    ])('sends %s as the same instant in local time', async (dueDate) => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.createReminder({
        title: 'Repeat',
        dueDate,
        recurrence: { frequency: 'daily' },
      });

      expectLocalInstant(dueDate, forwarded('--due'));
    });

    it('translates an ISO due date sent with a replacement rule on update', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({
        id: 'rem-1',
        dueDate: '2027-01-15T10:00:00Z',
        recurrence: { frequency: 'weekly' },
      });

      expectLocalInstant('2027-01-15T10:00:00Z', forwarded('--due'));
      expect(mockJson.mock.calls[0]?.[0]).toContain('--recurrence=weekly');
    });

    it('translates an ISO start date on update', async () => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.updateReminder({
        id: 'rem-1',
        startDate: '2027-01-15T10:00:00Z',
      });

      expectLocalInstant('2027-01-15T10:00:00Z', forwarded('--start'));
    });

    it.each([
      // Not an instant: the offset is out of range.
      '2027-01-15T10:00:00+99:00',
      // An instant whose local year is below 0000 in every time zone.
      '0000-01-01T00:00:00+23:59',
    ])('forwards %s unchanged so the CLI rejects it', async (dueDate) => {
      mockJson.mockResolvedValueOnce(reminderFixture());

      await reminderRepository.createReminder({ title: 'Repeat', dueDate });

      expect(forwarded('--due')).toBe(dueDate);
    });
  });

  describe('deleteReminder', () => {
    it('issues `reminders delete --id <id>` via the plain executor', async () => {
      mockPlain.mockResolvedValueOnce('Reminder deleted successfully');

      await reminderRepository.deleteReminder('rem-99');

      expect(mockPlain).toHaveBeenCalledWith([
        'reminders',
        'delete',
        '--id=rem-99',
      ]);
    });
  });

  describe('createReminderList', () => {
    it('issues `reminders lists create --name <name> --json`', async () => {
      const listJson: ListJSON = { id: 'list-1', title: 'New List' };
      mockJson.mockResolvedValueOnce(listJson);

      const result = await reminderRepository.createReminderList('New List');

      expect(mockJson).toHaveBeenCalledWith([
        'reminders',
        'lists',
        'create',
        '--name=New List',
        '--json',
      ]);
      expect(result).toEqual({
        id: 'list-1',
        title: 'New List',
        color: undefined,
      });
    });
  });

  describe('updateReminderList', () => {
    it('resolves name→id then issues `lists update --id <id> --name <newName>`', async () => {
      const lists: ListJSON[] = [
        { id: 'list-1', title: 'Old Name' },
        { id: 'list-2', title: 'Other' },
      ];
      mockJson
        .mockResolvedValueOnce(lists)
        .mockResolvedValueOnce({ id: 'list-1', title: 'New Name' });

      const result = await reminderRepository.updateReminderList(
        'Old Name',
        'New Name',
      );

      expect(mockJson).toHaveBeenNthCalledWith(1, [
        'reminders',
        'lists',
        'list',
        '--json',
      ]);
      expect(mockJson).toHaveBeenNthCalledWith(2, [
        'reminders',
        'lists',
        'update',
        '--id=list-1',
        '--name=New Name',
        '--json',
      ]);
      expect(result.title).toBe('New Name');
    });

    it('throws CliUserError when the list name does not exist', async () => {
      mockJson.mockResolvedValueOnce([
        { id: 'list-1', title: 'Existing' },
      ] as ListJSON[]);

      await expect(
        reminderRepository.updateReminderList('Missing', 'New'),
      ).rejects.toThrow("List 'Missing' not found.");
    });
  });

  describe('deleteReminderList', () => {
    it('resolves name→id then issues `lists delete --id <id>` via plain executor', async () => {
      mockJson.mockResolvedValueOnce([
        { id: 'list-1', title: 'Trash Me' },
      ] as ListJSON[]);
      mockPlain.mockResolvedValueOnce('List deleted successfully');

      await reminderRepository.deleteReminderList('Trash Me');

      expect(mockPlain).toHaveBeenCalledWith([
        'reminders',
        'lists',
        'delete',
        '--id=list-1',
      ]);
    });
  });
});
