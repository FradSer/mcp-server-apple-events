import { readFileSync } from 'node:fs';
import path from 'node:path';

const packageJsonPath = path.resolve(process.cwd(), 'package.json');
const releaseWorkflowPath = path.resolve(
  process.cwd(),
  '.github/workflows/release.yml',
);

describe('release package contents', () => {
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  const releaseWorkflow = readFileSync(releaseWorkflowPath, 'utf8');

  it('ships the pre-built event binary and its source-build fallback', () => {
    expect(packageJson.files).toContain('bin/event');
    expect(packageJson.files).toContain('scripts/postinstall.mjs');
    expect(packageJson.files).toContain('scripts/build-event.mjs');
  });

  it('does not distribute the responsibility-disclaim helper or its source', () => {
    expect(packageJson.files).not.toContain('bin/event-disclaim');
    expect(packageJson.files).not.toContain('scripts/disclaim.c');
  });

  it('does not ship stale EventKitCLI paths', () => {
    for (const stale of [
      'bin/EventKitCLI',
      'scripts/build-swift.mjs',
      'src/swift/EventKitCLI.swift',
      'src/swift/Info.plist',
      'src/swift/EventKitCLI.entitlements',
    ]) {
      expect(packageJson.files).not.toContain(stale);
    }
  });

  it('does not ship the full src/ tree (no tests, no compiled output)', () => {
    // Wildcards in `files` would re-add `*.test.ts` and the vendored Swift
    // package to consumers' node_modules for no benefit.
    expect(packageJson.files).not.toContain('src/');
    expect(packageJson.files).not.toContain('src/**');
  });

  it('publishes the checked tarball from the matching version tag', () => {
    expect(releaseWorkflow).toContain('GITHUB_REF_NAME');
    expect(releaseWorkflow).toContain("require('./package.json').version");
    expect(releaseWorkflow).toContain('npm pack --json');
    expect(releaseWorkflow).toContain(
      'cmp bin/event "$RUNNER_TEMP/package/bin/event"',
    );
    expect(releaseWorkflow).toContain(
      'npm publish --access public "$RUNNER_TEMP/release.tgz"',
    );
    expect(releaseWorkflow).not.toMatch(/workflow_dispatch|bin\/EventKitCLI/);
  });

  it('verifies the committed Developer ID helper without re-signing it', () => {
    expect(releaseWorkflow).toMatch(/runs-on: macos-26/);
    expect(releaseWorkflow).toMatch(/submodules:\s*recursive/);
    expect(releaseWorkflow).toContain(
      'pnpm install --frozen-lockfile --ignore-scripts',
    );
    expect(releaseWorkflow).toContain(
      'bash scripts/check-universal-event.sh --release',
    );
    expect(releaseWorkflow).not.toMatch(
      /pnpm run build:event|APPLE_SIGNING_IDENTITY|APPLE_CERTIFICATE|APPLE_ID|APPLE_TEAM_ID|disclaim/i,
    );
    const check = readFileSync('scripts/check-universal-event.sh', 'utf8');
    expect(check).toContain('--check-notarization');
    expect(check).toContain('certificate leaf[subject.OU]');
    expect(check).toContain('and notarized');
    expect(check).toContain('bash scripts/check-event-options.sh');
  });

  it('uses the package manager version declared by package.json', () => {
    expect(packageJson.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+/);
    const pnpmSetup = releaseWorkflow.match(
      /- name: Setup pnpm[\s\S]*?(?=\n\s+- name:)/,
    )?.[0];
    expect(pnpmSetup).toMatch(/uses: pnpm\/action-setup@[a-f0-9]{40}\b/);
    expect(pnpmSetup).not.toMatch(/version:/);
  });

  it('pins every executable release action to a full commit SHA', () => {
    const actionReferences = [
      ...releaseWorkflow.matchAll(/^\s*(?:-\s*)?uses:\s*["']?([^\s"'#]+)/gm),
    ].map((match) => match[1]);
    expect(actionReferences.length).toBeGreaterThan(0);
    for (const reference of actionReferences) {
      expect(reference).toMatch(/^[\w./-]+@[a-f0-9]{40}$/);
    }
  });

  it('uses npm trusted publishing requirements', () => {
    expect(packageJson.repository.url).toBe(
      'git+https://github.com/FradSer/mcp-server-apple-events.git',
    );
    expect(releaseWorkflow).toMatch(/id-token:\s*write/);
    expect(releaseWorkflow).toMatch(/node-version:\s*['"]24['"]/);
    expect(releaseWorkflow).toMatch(
      /npm publish --access public(?![^\n]*--provenance)/,
    );
    expect(releaseWorkflow).not.toMatch(
      /NPM_TOKEN|NODE_AUTH_TOKEN|provenance-token/,
    );
    expect(releaseWorkflow).toMatch(/npm --version/);
    expect(releaseWorkflow).toMatch(/11\.5\.1/);
  });
});
