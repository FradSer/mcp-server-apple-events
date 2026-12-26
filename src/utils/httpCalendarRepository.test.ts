import type { EventJSON } from '../types/repository.js';
import type { D1SyncClient } from './d1SyncClient.js';
import type { EventEncryption } from './eventEncryption.js';
import { HttpCalendarRepository } from './httpCalendarRepository.js';
import { NotSupportedInThisModeError } from './networkConfig.js';

const sample = {
  id: '123',
  title: 'Meeting',
  calendar: 'Home',
  startDate: '2026-02-02 09:00:00',
  endDate: '2026-02-02 10:00:00',
  isAllDay: false,
  notes: 'sealed',
  location: null,
  url: null,
  timeZone: 'Asia/Tokyo',
  dateFormatVersion: 1,
  lastModifiedDate: '2026-01-01T00:00:00.000Z',
} satisfies EventJSON;

const setup = (rows: EventJSON[] = [sample]) => {
  const client = {
    pullAll: jest.fn(async () => rows),
    push: jest.fn(),
    delete: jest.fn(),
  };
  const codec = {
    decryptEvent: jest.fn((e: EventJSON) => {
      if (e.notes !== 'sealed') throw new Error('unreadable');
      return {
        ...e,
        notes: 'Agenda',
        location: 'Office',
        alarms: [{ relativeOffset: -60 }],
      };
    }),
    encryptEvent: jest.fn((e: EventJSON) => ({
      ...e,
      notes: 'sealed',
      location: null,
      url: null,
      alarms: null,
    })),
  };
  const repo = new HttpCalendarRepository(
    client as unknown as D1SyncClient,
    codec as unknown as EventEncryption,
  );
  return { repo, client, codec };
};

describe('network calendar', () => {
  it('uses overlapping intervals, filters decrypted notes and counts populated calendars', async () => {
    const { repo } = setup([
      sample,
      {
        ...sample,
        id: '2',
        calendar: 'Other',
        startDate: '2026-02-10',
        endDate: '2026-02-11',
        isAllDay: true,
        timeZone: null,
      },
    ]);
    const range = { startDate: '2026-02-01', endDate: '2026-02-03' };
    expect(
      (
        await repo.findEvents({
          ...range,
          search: 'GENDA',
          calendarName: 'Home',
        })
      )[0],
    ).toMatchObject({ id: '123', startDateISO: '2026-02-02T00:00:00.000Z' });
    expect(await repo.findEvents({ ...range, availability: 'busy' })).toEqual(
      [],
    );
    expect(await repo.findCalendars(range)).toEqual([
      { title: 'Home', id: 'Home', eventCount: 1 },
    ]);
    expect((await repo.findAllCalendars()).map((c) => c.title)).toEqual([
      'Home',
      'Other',
    ]);
  });
  it('does not expose ciphertext on batch errors and blocks edits to unreadable events', async () => {
    const { repo, client } = setup([
      {
        ...sample,
        notes: 'broken',
        url: 'https://example.org',
        location: 'private',
      },
    ]);
    const [visible] = await repo.findEvents({
      startDate: '2026-02-01',
      endDate: '2026-02-04',
    });
    expect(visible).toMatchObject({
      title: 'Meeting',
      notes: '[Encrypted data unavailable]',
    });
    expect(JSON.stringify(visible)).not.toMatch(/private|broken|example.org/);
    await expect(repo.findEventById('123')).rejects.toThrow();
    await expect(
      repo.updateEvent({ id: '123', title: 'Changed' }),
    ).rejects.toThrow();
    expect(client.push).not.toHaveBeenCalled();
  });
  it('sets the version, keeps all-day dates floating and only sends protected records', async () => {
    const { repo, client } = setup();
    const event = await repo.createEvent({
      title: 'Trip',
      startDate: '2026-04-01',
      endDate: '2026-04-03',
      notes: 'local only',
      alarms: [10, 10],
    });
    expect(event).toMatchObject({
      isAllDay: true,
      timeZone: null,
      dateFormatVersion: 1,
      alarms: [{ relativeOffset: -600 }],
    });
    expect(client.push).toHaveBeenCalledWith('calendar_events', [
      expect.objectContaining({ id: event.id, notes: 'sealed' }),
    ]);
    expect(JSON.stringify(client.push.mock.calls)).not.toContain('local only');
  });
  it('preserves protected fields during updates and merges alarm offsets', async () => {
    const { repo, codec } = setup();
    await repo.updateEvent({ id: '123', title: 'Renamed', addAlarms: [1, 15] });
    expect(codec.encryptEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Renamed',
        notes: 'Agenda',
        location: 'Office',
        alarms: [{ relativeOffset: -60 }, { relativeOffset: -900 }],
      }),
    );
    const moved = await repo.updateEvent({ id: '123', timeZone: 'UTC' });
    expect(moved.startDate).toBe('2026-02-02 00:00:00');
  });
  it.each([
    'UTC',
    'Asia/Tokyo',
  ])('preserves legacy wall times on a rename with stored zone %s', async (timeZone) => {
    const legacy = { ...sample, timeZone, dateFormatVersion: undefined };
    const { repo, client } = setup([legacy]);
    await repo.updateEvent({ id: sample.id, title: 'Renamed' });
    expect(client.push).toHaveBeenCalledWith('calendar_events', [
      expect.objectContaining({
        title: 'Renamed',
        timeZone,
        dateFormatVersion: undefined,
        startDate: sample.startDate,
        endDate: sample.endDate,
      }),
    ]);
    await expect(
      repo.updateEvent({ id: sample.id, startDate: '2026-02-02T09:30' }),
    ).rejects.toThrow(NotSupportedInThisModeError);
    expect(client.push).toHaveBeenCalledTimes(1);
  });
  it('accepts minute precision on creation and edits, including offsets', async () => {
    const { repo } = setup();
    const created = await repo.createEvent({
      title: 'Meeting',
      startDate: '2026-02-02T09:00',
      endDate: '2026-02-02 10:00',
      timeZone: sample.timeZone,
    });
    expect(created).toMatchObject({
      startDate: sample.startDate,
      endDate: sample.endDate,
    });
    const updated = await repo.updateEvent({
      id: sample.id,
      startDate: '2026-02-02T00:15Z',
      endDate: '2026-02-02T10:30+09:00',
    });
    expect(updated).toMatchObject({
      startDate: '2026-02-02 09:15:00',
      endDate: '2026-02-02 10:30:00',
    });
  });
  it('rejects invalid ranges, duplicate IDs and unsupported series operations before mutation', async () => {
    const { repo, client } = setup([sample, sample]);
    await expect(repo.findEventById('123')).rejects.toThrow();
    await expect(
      repo.createEvent({
        title: 'Bad',
        startDate: '2026-01-04',
        endDate: '2026-01-02',
      }),
    ).rejects.toThrow();
    await expect(repo.deleteEvent('123', 'future-events')).rejects.toThrow(
      NotSupportedInThisModeError,
    );
    await expect(repo.addAttendees('123', [])).rejects.toThrow(
      NotSupportedInThisModeError,
    );
    await expect(repo.exceptOccurrence('123', '2026-02-02')).rejects.toThrow(
      NotSupportedInThisModeError,
    );
    expect(client.delete).not.toHaveBeenCalled();
    expect(client.push).not.toHaveBeenCalled();
  });
  it('only soft-deletes a unique readable record', async () => {
    const { repo, client } = setup();
    await repo.deleteEvent('123');
    expect(client.delete).toHaveBeenCalledWith('calendar_events', '123');
    await expect(repo.deleteEvent('999')).rejects.toThrow();
    expect(client.delete).toHaveBeenCalledTimes(1);
  });
});

it('rejects mixing date-only and timed bounds before converting to wall time', async () => {
  const { repo, client } = setup();
  await expect(
    repo.createEvent({
      title: 'Mixed',
      startDate: '2027-01-01 18:00:00',
      endDate: '2027-01-02',
      timeZone: 'Asia/Tokyo',
    }),
  ).rejects.toThrow();
  await expect(
    repo.updateEvent({ id: '123', endDate: '2026-02-03' }),
  ).rejects.toThrow();
  expect(client.push).not.toHaveBeenCalled();
});
it('uses the host zone for legacy unversioned event times on every read path', async () => {
  const legacy = { ...sample, dateFormatVersion: null };
  const { repo } = setup([legacy]);
  const expected = new Date(2026, 1, 2, 9).toISOString();
  expect((await repo.findEventById('123')).startDateISO).toBe(expected);
  const unreadable = setup([{ ...legacy, notes: 'broken' }]);
  const [listed] = await unreadable.repo.findEvents({
    startDate: '2026-02-01',
    endDate: '2026-02-04',
  });
  expect(listed?.startDateISO).toBe(expected);
});

it('includes a single-day event and the last occupied day of a multi-day event', async () => {
  const single = {
    ...sample,
    isAllDay: true,
    startDate: '2026-02-04',
    endDate: '2026-02-04',
    timeZone: null,
  };
  const { repo } = setup([
    single,
    { ...single, id: '124', startDate: '2026-02-01' },
  ]);
  expect(
    await repo.findEvents({ startDate: '2026-02-04', endDate: '2026-02-04' }),
  ).toHaveLength(2);
  expect(
    (await repo.updateEvent({ id: '123', title: 'New name' })).endDate,
  ).toBe('2026-02-04');
});
it('writes a present, empty alarm list to clear alarms on the next sync', async () => {
  const { repo, codec } = setup();
  await repo.updateEvent({ id: '123', clearAlarms: true });
  expect(codec.encryptEvent).toHaveBeenCalledWith(
    expect.objectContaining({ alarms: [] }),
  );
});

it('filters a repeated wall hour by stored date without dropping the whole calendar', async () => {
  const repeated = {
    ...sample,
    startDate: '2026-11-01 01:00:00',
    endDate: '2026-11-01 01:30:00',
    timeZone: 'America/New_York',
  };
  const { repo } = setup([repeated, sample]);
  expect(
    await repo.findEvents({ startDate: '2026-02-01', endDate: '2026-02-03' }),
  ).toHaveLength(1);
  const [item] = await repo.findEvents({
    startDate: '2026-11-01',
    endDate: '2026-11-01',
  });
  expect(item?.title).toBe('Meeting');
  expect(item?.startDateISO).toBeUndefined();
});
it('rejects appending display alarms to a set the Swift sync cannot represent', async () => {
  const { repo, codec, client } = setup();
  codec.decryptEvent.mockImplementationOnce((e) => ({
    ...e,
    notes: 'secret',
    location: 'Office',
    alarms: [{ relativeOffset: 30 }],
  }));
  await expect(
    repo.updateEvent({ id: '123', addAlarms: [30] }),
  ).rejects.toThrow(NotSupportedInThisModeError);
  expect(client.push).not.toHaveBeenCalled();
});
