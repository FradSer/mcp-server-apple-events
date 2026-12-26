Feature: Verify the native helper on pull requests
  Scenario: Build against the exact two revisions under review
    Given a pull request against any branch
    When the macOS job checks out the head and the event gitlink
    Then it rebuilds the arm64 and x86_64 slices without signing credentials
    And it checks the signature and exact CLI options without requesting access

  Scenario: Test the package a user would install
    Given the freshly built CLI and TypeScript server
    When the job installs a local npm tarball with lifecycle scripts disabled
    Then the packaged binary matches the verified one and reports the source version
    And the downloaded archive identifies both source commits and their checksums
    And no code or package is pushed or published
