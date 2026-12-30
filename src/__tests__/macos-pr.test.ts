import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

describe('macOS pull request checks', () => {
  it('checks every PR with read permissions and no persisted credentials', () => {
    const workflow = readFileSync('.github/workflows/macos-pr.yml', 'utf8');
    expect(workflow).toMatch(/^on: pull_request$/m);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).not.toMatch(
      /: write\b|secrets\.|npm publish|git push|pull_request_target/,
    );
    expect(workflow.match(/persist-credentials: false/g)).toHaveLength(2);
    for (const match of workflow.matchAll(/uses: (\S+)/g)) {
      expect(match[1]).toMatch(/@[a-f0-9]{40}$/);
    }
    expect(workflow).toContain('github.event.pull_request.head.sha');
    expect(workflow).toContain('repository: FradSer/event');
    expect(workflow).toContain('git rev-parse HEAD:vendor/event');
    expect(workflow).toContain("APPLE_SIGNING_IDENTITY: '-'");
    expect(workflow).toContain(
      'pnpm install --frozen-lockfile --ignore-scripts',
    );
    const builds = workflow.split('pnpm run build:event');
    expect(builds).toHaveLength(2);
    for (const part of builds)
      expect(part).toContain('bash scripts/check-universal-event.sh');
    const check = readFileSync('scripts/check-universal-event.sh', 'utf8');
    expect(check).toContain('for arch in arm64 x86_64');
    expect(check).toContain('lipo bin/event -thin "$arch"');
    expect(check).not.toContain('-verify_arch arm64 x86_64');
    expect(workflow).toContain('actions/upload-artifact@');
  });

  it('only probes help and rejects similarly named options', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'event-help-'));
    const bin = join(cwd, 'bin');
    const verify = resolve('scripts/check-event-options.sh');
    try {
      mkdirSync(bin);
      const flags = readFileSync(verify, 'utf8').match(/--[a-z][a-z-]*/g);
      expect(flags).toEqual(
        expect.arrayContaining([
          '--alarm',
          '--add-alarm',
          '--clear-alarms',
          '--list',
          '--no-shortcuts',
          '--location',
          '--latitude',
          '--longitude',
          '--radius',
          '--proximity',
          '--clear-location',
          '--recurrence-days-of-month',
          '--clear-url',
        ]),
      );
      const supported = flags ?? [];
      const run = (options: string[], command = '') => {
        writeFileSync(
          join(bin, 'event'),
          `#!/bin/sh
test "$#" -eq 3 && test "$3" = --help || exit 9
if test -n '${command}' && test "$1 $2" != 'reminders ${command}'; then
  printf '%s\\n' '${supported.join(' ')}'
  exit 0
fi
printf '%s\\n' '${options.join(' ')}'
`,
          { mode: 0o755 },
        );
        execFileSync('/bin/bash', [verify], { cwd, stdio: 'pipe' });
      };
      run(supported);
      expect(() =>
        run(supported.map((flag) => (flag === '--alarm' ? '--alarms' : flag))),
      ).toThrow();
      const noLatitude = supported.filter((flag) => flag !== '--latitude');
      expect(() => run(noLatitude, 'create')).toThrow();
      expect(() => run(noLatitude, 'update')).toThrow();
      const noClear = supported.filter((flag) => flag !== '--clear-location');
      expect(() => run(noClear, 'update')).toThrow();
      run(noClear, 'create');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
