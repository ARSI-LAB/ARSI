# Business logic

### business-defect-workflow-evidence

When a changed branch can alter the outcome of a supported business workflow, identify the expected result from its caller or contract. Trace the ordinary user action from a supported entry point through the changed branch, including any guard that could prevent the harm. Show how the resulting state, output or missed action harms the user.

For example, a payment can settle before the caller times out. A double-billing finding needs evidence that a supported retry can settle a second charge for the same purchase. Exclude a repeated request that resolves to the original charge.

Report a defect in that business outcome only when normal use can reach the failure and its demonstrated harm to the user warrants P0 or P1. Apply both conditions to inline and summary findings under any label. Exclude lesser harm and failures that require someone to edit an internal record by hand or force an unsupported call order. Use ordinary review criteria for independent contract defects and usability obstacles.
