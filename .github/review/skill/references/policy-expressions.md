# Policy expressions in Flow and Data

### policy-graph-web-import-boundary

When moving a parser, range check or query DTO, follow transitive Web imports through barrel exports. Keep executable parsing in the allowed pure shared module and Web-only response types at the API boundary. Check Web dependency resolution as well as runtime imports. A plugin-facing contract type or an allowed pure parser import can remain shared. Sources note-113, note-129, note-140, note-145.

### policy-dsl-shared-explanations

When a DSL operation or a details renderer changes, follow the same expression through Flow and Data. Preserve nested concat operand order, append item and destination, and range's exclusive stop. Derive descriptions and original-expression hints from the displayed redacted expression and its scope. A known range may show an interval and count. An unresolved bound may stay as expression text. Sources note-115, note-121, note-135, note-145.

### flow-data-expression-declaration

On preview or expression-link changes, match compiler output to the clicked declaration's node and field. Use identical text in separate scopes and a nested loop index to check lookup, dependency highlighting and expression details. A value dependent on an unavailable runtime index can display its expression. A saved value in a details panel alone does not establish an unwanted canvas preview. Sources note-119, note-135, note-140.

### policy-card-type-indicators

For changes to card type mappings, compare a plugin call and a control-flow step in Flow and Data. Each type should be identifiable and use consistent cues across views. A common card layout is valid. Trace experiment-ID lookups to their consumers before reporting hardcoded rendering. Legacy round labels may use such a lookup. Sources note-121, note-129, note-131, note-147.
