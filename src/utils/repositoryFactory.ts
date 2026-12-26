import type {
  ICalendarRepository,
  IReminderRepository,
} from '../types/repository.js';
import { calendarRepository } from './calendarRepository.js';
import { D1SyncClient } from './d1SyncClient.js';
import { EventEncryption } from './eventEncryption.js';
import { HttpCalendarRepository } from './httpCalendarRepository.js';
import { HttpReminderRepository } from './httpReminderRepository.js';
import { readBackendConfig } from './networkConfig.js';
import { reminderRepository } from './reminderRepository.js';

interface Repositories {
  calendar: ICalendarRepository;
  reminder: IReminderRepository;
}
let repositories: Repositories | undefined;

// Select once inside the handler's error boundary. A bad network configuration
// must never cause a write to the local calendar.
export function getRepositories(): Repositories {
  if (repositories) return repositories;
  const config = readBackendConfig(process.env);
  if (config.mode === 'cli') {
    repositories = {
      calendar: calendarRepository,
      reminder: reminderRepository,
    };
  } else {
    const client = new D1SyncClient(config);
    const codec = new EventEncryption(config.encryptionKey);
    repositories = {
      calendar: new HttpCalendarRepository(client, codec),
      reminder: new HttpReminderRepository(client, codec),
    };
  }
  return repositories;
}
