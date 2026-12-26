import { createCipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { EventJSON, ReminderJSON } from '../types/repository.js';
import { EventEncryption } from './eventEncryption.js';

// Public, synthetic test vector. No environment lookups or account data.
const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const { reminder, event } = JSON.parse(
  readFileSync('src/utils/__fixtures__/eventEncryption.json', 'utf8'),
) as { reminder: ReminderJSON; event: EventJSON };
const crypto = new EventEncryption(key);

function legacyNotes(payload: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('fixture-r1|2027-02-02 10:15:00'));
  const combined = Buffer.concat([
    iv,
    cipher.update(JSON.stringify(payload)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return JSON.stringify({
    v: 1,
    p: combined.toString('base64'),
    i: iv.toString('base64'),
  });
}

describe('AppleSyncKit v1 carrier', () => {
  it('seals all private fields using fresh nonces without mutating records', () => {
    const sealed = crypto.encryptReminder(reminder);
    expect(crypto.decryptReminder(sealed)).toEqual(reminder);
    expect(crypto.encryptReminder(reminder).notes).not.toEqual(sealed.notes);
    const encoded = JSON.stringify(sealed);
    for (const value of [
      '合成提醒',
      'example.invalid',
      'Private location',
      '12.345',
      'Synthetic geofence',
      'monthly',
      'relativeOffset',
    ]) {
      expect(encoded).not.toContain(value);
    }
    const carrier = JSON.parse(sealed.notes ?? '');
    expect(carrier.v).toEqual(1);
    const nonce = Buffer.from(carrier.i, 'base64');
    expect(nonce).toHaveLength(12);
    expect(Buffer.from(carrier.p, 'base64').subarray(0, 12)).toEqual(nonce);
  });

  it('restores URL-only event participants and uses creation time as fallback AAD', () => {
    const sealed = crypto.encryptEvent(event);
    expect(crypto.decryptEvent(sealed)).toEqual(event);
    const encoded = JSON.stringify(sealed);
    for (const value of [
      '合成日历',
      'example.invalid',
      'Synthetic meeting room',
      'weekly',
      'relativeOffset',
    ]) {
      expect(encoded).not.toContain(value);
    }
    expect(() =>
      crypto.decryptEvent({ ...sealed, creationDate: 'modified' }),
    ).toThrow('decryption');
  });

  it('requires a key, keeps its own copy and never includes private data in errors', () => {
    for (const bad of [
      null,
      undefined,
      'secret',
      Buffer.alloc(31),
      Buffer.alloc(33),
    ]) {
      expect(() => new EventEncryption(bad as Buffer)).toThrow('32-byte');
    }
    const copy = Buffer.from(key);
    const instance = new EventEncryption(copy);
    copy.fill(0);
    const sealed = instance.encryptReminder(reminder);
    expect(crypto.decryptReminder(sealed)).toEqual(reminder);
    expect(JSON.stringify(instance)).toEqual('{}');
    for (const change of [
      { id: 'private id' },
      { lastModifiedDate: 'private date' },
    ]) {
      expect(() => crypto.decryptReminder({ ...sealed, ...change })).toThrow(
        /^Event decryption failed\.$/,
      );
    }
    expect(() =>
      new EventEncryption(Buffer.alloc(32)).decryptReminder(sealed),
    ).toThrow('decryption');
  });

  it('handles absent dates, ordinary legacy text and empty payloads', () => {
    const bare = {
      ...event,
      notes: null,
      url: null,
      location: null,
      creationDate: undefined,
      recurrenceRules: undefined,
      alarms: undefined,
      attendees: undefined,
    };
    expect(crypto.encryptEvent(bare)).toEqual(bare);
    const text = { ...bare, notes: '{"label":"not a carrier"}' };
    expect(crypto.decryptEvent(text)).toEqual(text);
    expect(crypto.decryptEvent(crypto.encryptEvent(text))).toEqual(text);
    const geofenceOnly = {
      ...reminder,
      notes: null,
      url: null,
      location: null,
      alarms: undefined,
      recurrenceRules: undefined,
    };
    expect(crypto.decryptReminder(geofenceOnly)).toEqual(geofenceOnly);
    expect(
      crypto.decryptReminder(crypto.encryptReminder(geofenceOnly)),
    ).toEqual(geofenceOnly);
  });

  it('writes Swift-required defaults without losing explicit false or empty values', () => {
    const minimal: ReminderJSON = {
      id: 'minimal',
      title: 'Reminder',
      list: 'A',
      isCompleted: false,
      priority: 0,
      dueDate: null,
      notes: '',
      url: null,
      alarms: [],
      recurrenceRules: [{ frequency: 'yearly' }],
      locationTrigger: {
        title: 'Test',
        latitude: 0,
        longitude: 0,
        proximity: 'enter',
      },
    };
    const restored = crypto.decryptReminder(crypto.encryptReminder(minimal));
    expect(restored).toMatchObject({
      isFlagged: false,
      notes: '',
      alarms: [],
      locationTrigger: { radius: 100, latitude: 0, longitude: 0 },
      recurrenceRules: [{ frequency: 'yearly', interval: 1 }],
    });
    const flagged = { ...minimal, isFlagged: true };
    expect(crypto.encryptReminder(flagged)).toHaveProperty('isFlagged', true);
  });

  it('rejects malformed, unsupported, nested and unauthenticated carriers', () => {
    const sealed = crypto.encryptReminder(reminder);
    const { v, p, i } = JSON.parse(sealed.notes ?? '');
    for (const candidate of [
      { v: 2, p, i },
      { v, p, i: 42 },
      { v, p },
      { v, p, i, extra: true },
      { v, p: '', i },
      { v, p: `${p}!`, i },
      { v, p, i: Buffer.alloc(12).toString('base64') },
      { v, p: Buffer.alloc(28).toString('base64'), i },
    ]) {
      const notes = JSON.stringify(candidate);
      expect(() => crypto.decryptReminder({ ...sealed, notes })).toThrow(
        'decryption',
      );
    }
    const wire = Buffer.from(p, 'base64');
    wire[wire.length - 1] = wire[wire.length - 1]! ^ 1;
    expect(() =>
      crypto.decryptReminder({
        ...sealed,
        notes: JSON.stringify({ v, i, p: wire.toString('base64') }),
      }),
    ).toThrow('decryption');
    expect(() =>
      crypto.decryptReminder({ ...sealed, notes: '{"v":1,"p":' }),
    ).toThrow('decryption');
    expect(() => crypto.encryptReminder(sealed)).toThrow('encryption');
    expect(() =>
      crypto.decryptReminder({
        ...sealed,
        notes: legacyNotes({ newField: 'secret' }),
      }),
    ).toThrow('decryption');
  });

  it('prefers authenticated trigger fields and retains legacy plaintext when absent', () => {
    const old = {
      ...reminder,
      notes: legacyNotes({ notes: 'legacy' }),
      url: null,
      alarms: null,
    };
    expect(crypto.decryptReminder(old).locationTrigger).toEqual(
      reminder.locationTrigger,
    );
    const stale = {
      ...old,
      locationTrigger: null,
      notes: legacyNotes({ alarms: reminder.alarms }),
    };
    expect(crypto.decryptReminder(stale).locationTrigger).toEqual(
      reminder.locationTrigger,
    );
    const trigger = { ...reminder.locationTrigger, title: 'explicit' };
    const explicit = {
      ...stale,
      notes: legacyNotes({ locationTrigger: trigger, alarms: reminder.alarms }),
    };
    expect(crypto.decryptReminder(explicit).locationTrigger).toEqual(trigger);
    const uploaded = JSON.stringify(
      crypto.encryptReminder(crypto.decryptReminder(old)),
    );
    expect(uploaded).not.toContain('Synthetic geofence');
  });

  it('prevents plaintext leaks and lossy writes when a field has no Swift representation', () => {
    for (const field of [
      { structuredLocation: { title: 'private' } },
      { organizer: { url: 'private' } },
      { attendees: [{ url: 'mailto:x@example.invalid', name: 'private' }] },
      { futureField: 'private' },
    ]) {
      expect(() => crypto.encryptEvent({ ...event, ...field })).toThrow(
        /^Event encryption failed\.$/,
      );
    }
    const unknown = {
      ...crypto.encryptReminder(reminder),
      futureField: 'private',
    };
    const restored = crypto.decryptReminder(unknown);
    expect(restored).toHaveProperty('futureField', 'private');
    expect(() => crypto.encryptReminder(restored)).toThrow('encryption');
  });
});
