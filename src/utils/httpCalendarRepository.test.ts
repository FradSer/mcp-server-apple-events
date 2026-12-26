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
