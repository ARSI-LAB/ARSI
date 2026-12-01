# Native Agent invocation

### claude-code-task-body-dispatch

When changing how the Claude Code adapter supplies rendered task text, trace a task beginning with command-like text through native dispatch to the model and the requested structured result. A successful local command can finish with zero model turns. An intentional native skill invocation is valid when that is the caller's requested operation.

### opencode-native-config-expansion

When the OpenCode adapter reads or rewrites native config before launch, follow a supported environment placeholder in the instructions setting through expansion and parsing. Verify that a config accepted by the native loader still reaches it with equivalent instructions. Delegating expansion and parsing to the native CLI is sufficient.

### dsh-session-execution-directory

When DSH changes project hashing or session resume, hold the saved session fixed and trace a changed message or output schema to the directory actually reopened. Use the saved session's execution directory where its resume contract requires it. A fresh session can use a newly generated project directory.
