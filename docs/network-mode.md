# Experimental network mode

By default, Apple Events uses the local Mac and EventKit. Network mode instead reads and writes the **last synchronized snapshot** in an existing AppleSyncKit Worker. It runs on a Node host without an Apple account or a local Swift binary. Changes reach an Apple device on its next successful sync. A successful HTTP response does not confirm delivery to a device.

## Configure one backend per process

Supply the variables below through the MCP host's protected environment. Keep credentials out of checked-in configuration, tool calls, command-line arguments and logs. Start the server with `mcp-server-apple-events --require-write-confirmation`. The existing server confirmation settings apply to both backends.

| Variable | Value |
| --- | --- |
| `EVENT_BACKEND_MODE` | Leave unset or use `cli` for local access. Use `network` to opt in. |
| `EVENT_SYNC_API_URL` | Public HTTPS origin of your trusted Worker, without a path, embedded credentials, query or fragment. |
| `EVENT_SYNC_API_TOKEN` | The Worker bearer token. The server refuses redirects. |
| `EVENT_ENCRYPTION_KEY` | The same 32-byte key as the syncing devices, in standard padded base64. |
| `EVENT_SYNC_DEVICE_ID` | Optional unique identifier for this process. Defaults to a random UUID. Use up to 128 ASCII letters, digits, periods, underscores or hyphens. |

The server validates the configuration on first repository use. Restart it to switch backends. Invalid network settings fail the tool call without falling back to local data. The server does not provision a Worker, run migrations, launch a sync or fetch a device's key.

## Compatibility and data handling

The client targets [AppleSyncKit 0.5.0](https://github.com/FradSer/apple-sync-kit/tree/718d8434021bf9f9882b7a8506019755fa98044f/worker) with the `reminders`, `reminder_lists` and `calendar_events` entities enabled. Check the deployed schema and sequence cursor migrations before use. A pull follows the server cursor through all pages and includes this client's writes. Each request has a two-minute timeout. Pushes carry at most 500 records. Rejected edits report a conflict. Refresh before retrying any ambiguous or failed write. A batch can be partially accepted.

AppleSyncKit 0.5.0 omits the event tables from its Worker package. For a fresh test database, bind D1 as `DB`, set `ENTITIES=reminders,reminder_lists,calendar_events` and apply the [event migrations](https://github.com/FradSer/apple-sync-kit/tree/8b1fa5710693e8e03d858665c89b8d4b01c51e91/worker/migrations/events) in order. Migration 0001 creates the tables and 0002 adds the `seq` column and `(seq, id)` indexes. Check the migration history before using an existing database. Running 0002 twice will fail.

For reminders and events, the server seals the private fields into the version 1 carrier in `notes` before sending the record. Those fields include notes, note-based tags and subtasks, URL, location, alarms and recurrence rules. The location trigger summary and event attendee URLs are protected too. **Titles, list and calendar names, dates, IDs, completion state and other sync metadata remain visible to the Worker.** List records are plaintext. Use the [location privacy fix](https://github.com/FradSer/event/pull/31) on every syncing device. Upgrading a client does not remove earlier data from backups.

Batch reads show `[Encrypted data unavailable]` in place of unreadable protected content. Direct lookups and edits require a readable target. Rows whose envelope and embedded IDs differ are rejected to avoid writing to a different device's record. Network mode cannot resolve device-local ID mappings.

| Tool area | Supported in network mode | Limits |
| --- | --- | --- |
| Reminders | Read, filter, create, edit, complete, reopen and delete. Tags and subtasks use the existing note format. | `targetList` is for creation only and must name an existing writable list. Use the local CLI to change time or location alarms, edit repeat rules or move reminders. A due date alone does not schedule a notification. |
| Lists | List, create, rename and delete | Rename and delete require an empty, unambiguous, mutable list. |
| Calendar | Read, filter, create, edit, change relative alarms and delete single nonrecurring records | No invitations, occurrence exceptions, future-series deletes, structured location writes or legacy event time changes. |
| Calendar catalog | Derive names and counts from synchronized events | No empty calendars, source accounts or EventKit permissions. |

## Verification before enabling writes

1. Run `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm run build:ts` and the offline tests in [the workflow](../.github/workflows/network.yml). The HTTP tests use synthetic records and a mock transport.
2. On macOS, run `bash scripts/test-event-encryption.sh` for the CryptoKit check. Pass a checkout of [the reference Swift source](https://github.com/FradSer/event/tree/4c6338bc4d8dbefa1102ad7ec74213cfb27e943f) as its argument to verify both directions against the Swift models, EventEncryptor and AppleSyncKit.
3. Use a disposable, isolated sync deployment and synthetic Apple data for acceptance. Push from the reference Mac, verify the same records through the MCP server, edit a test record, then pull on the Mac. Confirm the IDs, dates, alarms, private fields and conflict behavior before considering real records.
