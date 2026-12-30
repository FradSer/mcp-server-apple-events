# Migrating to the `event` CLI backend

`mcp-server-apple-events` v1.5.0 swaps its embedded Swift binary for the
standalone [`event`](https://github.com/FradSer/event) CLI. The two projects
now share one EventKit codebase. The initial migration dropped MCP write
fields that the CLI did not expose. Calendar event alarms, URLs, and
availability, reminder recurrence, time and location alarms, and reminder list moves are now
writable through the CLI and MCP server. Read paths for other fields configured in Reminders.app or Calendar.app
continue to round-trip through this server unchanged.

This page enumerates every removed field, the rationale, and the workaround.

## How `event` ships now

`event` is vendored as a git submodule at `vendor/event`. Release builds compile
the pinned source revision into `bin/event` inside this package, exactly
mirroring the prior `bin/EventKitCLI` UX. You do **not** need to `brew install
event` separately.

**npx / Claude Desktop (recommended, zero build step)**

```bash
npx mcp-server-apple-events
```

The published npm package ships a pre-built, universal (arm64 + x86_64),
Developer ID signed and notarized `bin/event` binary. `postinstall` detects it and skips the
source build entirely — no Xcode, no submodule, no Swift toolchain required.

**Building from a git clone**

```bash
git clone --recurse-submodules https://github.com/fradser/mcp-server-apple-events.git
cd mcp-server-apple-events
pnpm install   # reuses bin/event when present
pnpm build     # compiles TypeScript and the pinned Swift source
```

If the submodule was not initialized (e.g. plain `git clone` without
`--recurse-submodules`):

```bash
git submodule update --init --recursive
pnpm build
```

Building from source (`scripts/build-event.mjs`) compiles `vendor/event`
once per architecture (`arm64-apple-macosx14.0` and `x86_64-apple-macosx14.0`,
matching `event`'s own `platforms: [.macOS(.v14)]`) and merges the two with
`lipo` into a single universal `bin/event`, then code-signs it — preferring a
`Developer ID Application` certificate from the login keychain (falls back to
ad-hoc signing with a warning) — with hardened runtime, exactly like the
retired `EventKitCLI` build did. `event`'s `Package.swift` declares one
dependency over SSH (`apple-sync-kit`); the build script rewrites that to
HTTPS for the `swift build` child process only (via scoped `GIT_CONFIG_*` env
vars), so a registered SSH key is never required.

## Dropped fields

The table groups dropped fields by MCP tool and explains the workaround for
each. All read-side data continues to round-trip through the JSON response,
so values set inside Reminders.app or Calendar.app remain visible.

### `reminders_tasks`

| Field | Action | Workaround |
| --- | --- | --- |
| `location` (reminder text) | create / update | Set the reminder's location text from Reminders.app. |
| `completionDate` | update | Use `completed: true` to mark complete (timestamp is set by EventKit automatically). |
| `startDate` | create | Set it via `update` after creation; `update` still accepts `startDate`. |
| `completed` | create | Create the reminder first, then call `update` with `completed: true`. |
| `isCompleted: false` | update | Supported — `--completed false` un-completes (requires `event` CLI >= 0.5.0, commit 564bd4b). |

Set `locationTrigger` on reminder creation or update to supply the title,
latitude and longitude of a place. The CLI uses a 100 meter radius and alerts
on entry by default. Override these with `radius` and `proximity` (`enter` or
`leave`). Use `clearLocationTrigger` on update to remove location alerts.
The CLI does not geocode addresses.

Reminder `create` and `update` accept `alarms`, an array of minutes before the
due date (`0` is at the due time). A timed reminder does not notify without one,
and alarms need a due date with a time. `update` replaces the time-based alarms
with `alarms`, appends with `addAlarms`, or removes them with `clearAlarms` or
an empty array; use only one of the three. Location alarms are not changed.
`update` with `targetList` moves the reminder to that list. Some systems and
shared lists give the moved reminder a new ID, which the response carries.

Reminder `create` and `update` accept a `recurrence` object with `frequency`
(`daily`, `weekly`, `monthly`, or `yearly`) and optional `interval`, `endDate`,
`occurrenceCount`, `daysOfWeek`, `daysOfMonth`, and `monthsOfYear`. The end date
and occurrence count are mutually exclusive. Weekdays apply to weekly, monthly,
and yearly rules. Weekdays accept English names, three-letter abbreviations, or
numbers 1–7, where Sunday is 1. Month days 1–31 apply only to monthly rules;
months 1–12 apply only to yearly rules. The end date is an inclusive local day.
A repeating reminder needs a due date. An update can retain its
existing due date. Use `clearRecurrence: true` on update to remove its rules.
The returned `recurrenceRules` remain read-only output. The vendored CLI also
accepts date-only `dueDate` values for all-day reminders.

### `reminders_lists`

| Field | Action | Workaround |
| --- | --- | --- |
| `color` | create / update | Set the list color from Reminders.app. |

### `calendar_events`

| Field | Action | Workaround |
| --- | --- | --- |
| `recurrenceRules`, `clearRecurrence` | create / update | Configure recurrence in Calendar.app. |
| `structuredLocation` | create / update | Use the plain `location` text field instead. |
| `isAllDay` | create / update | Pass dates as bare `YYYY-MM-DD` (no time) to create an all-day event; `event` infers it from the format. |
| `targetCalendar` | update | `event` cannot move an event between calendars. Delete and recreate in the target calendar. |
| `filterAccount` | read | `event` does not surface EventKit account info. Filter by `filterCalendar` instead. |
| `span` (on update) | update | Update always saves with `EKSpan.thisEvent`. `delete` still respects `span: 'this-event' | 'future-events'`. |
| `attendees` | update | **Supported — bypasses the `event` CLI.** See below. |
| `occurrenceDate` | delete | **Supported — bypasses the `event` CLI.** See below. |

#### Two writes that bypass the `event` CLI

`attendees` and `occurrenceDate` are the only `calendar_events` writes that do
not go through `bin/event`. Neither is a gap in the CLI that an upstream flag
could close — EventKit itself cannot express either one.

**`attendees` (update)** — invites addresses to an existing event.
`EKCalendarItem.attendees` is `readonly` in the macOS SDK, and there is no
attendee-mutation or invitation API anywhere in EventKit; Apple models
invitation delivery as the calendar server's job, which is why the framework
exposes a read-only `EKParticipantScheduleStatus` to observe it rather than a
method to trigger it. `event` is a pure EventKit wrapper and inherits that
limitation. The write instead goes through Calendar.app's scripting interface
(`src/utils/appleScriptAttendees.ts`) — the sdef marks attendee properties
`access="r"`, which governs mutating an *existing* attendee, but
`make new attendee ... with properties` is a creation and is permitted. Writing
the attendee locally makes iCloud's CalDAV server perform RFC 6638 scheduling
and deliver the invitation.

Consequences of that route: it needs Calendar.app, a GUI session, and an
Automation grant, so it is unsuitable for headless contexts. Attendees must be
updated alone — they travel through Calendar.app while other fields travel
through EventKit, with no shared concurrency token, so a combined update has no
safe ordering and is refused. Calendar.app can only be queried by title and
start date, so two events sharing both are refused rather than guessed between.

**`occurrenceDate` (delete)** — excepts one occurrence of a recurring series.
Every occurrence shares one EventKit identifier, and resolving it returns the
master, whose occurrence date is its own `DTSTART`. A delete with
`span: 'this-event'` can therefore only ever except the series start; aimed at
any later occurrence it writes nothing and still reports success. Supplying
`occurrenceDate` routes the write over CalDAV instead
(`src/utils/caldavOccurrence.ts`), appending an `EXDATE` that names the instant
directly. This needs iCloud credentials (`ICLOUD_APPLE_ID` plus either
`ICLOUD_APP_PASSWORD` or a Keychain entry under service `icloud-caldav-mcp`,
using an app-specific password) and an iCloud-synced event — one with no
external identifier has no CalDAV resource to locate.

Both are documented for end users in
[README.md](../README.md#available-mcp-tools).

### `calendar_calendars`

`event calendar calendars` reports every calendar for the `.event` entity from
the EventKit catalog, so a calendar that holds no event in a read window still
appears. Each entry carries the calendar `source` (which tells two same-named
calendars apart) and `allowsContentModifications` (which tells a caller
whether a write can succeed before the write is attempted).

A caller-supplied `startDate`/`endDate` window keeps the event-derived
listing, annotated with an in-range event count: counts need events, and
`event` has no per-calendar count. That path still groups by calendar title
rather than a stable EventKit identifier, so two same-named calendars collapse
into one row. The catalog listing maps `id` to the title for the same reason —
the MCP surface keys calendars by name everywhere (create, update, list
filtering).

### Single-item lookup by ID

`event calendar get --id <id>` resolves a calendar event through
`EKEventStore.event(withIdentifier:)` — the same lookup `update` and `delete`
use — so an event that can be written can always be read back, and the read
transfers one event instead of a whole window. `findEventById`
(`src/utils/calendarRepository.ts`) calls it.

`event reminders get --id <id>` now resolves one reminder directly through
EventKit. `findReminderById` (`src/utils/reminderRepository.ts`) uses this
command instead of fetching every reminder (including completed items) and
filtering the collection in TypeScript. Both by-id paths now return the CLI's
typed not-found error without a second scan.

## Notes-field conventions are unchanged

Tags (`[#tag]`) and subtasks (`---SUBTASKS---…---END SUBTASKS---`) continue to
live in the reminder notes field and are parsed/written by TypeScript code
(`src/utils/tagUtils.ts`, `src/utils/subtaskUtils.ts`). The server deliberately
does **not** call `event reminders create --tags <…>` or `--parentTitle <…>`,
so the optional AdvancedReminderEdit Shortcut is not required and existing
user reminders with the current notes format keep round-tripping unchanged.

Bracket tags and standalone subtask section markers are scanned with
forward-only cursors. Repeated opening markers without a closing marker do
not trigger overlapping suffix searches. Unterminated metadata stays in the
notes, and subtask sections continue to accept LF and CRLF line endings.

## Restoring a dropped feature

If a missing field is blocking you, the most direct path is to file an issue
against `event` (<https://github.com/FradSer/event/issues>) — once a flag
lands there, restoring it in this server is an additive change: drop the
deletion from `src/validation/schemas.ts` and pass the new flag through
`src/utils/reminderRepository.ts` or `src/utils/calendarRepository.ts`.
