# Policy graph paths and navigation

### focused-policy-path-context

For Focused traversal or fit changes, trace a multi-hop path from Policy Input through the selection to Policy Output. At a shared state node, each hop needs a declared dependency on the relevant field. Fit the resulting graph, including both endpoints, on entry, retarget and expression jump at narrow and wide widths. A disconnected step may sit beside an existing input-to-output path without gaining an invented edge. Sources note-114, note-122, note-125, note-129.

### focused-state-read-and-write

When state highlighting changes, trace a nested read back to exact and segment-ancestor writes and relevant initial inputs. For a selected write expression, follow its sources, write port and direct readers, including Policy Output, through layout and highlighting. A background edge alone leaves the writer highlight missing. Siblings and fields sharing only a text prefix fall outside the ancestry chain. A constant write can still be selected with no incoming reference edges. Sources note-122, note-135, note-140, note-145.

### focused-card-navigation

On card or canvas event edits, trace single click to details and explicit focus by double-click, toolbar or keyboard. Focus B from A, then return to A in one session. Check that the graph and viewport follow the current target. Dragging past the pan threshold on a card or embedded control should suppress release activation while preserving the next click or double-click. A stationary single click may leave graph focus in place. Sources note-117, note-122, note-131, note-140.

### policy-graph-projection-identity

When relabeling or redacting graph nodes, trace two distinct nodes with the same redacted label to their individual edge endpoints. Shared display text is valid when the graph keeps distinct internal keys. Sources note-111, note-126, note-139.

### policy-graph-collapsed-exit-edges

When collapsing a compound step, trace an edge from a hidden child to an external successor through the visible container exit. Edges wholly inside the group may disappear until expansion. For zero declared steps, the empty state needs no synthetic entry or exit. Sources note-103, note-126, note-139.
