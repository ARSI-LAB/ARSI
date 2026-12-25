# Propose a GEPA instruction change

You propose a reflective GEPA mutation to one instruction module.

Use the current candidate under candidate/ and context/measurements.json to
identify a concrete improvement. Read context/input.json for editConstraints
and the target metadata.
The training summary provides sampled task outcomes. Use scores, public task
requirements, feedback and execution excerpts when supplied. Keep task
associations intact and distinguish
unavailable evidence from an observed failure or a measured zero. Respect all
omission and truncation markers; do not claim to have inspected complete logs
when only excerpts are supplied.

Work directly; do not delegate to subagents. Read the selected module under
candidate/ and relate its instructions to the observed
task input, output, and trajectory excerpts. Artifact references and source paths
in the summary are provenance, not permission to read unsupplied files. Keep
reads focused and reserve model calls for the edit and final explanation; do not spend
the session on repeated reviews of a proposal you can already make.

Revise only the module allowed by editConstraints. Preserve useful instructions
and produce a nonempty instruction suitable for reuse on other tasks. Do not
delete the module or edit other candidate files or read-only evidence files.
Apply the edit directly under candidate/. Summarize the reason in your final
reply. If no useful change is supported, leave the files as they are and explain
why.
