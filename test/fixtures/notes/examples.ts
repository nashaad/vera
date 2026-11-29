export const base = `# Launch plan

We ship the beta to the first 50 teams.

The launch is Friday.

## Checklist

- Book the venue
- Send invites
- Order swag

## Risks

Legal review could slip a week.

Support load is unknown.
`;

const change = (text: string, from: string, to: string) => text.replace(from, to);
const launch = 'The launch is Friday.';
const checklist = `## Checklist

- Book the venue
- Send invites
- Order swag

`;
const risks = `## Risks

Legal review could slip a week.

Support load is unknown.
`;
const moved = base.replace(checklist + risks, risks + '\n' + checklist);
const monday = change(base, launch, 'The launch is Monday.');

export const examples = {
    A: { base, ops: [{ op: 'replace' as const, anchor: launch, text: 'The launch is Monday.' }], expected: monday },
    B: { base, missing: 'The launch is Thursday.', ambiguous: '- ', errors: ['anchor_not_found', 'anchor_ambiguous'], matches: 3 },
    C: { base, ops: [{ op: 'insert_after' as const, anchor: '- Order swag', text: '\n- Print badges' }, { op: 'replace' as const, anchor: '\n\nSupport load is unknown.', text: '' }], expected: change(change(base, '- Order swag', '- Order swag\n- Print badges'), '\n\nSupport load is unknown.', '') },
    D: { base, heading: 'Risks', expected: risks },
    E: { base, head: monday, expected: base },
    F: { base, mine: change(base, 'first 50 teams', 'first 80 teams'), head: change(base, 'Support load is unknown.', 'Support load is unknown; we staff two people.'), expected: change(change(base, 'first 50 teams', 'first 80 teams'), 'Support load is unknown.', 'Support load is unknown; we staff two people.') },
    G: { base, head: monday, ops: [{ op: 'replace' as const, anchor: 'Legal review could slip a week.', text: 'Legal review could slip two weeks.' }], expected: change(monday, 'Legal review could slip a week.', 'Legal review could slip two weeks.') },
    H: { base, head: monday, mine: change(base, launch, 'The launch is Tuesday.'), expected: monday, conflict: { kept: 'The launch is Monday.', base: launch, mine: 'The launch is Tuesday.', suggested: null } },
    I: { base, head: monday, mine: change(base, launch, 'The launch is Friday, pending legal.'), expected: monday, conflict: { kept: 'The launch is Monday.', base: launch, mine: 'The launch is Friday, pending legal.', suggested: null }, separate: change(base, launch, 'The launch is Friday. Pending legal.'), suggestion: 'The launch is Monday. Pending legal.' },
    J: { base, head: change(base, '- Send invites', '- Send invites by Monday'), mine: change(base, '- Order swag', '- Order swag (200 shirts)'), expected: change(change(base, '- Send invites', '- Send invites by Monday'), '- Order swag', '- Order swag (200 shirts)') },
    K: { base, head: change(base, '- Order swag', '- Order swag\n- Print badges'), mine: change(base, '- Order swag', '- Order swag\n- Hire a photographer'), expected: change(base, '- Order swag', '- Order swag\n- Print badges\n- Hire a photographer') },
    L: {
        base,
        head: moved,
        risks: change(base, 'Legal review could slip a week.', 'Legal review could slip two weeks if the DPA changes.'),
        checklist: change(base, '- Send invites', '- Send invites by Monday'),
        expectedRisks: {
            text: moved,
            conflicts: [{
                kept: '',
                base: risks.trimEnd(),
                mine: risks.trimEnd().replace('Legal review could slip a week.', 'Legal review could slip two weeks if the DPA changes.'),
                suggested: null,
            }],
        },
        expectedChecklist: change(moved, '- Send invites', '- Send invites by Monday'),
    },
    M: { base: 'The launch is Monday, pending legal. ^launch-date', input: 'The launch moved to Tuesday.', expected: 'The launch moved to Tuesday. ^launch-date', splitInput: 'Unrelated words.\nThe launch is Monday, pending legal.', splitExpected: 'Unrelated words.\nThe launch is Monday, pending legal. ^launch-date' },
    N: { base: '', input: 'The score went from 3 to ^42', expected: 'The score went from 3 to \\^42', escaped: 1 },
    O: { base: '# Launch plan\n\n![chart](./chart.png)\n', anchor: 'Launch plan', input: 'Launch notes', expected: '# Launch notes\n\n![chart](./chart.png)\n' },
    P: { base, mine: change(base, '- Send invites', '- Send invites by Monday'), head: change(base, 'Legal review could slip a week.', 'Legal review could slip two weeks.'), expected: change(change(base, '- Send invites', '- Send invites by Monday'), 'Legal review could slip a week.', 'Legal review could slip two weeks.') },
    Q: { baseUnit: 'x', byteLength: 4_300_000, anchor: 'THE END', input: 'FINISHED', expected: 'FINISHED' },
    toast: { base: 'Launch on Friday', head: 'Launch on Monday', mine: 'Launch on Friday with toast', expected: 'Launch on Monday', conflict: { kept: 'Launch on Monday', base: 'Launch on Friday', mine: 'Launch on Friday with toast', suggested: 'Launch on Monday with toast' } },
};
