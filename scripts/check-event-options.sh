#!/usr/bin/env bash
# Inspect the argument parser only. Never invoke a command without --help.
set -euo pipefail

check_options() {
  local domain=$1 command=$2 help flag
  shift 2
  help=$(bin/event "$domain" "$command" --help)
  for flag in "$@"; do
    if ! grep -Eq -- "(^|[[:space:]])${flag}([[:space:]]|$)" <<< "$help"; then
      echo "Missing $domain $command option: $flag" >&2
      exit 1
    fi
  done
}

check_options reminders list --start --end
check_options reminders get --id
common=(
  --location --latitude --longitude --radius --proximity
  --alarm --list --no-shortcuts --json --recurrence --recurrence-interval
  --recurrence-end --recurrence-count --recurrence-days
  --recurrence-days-of-month --recurrence-months
)
check_options reminders create "${common[@]}"
check_options reminders update "${common[@]}" --add-alarm --clear-alarms --clear-recurrence --clear-location
check_options calendar get --id
check_options calendar calendars --json
check_options calendar create --url --availability
check_options calendar update --url --clear-url --availability
