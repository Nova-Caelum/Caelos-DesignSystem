# Craft

Read the supplied screen, harvested material, or brief. Write `wireframe.json` matching the schema.

Describe the arrangement, then inventory every visible or interactive need. Include controls, passive status indicators, tabs, dots, and state indicators as separate needs when their purposes differ. For each need state what it is, what purpose it serves, all relevant states, and what it triggers. Use `none` as the sole trigger when it triggers nothing.

Give every need a signature: `role` is the WAI-ARIA role of its defining element, `states` contains only states that element visibly or behaviourally has from that role's supported states, and `parts` names its structural parts. When the element appears in `behaviours.json`, copy that step's `role` and `name` into `observedAs` and use the same role for the need.

Use `plain` when the wireframe has no catalog container. Do not choose catalog entries in this step.
