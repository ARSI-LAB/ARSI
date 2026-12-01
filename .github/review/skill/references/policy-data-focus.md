# Policy Data focus

### policy-data-focused-declared-paths

When constructing the Focused graph, follow declared paths from Policy Input to the selection and from the selection to Policy Output independently. Retain both endpoints, intermediate hops and any separately declared input-to-output path. Trace dependencies by field across a multi-field patch. An unrelated field assigned a literal gains no input edge from its neighbor. An isolated selection may remain disconnected.

### policy-data-ancestor-write-highlighting

When highlighting a nested state read, trace its read edge, contributing writes to ancestor fields and relevant initial-state inputs. Match whole path segments. A write to a parent can supply a child read. Siblings and names sharing only a text prefix stay outside the highlight unless another declared dependency connects them.

### policy-data-focus-retargeting

When card activation or viewport fitting changes, trace successive double-clicks on card titles and bodies, a revisit after dragging, and toolbar activation from the current details selection. Verify that the target changes and the resulting graph fits with both endpoint cards visible on narrow and wide canvases. A drag past the threshold should pan without activating on release. A details-only single click may leave the current focus intact, and a user may pan after an automatic fit.
