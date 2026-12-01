# Agent workspaces and capabilities

### agent-workspace-input-contract

When a built-in prompt, fixture or workspace layout changes, resolve required inputs from the working directory passed to the Agent. Follow the writer and tool registration through to the read, including relative skill assets and inputs supplied to a delegated subtask. For managed Proposer calls, check the context files, editable candidate tree and base for returned edit paths. Inheriting the parent Agent binding or disabling native skill discovery is valid when the subtask's own inputs and explicit skills still arrive.

### agent-invocation-access

When changing a call's capabilities, trace its selected binding, enabled tools, filesystem grants and subprocess environment. Check that reads, searches, native previews and descendants respect the authorized task and evidence view, and that writes stay within the edit grant. A Target-protected file explicitly supplied as read-only context may be read. A virtual reader over an authorized map can suffice for a text-only task.

### managed-project-publication

When GEPA prepares an output under `.rsi`, validate the physical parent under the resolved `.rsi` root before creating descendants. Apply the same check under the owning call directory when publishing an Agent project. Windows can return `EPERM` on rename when the deterministic destination already exists. Reuse only a directory at the expected location with a matching project marker. An absent, inaccessible or mismatched destination must leave the failure visible.
