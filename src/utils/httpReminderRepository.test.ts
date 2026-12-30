import type { ListJSON, ReminderJSON } from '../types/repository.js';
import type { D1SyncClient } from './d1SyncClient.js';
import { EventEncryption } from './eventEncryption.js';
import { HttpReminderRepository } from './httpReminderRepository.js';
import { NotSupportedInThisModeError } from './networkConfig.js';

jest.mock('./eventCli.js', () => ({}));

type Row = ReminderJSON & { isFlagged: boolean };
type List = ListJSON & { isImmutable: boolean };
const row = (changes: Partial<Row> = {}): Row => ({
  id: 'r1',
  title: 'Report',
  isCompleted: false,
  isFlagged: true,
  list: 'Work',
  notes: null,
  url: null,
  dueDate: null,
  priority: 0,
  locationTrigger: null,
  ...changes,
});
const work: List = {
  id: 'l1',
  title: 'Work',
  isImmutable: false,
  color: '#123456',
};
const geo = {
  title: 'Home',
  latitude: 1,
  longitude: 2,
  proximity: 'enter' as const,
};
const privateNotes =
  'draft [#team] #urgent\n---SUBTASKS---\n[x] {a1} Done\n[ ] {b2} Send\n---END SUBTASKS---';

function fixture(reminders: Row[] = [], lists: List[] = [work]) {
  const client = {
    pullAll: jest.fn(async (entity: string) =>
      entity === 'reminders' ? reminders : lists,
    ),
    push: jest.fn(
      async (_entity: string, _items: (ReminderJSON | ListJSON)[]) => {},
    ),
    delete: jest.fn(async (_entity: string, _id: string) => {}),
  };
  // Opaque fixture handles stand in for ciphertext. No keys or accounts.
  const payloads = new Map<string, ReminderJSON>();
  const encryption = {
    encryptReminder: jest.fn((value: ReminderJSON): ReminderJSON => {
      const notes = `sealed-${payloads.size}`;
      payloads.set(notes, value);
      return {
        ...value,
        notes,
        location: null,
        url: null,
        alarms: null,
        recurrenceRules: null,
        locationTrigger: null,
      };
    }),
    decryptReminder: jest.fn((value: ReminderJSON) => {
      if (value.notes === 'corrupt') throw new Error('Private failure: SECRET');
      return payloads.get(value.notes ?? '') ?? value;
    }),
  };
  const repository = new HttpReminderRepository(
    client as unknown as D1SyncClient,
    encryption as unknown as EventEncryption,
  );
  const seal = (value: Row) => encryption.encryptReminder(value) as Row;
  return { client, encryption, repository, seal };
}

describe('D1 reminder reads', () => {
  it('decrypts before filtering and derives the same tags, subtasks and alarms as the CLI', async () => {
    const reminders: Row[] = [];
    const { repository, seal } = fixture(reminders);
    reminders.push(
      seal(
        row({
          notes: privateNotes,
          alarms: [{ locationTrigger: geo }],
          recurrenceRules: [{ frequency: 'weekly' }],
          priority: 1,
        }),
      ),
      row({ id: 'r2', isCompleted: true }),
      row({ id: 'r3', list: 'Home' }),
    );
    const result = await repository.findReminders({
      search: 'DRAFT',
      list: 'Work',
      priority: 'high',
      recurring: true,
      locationBased: true,
      tags: ['team', 'urgent'],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      tags: ['team', 'urgent'],
      locationTrigger: geo,
      subtaskProgress: { completed: 1, total: 2, percentage: 50 },
    });
    expect(await repository.findReminderById('r1')).toEqual(result[0]);
    expect(await repository.findReminders()).toHaveLength(2);
    expect(
      await repository.findReminders({ showCompleted: true }),
    ).toHaveLength(3);
    expect(await repository.findReminders({ tags: ['missing'] })).toEqual([]);
    expect(
      await repository.findReminders({ dueWithin: 'no-date' }),
    ).toHaveLength(2);
  });

  it('bounds due dates by local calendar days with an exclusive end and 14-day default', async () => {
    const { repository } = fixture([
      row({ id: 'start', dueDate: '2028-02-15' }),
      row({ id: 'inside', dueDate: '2028-02-28 23:59:59' }),
      row({ id: 'end', dueDate: '2028-02-29' }),
      row({ id: 'bad', dueDate: '2028-02-31' }),
      row({ id: 'none' }),
    ]);
    for (const filters of [
      { startDate: '2028-02-15' },
      { endDate: '2028-02-29' },
      { startDate: '2028-02-15T16:00:00', endDate: '2028-02-29' },
    ]) {
      expect(
        (await repository.findReminders(filters)).map((r) => r.id),
      ).toEqual(['start', 'inside']);
    }
    await expect(
      repository.findReminders({ startDate: '2028-02-31' }),
    ).rejects.toThrow();
    await expect(
      repository.findReminders({
        startDate: '2028-03-01',
        endDate: '2028-02-29',
      }),
    ).rejects.toThrow();
  });

  it('retains a valid Tokyo due day across a gap on the filtering host', async () => {
    const { repository } = fixture([
      row({ timeZone: 'Asia/Tokyo', dueDate: '2026-03-08 02:30:00' }),
    ]);
    jest.useFakeTimers({ now: new Date(2026, 2, 8, 12) });
    try {
      const today = await repository.findReminders({ dueWithin: 'today' });
      const window = await repository.findReminders({
        startDate: '2026-03-08T02:00',
        endDate: '2026-03-09',
      });
      expect(window).toHaveLength(1);
      expect(today).toEqual(window);
      expect(today[0]?.dueDate).toBe('2026-03-08 02:30:00');
    } finally {
      jest.useRealTimers();
    }
  });

  it('redacts only failed batch rows, never logs their data or uses a redaction for a write', async () => {
    const damaged = row({
      notes: 'corrupt',
      url: 'SECRET',
      location: 'SECRET',
      locationTrigger: geo,
      alarms: [{ locationTrigger: geo }],
      recurrenceRules: [{ frequency: 'weekly' }],
      dueDate: '2028-01-01',
    });
    const { repository, client } = fixture([
      damaged,
      row({ id: 'ok', notes: 'visible' }),
    ]);
    const warn = jest.spyOn(console, 'warn');
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const batch = await repository.findReminders();
      expect(batch).toHaveLength(2);
      expect(batch[0]).toMatchObject({
        id: 'r1',
        title: 'Report',
        list: 'Work',
        dueDate: '2028-01-01',
        notes: '[Encrypted data unavailable]',
      });
      expect(batch[1]?.notes).toBe('visible');
      expect(JSON.stringify(batch)).not.toMatch(/SECRET|corrupt|Home|weekly/);
      expect(await repository.findReminders({ locationBased: true })).toEqual(
        [],
      );
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
    await expect(repository.findReminderById('r1')).rejects.toThrow(/decrypt/i);
    await expect(
      repository.updateReminder({ id: 'r1', notes: 'replace' }),
    ).rejects.toThrow(/decrypt/i);
    await expect(repository.deleteReminder('r1')).rejects.toThrow(/decrypt/i);
    expect(client.push).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });
});

describe('D1 reminder writes', () => {
  it('round-trips the real carrier through a mocked store without losing note metadata', async () => {
    const records: Row[] = [];
    const { client } = fixture(records);
    const codec = new EventEncryption(Buffer.alloc(32, 7));
    const repository = new HttpReminderRepository(
      client as unknown as D1SyncClient,
      codec,
    );
    const created = await repository.createReminder({
      title: 'Report',
      list: 'Work',
      notes: privateNotes,
      url: 'https://example.org',
    });
    const sealed = client.push.mock.calls[0]?.[1][0] as Row;
    expect(JSON.stringify(sealed)).not.toMatch(/urgent|Send|example.org/);
    expect(sealed.isFlagged).toBe(false);
    records.push(sealed);
    const result = await repository.findReminderById(created.id);
    expect(result.tags).toEqual(['team', 'urgent']);
    expect(result.subtasks?.[1]?.title).toBe('Send');
    await repository.updateReminder({ id: created.id, priority: 1 });
    const edited = client.push.mock.calls[1]?.[1][0] as Row;
    expect(codec.decryptReminder(edited)).toMatchObject({
      notes: privateNotes,
      url: 'https://example.org',
      priority: 1,
    });
  });

  it('interprets an explicit timestamp in the existing reminder time zone and leaves date-only values floating', async () => {
    const { repository } = fixture([row({ timeZone: 'Asia/Tokyo' })]);
    const updated = await repository.updateReminder({
      id: 'r1',
      startDate: '2028-01-01',
      dueDate: '2028-01-01T18:15:00Z',
    });
    expect(updated.startDate).toBe('2028-01-01');
    expect(updated.dueDate).toBe('2028-01-02 03:15:00');
  });

  it('keeps Tokyo wall times valid during the New York spring gap', async () => {
    const { repository } = fixture([row({ timeZone: 'Asia/Tokyo' })]);
    const updated = await repository.updateReminder({
      id: 'r1',
      startDate: '2026-03-08T02:15',
      dueDate: '2026-03-08 02:30:00',
    });
    expect(updated).toMatchObject({
      timeZone: 'Asia/Tokyo',
      startDate: '2026-03-08 02:15:00',
      dueDate: '2026-03-08 02:30:00',
    });
  });

  it.each([
    '2026-03-08T02:30',
    '2026-11-01T01:30',
  ])('rejects missing or repeated New York wall time %s before saving', async (dueDate) => {
    const { repository, client } = fixture([
      row({ timeZone: 'America/New_York' }),
    ]);
    await expect(
      repository.updateReminder({ id: 'r1', dueDate }),
    ).rejects.toThrow();
    expect(client.push).not.toHaveBeenCalled();
  });

  it('checks the year after converting a timestamp to the reminder zone', async () => {
    const { repository, client } = fixture([row({ timeZone: 'Asia/Tokyo' })]);
    await expect(
      repository.updateReminder({ id: 'r1', dueDate: '2100-12-31T19:00Z' }),
    ).rejects.toThrow('Invalid reminder date.');
    expect(client.push).not.toHaveBeenCalled();
  });

  it('creates the Swift shape and pushes only the encrypted representation', async () => {
    const { repository, client } = fixture();
    const result = await repository.createReminder({
      title: 'Review',
      notes: privateNotes,
      dueDate: '2028-05-10T10:15',
      url: 'https://example.org',
    });
    expect(result).toMatchObject({
      title: 'Review',
      notes: privateNotes,
      isCompleted: false,
      isFlagged: false,
      dueDate: '2028-05-10 10:15:00',
      list: 'Reminders',
      priority: 0,
      id: expect.stringMatching(/^[\da-f-]{36}$/i),
      lastModifiedDate: result.creationDate,
    });
    expect(client.push).toHaveBeenCalledWith('reminders', [
      expect.objectContaining({ id: result.id, notes: 'sealed-0' }),
    ]);
    expect(JSON.stringify(client.push.mock.calls)).not.toMatch(
      /draft|team|example.org|SUBTASKS/,
    );
  });

  it('updates only requested fields and preserves opaque Swift metadata across completion changes', async () => {
    const rows: Row[] = [];
    const { repository, client, seal } = fixture(rows);
    const original = row({
      priority: 5,
      notes: privateNotes,
      creationDate: '2027-01-10T08:00:00Z',
      externalId: 'remote',
      url: 'https://example.org',
      locationTrigger: geo,
      alarms: [{ relativeOffset: -300 }],
      recurrenceRules: [{ frequency: 'weekly', interval: 2 }],
    });
    rows.push(seal(original));
    const updated = await repository.updateReminder({
      id: 'r1',
      newTitle: 'Reviewed',
      isCompleted: true,
      priority: 0,
      startDate: '2028-02-29',
    });
    expect(updated).toMatchObject({
      ...original,
      title: 'Reviewed',
      priority: 0,
      startDate: '2028-02-29',
      isCompleted: true,
      completionDate: updated.lastModifiedDate,
    });
    expect(updated.lastModifiedDate).toBeTruthy();
    expect(JSON.stringify(client.push.mock.calls)).not.toMatch(
      /Home|draft|weekly|example.org|relativeOffset/,
    );
    rows[0] = seal(updated as Row);
    const reopened = await repository.updateReminder({
      id: 'r1',
      isCompleted: false,
      notes: '',
    });
    expect(reopened).toMatchObject({
      isCompleted: false,
      completionDate: null,
      notes: '',
    });
    await repository.deleteReminder('r1');
    expect(client.delete).toHaveBeenCalledWith('reminders', 'r1');
  });

  it('refuses unsupported fields, invalid dates and empty updates without pushing', async () => {
    const { repository, client } = fixture([row()]);
    const recurrence = { frequency: 'daily' } as const;
    await expect(
      repository.createReminder({
        title: 'x',
        dueDate: '2028-02-01 08:00:00',
        alarms: [0],
      }),
    ).rejects.toBeInstanceOf(NotSupportedInThisModeError);
    await expect(
      repository.updateReminder({ id: 'r1', addAlarms: [10080] }),
    ).rejects.toBeInstanceOf(NotSupportedInThisModeError);
    await expect(
      repository.createReminder({ title: 'x', recurrence }),
    ).rejects.toBeInstanceOf(NotSupportedInThisModeError);
    await expect(
      repository.updateReminder({ id: 'r1', clearRecurrence: true }),
    ).rejects.toBeInstanceOf(NotSupportedInThisModeError);
    const unsafe = { id: 'r1', newTitle: 'x', list: 'other' };
    await expect(repository.updateReminder(unsafe)).rejects.toBeInstanceOf(
      NotSupportedInThisModeError,
    );
    await expect(
      repository.createReminder({
        title: 'x',
        dueDate: '2028-02-31T09:00:00Z',
      }),
    ).rejects.toThrow();
    await expect(repository.updateReminder({ id: 'r1' })).rejects.toThrow();
    expect(client.push).not.toHaveBeenCalled();
  });

  it('rejects ambiguous and missing ids before mutation', async () => {
    for (const records of [[], [row(), row()]]) {
      const { repository, client } = fixture(records);
      await expect(
        repository.updateReminder({ id: 'r1', notes: 'x' }),
      ).rejects.toThrow();
      await expect(repository.deleteReminder('r1')).rejects.toThrow();
      expect(client.push).not.toHaveBeenCalled();
      expect(client.delete).not.toHaveBeenCalled();
    }
  });

  it('does not push when sealing fails or leaves private fields exposed', async () => {
    const { repository, encryption, client } = fixture();
    encryption.encryptReminder.mockImplementationOnce(() => {
      throw new Error('SECRET');
    });
    await expect(
      repository.createReminder({ title: 'x', notes: privateNotes }),
    ).rejects.toThrow(/encrypt/i);
    encryption.encryptReminder.mockImplementationOnce((value) => ({
      ...value,
      location: null,
      url: null,
      alarms: null,
      recurrenceRules: null,
      locationTrigger: null,
    }));
    await expect(
      repository.createReminder({ title: 'x', notes: privateNotes }),
    ).rejects.toThrow(/encrypt/i);
    expect(client.push).not.toHaveBeenCalled();
  });
});

describe('D1 reminder lists', () => {
  it('uses list ids, keeps colors, and creates mutable lists', async () => {
    const { repository, client } = fixture();
    expect(await repository.findAllLists()).toEqual([
      { id: 'l1', title: 'Work', color: '#123456' },
    ]);
    const created = await repository.createReminderList('Home');
    expect(client.push).toHaveBeenCalledWith('reminder_lists', [
      expect.objectContaining({
        id: created.id,
        title: 'Home',
        isImmutable: false,
      }),
    ]);
    const renamed = await repository.updateReminderList('Work', 'Team');
    expect(renamed).toEqual({ id: 'l1', title: 'Team', color: '#123456' });
    expect(client.push).toHaveBeenCalledWith('reminder_lists', [
      { ...work, title: 'Team' },
    ]);
    await repository.deleteReminderList('Work');
    expect(client.delete).toHaveBeenCalledWith('reminder_lists', 'l1');
  });

  it('rejects nonempty, immutable, duplicate and missing targets', async () => {
    for (const test of [
      fixture([row({ isCompleted: true })]),
      fixture([], [{ ...work, isImmutable: true }]),
      fixture([], [work, { ...work, id: 'l2' }]),
      fixture([], [work, { ...work, title: 'Duplicate ID' }]),
      fixture([], [work, { ...work, title: 'work', id: 'l2' }]),
      fixture([], []),
    ]) {
      await expect(
        test.repository.updateReminderList('Work', 'Team'),
      ).rejects.toThrow();
      await expect(
        test.repository.deleteReminderList('Work'),
      ).rejects.toThrow();
      expect(test.client.push).not.toHaveBeenCalled();
      expect(test.client.delete).not.toHaveBeenCalled();
    }
  });

  it('does not create duplicate titles or overwrite an existing list on rename', async () => {
    const { repository, client } = fixture(
      [],
      [work, { ...work, id: 'l2', title: 'Team' }],
    );
    await expect(repository.createReminderList('Work')).rejects.toThrow();
    await expect(
      repository.updateReminderList('Work', 'Team'),
    ).rejects.toThrow();
    expect(client.push).not.toHaveBeenCalled();
  });
});
