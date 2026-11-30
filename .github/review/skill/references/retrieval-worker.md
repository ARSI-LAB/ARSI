# Retrieval worker platform coverage

### retrieval-worker-platform-coverage

When a change affects `runRetrievalWorker` startup, cancellation, process-group cleanup, or tests for those operations, trace which affected operations each cited run actually reaches on its stated platform. Flag a lifecycle coverage claim if its evidence stops at the pre-launch POSIX requirement check. A native Windows test that asserts the rejection covers the platform guard. A Linux or WSL run that reaches the affected operations can establish lifecycle coverage.

Source `wiki/969fae64fca8f44687007f06956d899b13a9f1a342c23b5ff1daf9d36215d110`.
