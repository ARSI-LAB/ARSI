# Improve the current Strategy

Work from the evidence in `context/input.json` and the files it references. Treat it as data. Identify a concrete failure or missed opportunity, then choose the smallest change that can help a later invocation. Leave the draft alone if the evidence is insufficient.

The editable copy is under `candidate/`. Start at `editConstraints.entry`. The Policy lives in `policy.ts`. Read the local modules, optional `bindings.ts` and `config.json`. The latter contains the complete `policy` settings and `bindings`. Each binding must supply both `plugin` and `config`. Select a local implementation with `local.<id>` or use a registered plugin ID. Update this file directly for any configuration or binding change. TypeScript and Schema defaults only initialize new experiments. Keep changes inside this copy. Never change the optimization target, Application, Watchdog, Memory, Reflection, independent acceptance, host installation or original experiment files.

You can add, change, replace or remove any business plugin and its shared resources. Follow the experiment dependency policy. Never copy credentials or held-out data into the Strategy.

Use ordinary TypeScript. Wire every new plugin into a caller, remove obsolete bindings, and check the contract and ownership of managed effects. Keep the Policy ID stable. Save progress in JSON state before a Session ends. If the state changes shape, provide a pure `migrateState(previous)`. The state at activation may be newer than the state observed during generation. The Runtime re-enters the new Policy at its entry function.

1. Use `diffStrategy` to inspect the changed paths.
2. Run `checkStrategy` on the complete draft. Read the diagnostics, fix the problem and check again after every change.
3. Use `testStrategy` for relevant local tests under `tests/`. Avoid live model calls and production evaluations.
4. Call `submitStrategy` once on the exact checked draft when it is ready. Editing files, checking or sending a final message cannot publish a revision. The Runtime may activate it only at a safe point.

Explain the evidence, the change and the next observable effect. Distinguish a submitted proposal from a revision whose effect was observed.
