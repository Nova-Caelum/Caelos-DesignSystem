// The final fills a design gap may end in (K15): a canon or reference draft, the
// nearest existing entry, or a placeholder. A structural value is excluded and
// listed instead. Every other fill is a deferral with no draft. Gap repair
// settles each gap with these; the finish evidence refuses a job whose
// gap-repair sign-off holds any other fill.
export const K15_FILLS = Object.freeze(['canon', 'reference', 'nearest', 'placeholder']);
export const LAYOUT_FILL = 'excluded-layout';

export const endsInK15 = (fill) => fill === LAYOUT_FILL || K15_FILLS.includes(fill);
