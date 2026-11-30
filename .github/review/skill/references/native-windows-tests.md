# Native Windows symlink tests

### windows-symlink-test-capability

When a PR adds or changes a direct symlink call in a test required to pass on native Windows, check how the test handles unavailable symlink capability on the filesystem it uses. If the supplied evidence shows `EPERM`, tie the finding to the affected call and runner. Assign a specific permission or filesystem cause only with evidence from the same filesystem and runner identity. Accept a capability check on the test filesystem that still runs the symlink assertions when supported, or runner configuration that establishes the required capability there.

Source `wiki/969fae64fca8f44687007f06956d899b13a9f1a342c23b5ff1daf9d36215d110`.
