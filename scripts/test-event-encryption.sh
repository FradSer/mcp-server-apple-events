#!/usr/bin/env bash
# Run after pnpm run build:ts. With no argument, use system CryptoKit.
# Pass a checkout of FradSer/event with the location privacy fix to exercise
# the corresponding Swift models, EventEncryptor and pinned AppleSyncKit.
set -euo pipefail
if (( $# > 1 )); then
  echo 'Usage: scripts/test-event-encryption.sh [event-checkout]' >&2
  exit 2
fi
if (( $# == 1 )); then
  source_dir=$(cd "$1" && pwd)
fi
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

node --input-type=module - "$work" <<'NODE'
import {readFileSync,writeFileSync} from 'node:fs';
import {EventEncryption} from './dist/utils/eventEncryption.js';
const plain=JSON.parse(readFileSync('src/utils/__fixtures__/eventEncryption.json','utf8'));
const codec=new EventEncryption(Buffer.from(Array.from({length:32},(_,i)=>i)));
const wire={reminder:codec.encryptReminder(plain.reminder),event:codec.encryptEvent(plain.event)};
writeFileSync(process.argv[2]+'/node.json',JSON.stringify({plain,wire}));
NODE

if (( $# == 1 )); then
  cp -R "$source_dir"/{Package.swift,Package.resolved,Sources,Tests} "$work/"
  cp scripts/EventEncryptionInterop.swift "$work/Tests/EventSyncTests/"
  (
    cd "$work"
    export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=1
    export GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf
    export GIT_CONFIG_VALUE_0=git@github.com:
    swift test --disable-automatic-resolution --filter EventEncryptionInteropTests
  )
else
  swiftc -parse-as-library -DCRYPTOKIT_ONLY scripts/EventEncryptionInterop.swift -o "$work/check"
  "$work/check" "$work"
fi

node --input-type=module - "$work" <<'NODE'
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {EventEncryption} from './dist/utils/eventEncryption.js';
const expected=JSON.parse(readFileSync('src/utils/__fixtures__/eventEncryption.json','utf8'));
const {plain,wire}=JSON.parse(readFileSync(process.argv[2]+'/swift.json','utf8'));
const codec=new EventEncryption(Buffer.from(Array.from({length:32},(_,i)=>i)));
if(!isDeepStrictEqual(plain,expected)) throw Error('Swift could not restore the Node fixture');
for (const row of [wire.reminder,wire.event]) {
  if(!row.notes || JSON.parse(row.notes).v!==1 ||
    ['url','location','locationTrigger','attendees','recurrenceRules','alarms'].some(k=>row[k]!=null))
    throw Error('Expected encrypted Swift fixture');
}
const restored={reminder:codec.decryptReminder(wire.reminder),event:codec.decryptEvent(wire.event)};
if(!isDeepStrictEqual(restored,expected)) throw Error('Node could not restore the Swift fixture');
console.log('Node and Swift verified both reminder and calendar carriers in both directions.');
NODE
