import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { z } from 'zod/v3';
import type { EventJSON, ReminderJSON } from '../types/repository.js';

// The v1 wire format is defined by AppleSyncKit's EncryptionService and
// EncryptedCarrier. EventSync's EventEncryptor defines the private fields.
// Keep writes strict: copying the rest of an arbitrary object into the public
// record risks exposing a new private field. Don't discard unknown fields.
const text = z.string();
const integer = z.number().int().safe();
const trigger = z
  .object({
    title: text,
    latitude: z.number().finite(),
    longitude: z.number().finite(),
    radius: z.number().finite().positive().default(100),
    proximity: z.enum(['enter', 'leave']),
  })
  .strict();
const alarm = z
  .object({
    relativeOffset: z.number().finite().nullish(),
    absoluteDate: text.nullish(),
    locationTrigger: trigger.nullish(),
    alarmType: text.nullish(),
  })
  .strict();
const rule = z
  .object({
    frequency: z.enum([
      'minutely',
      'hourly',
      'daily',
      'weekly',
      'monthly',
      'yearly',
    ]),
    interval: integer.default(1),
    endDate: text.nullish(),
    occurrenceCount: integer.nullish(),
    daysOfWeek: text.array().nullish(),
    daysOfMonth: integer.array().nullish(),
    monthsOfYear: integer.array().nullish(),
    weeksOfYear: integer.array().nullish(),
    daysOfYear: integer.array().nullish(),
    setPositions: integer.array().nullish(),
  })
  .strict();
const privateFields = {
  notes: text.nullish(),
  url: text.nullish(),
  location: text.nullish(),
  alarms: alarm.array().nullish(),
  recurrenceRules: rule.array().nullish(),
};
const reminderPayload = z
  .object({ ...privateFields, locationTrigger: trigger.nullish() })
  .strict();
const eventPayload = z
  .object({ ...privateFields, attendees: text.array().nullish() })
  .strict();

const common = {
  id: text.min(1),
  title: text,
  timeZone: text.nullish(),
  creationDate: text.nullish(),
  lastModifiedDate: text.nullish(),
};
const reminderRecord = reminderPayload.extend({
  ...common,
  list: text,
  isCompleted: z.boolean(),
  isFlagged: z.boolean().default(false),
  priority: integer,
  dueDate: text.nullish().default(null),
  startDate: text.nullish(),
  completionDate: text.nullish(),
  externalId: text.nullish(),
});
const absent = z.null().optional();
const eventRecord = z
  .object({
    ...common,
    ...privateFields,
    calendar: text,
    startDate: text,
    endDate: text,
    isAllDay: z.boolean(),
    status: text.nullish(),
    availability: text.nullish(),
    dateFormatVersion: integer.nullish(),
    // v1 carries URLs only. Swift ignores additional fields and would lose
    // them on a subsequent sync, so refuse to rewrite such records.
    attendees: z
      .object({
        url: text.min(1),
        name: absent,
        status: absent,
        role: absent,
        type: absent,
        isCurrentUser: absent,
      })
      .strict()
      .array()
      .nullish(),
    structuredLocation: absent,
    organizer: absent,
    isDetached: absent,
    occurrenceDate: absent,
    externalId: absent,
  })
  .strict();

const carrier = z.object({ v: z.literal(1), p: text, i: text }).strict();
type Carrier = z.infer<typeof carrier>;
type Row = ReminderJSON | EventJSON;

function parseCarrier(notes: string | null | undefined): Carrier | undefined {
  if (notes == null) return;
  if (typeof notes !== 'string') throw new Error();
  if (!notes.trimStart().startsWith('{')) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(notes);
  } catch {
    // A truncated or badly encoded carrier must never become ordinary notes.
    if (/"[vpi]"\s*:/.test(notes)) throw new Error();
    return;
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    ('v' in parsed || ('p' in parsed && 'i' in parsed))
  ) {
    return carrier.parse(parsed);
  }
  return undefined;
}

function decode(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error();
  return bytes;
}

function aad(row: Row): Buffer {
  const date = row.lastModifiedDate ?? row.creationDate ?? '';
  if (typeof row.id !== 'string' || !row.id || typeof date !== 'string')
    throw new Error();
  return Buffer.from(`${row.id}|${date}`, 'utf8');
}

// Never let a parser's input, an OpenSSL diagnostic, or a record ID reach
// clients through an exception. Callers decide whether to abort a batch.
function checked<T>(operation: 'encryption' | 'decryption', body: () => T): T {
  try {
    return body();
  } catch {
    throw new Error(`Event ${operation} failed.`);
  }
}

export class EventEncryption {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (!Buffer.isBuffer(key) || key.length !== 32)
      throw new Error('Event encryption requires a 32-byte key.');
    this.#key = Buffer.from(key);
  }

  #seal(row: Row, values: Record<string, unknown>): string | null {
    if (parseCarrier(row.notes)) throw new Error();
    const fields = Object.entries(values).filter(([, value]) => value != null);
    if (fields.length === 0) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(aad(row));
    const json = JSON.stringify(Object.fromEntries(fields));
    // CryptoKit SealedBox.combined includes the nonce even though the
    // carrier also sends it separately in i.
    const combined = Buffer.concat([
      iv,
      cipher.update(json, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return JSON.stringify({
      v: 1,
      p: combined.toString('base64'),
      i: iv.toString('base64'),
    });
  }

  #open(row: Row, box: Carrier): unknown {
    const combined = decode(box.p);
    const iv = decode(box.i);
    if (
      iv.length !== 12 ||
      combined.length <= 28 ||
      !iv.equals(combined.subarray(0, 12))
    )
      throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
    decipher.setAAD(aad(row));
    decipher.setAuthTag(combined.subarray(-16));
    const bytes = Buffer.concat([
      decipher.update(combined.subarray(12, -16)),
      decipher.final(),
    ]);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }

  encryptReminder(row: ReminderJSON): ReminderJSON {
    return checked('encryption', () => {
      const {
        notes,
        url,
        location,
        alarms,
        recurrenceRules,
        locationTrigger,
        ...metadata
      } = reminderRecord.parse(row);
      return {
        ...metadata,
        notes: this.#seal(row, {
          notes,
          url,
          location,
          alarms,
          recurrenceRules,
          locationTrigger,
        }),
        url: null,
        location: null,
        locationTrigger: null,
      };
    });
  }

  decryptReminder(row: ReminderJSON): ReminderJSON {
    return checked('decryption', () => {
      const box = parseCarrier(row.notes);
      if (!box) return row;
      const payload = reminderPayload.parse(this.#open(row, box));
      return {
        ...row,
        notes: payload.notes ?? null,
        url: payload.url ?? row.url,
        location: payload.location ?? row.location,
        alarms: payload.alarms ?? row.alarms,
        recurrenceRules: payload.recurrenceRules ?? row.recurrenceRules,
        // Pre-fix Swift writers exposed the summary outside the carrier.
        locationTrigger:
          payload.locationTrigger ??
          payload.alarms?.find((a) => a.locationTrigger)?.locationTrigger ??
          row.locationTrigger,
      };
    });
  }

  encryptEvent(row: EventJSON): EventJSON {
    return checked('encryption', () => {
      const {
        notes,
        url,
        location,
        alarms,
        recurrenceRules,
        attendees,
        ...metadata
      } = eventRecord.parse(row);
      return {
        ...metadata,
        notes: this.#seal(row, {
          notes,
          url,
          location,
          alarms,
          recurrenceRules,
          attendees: attendees?.map((a) => a.url),
        }),
        url: null,
        location: null,
      };
    });
  }

  decryptEvent(row: EventJSON): EventJSON {
    return checked('decryption', () => {
      const box = parseCarrier(row.notes);
      if (!box) return row;
      const payload = eventPayload.parse(this.#open(row, box));
      return {
        ...row,
        notes: payload.notes ?? null,
        url: payload.url ?? row.url,
        location: payload.location ?? row.location,
        alarms: payload.alarms ?? row.alarms,
        recurrenceRules: payload.recurrenceRules ?? row.recurrenceRules,
        attendees: payload.attendees?.map((url) => ({ url })) ?? row.attendees,
      };
    });
  }
}
