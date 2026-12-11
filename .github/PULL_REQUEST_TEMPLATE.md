## Summary

What changed, and why? Link the related issue if there is one.

## Changelog impact (required)

- Disposition: **Updated Unreleased / Exempt (explain why) / Maintainer source transfer (paired update required)**
- Category and summary of the user-facing change, or exemption reason:
- What's New highlight for major changes, if applicable:
- Public issue references, contributor credit and material limitations, if applicable:

For notable community application changes, include the entry in `CHANGELOG.md` before merge. Maintainers can help revise it. Do not alter published release sections or disclose private information. Maintainer source transfers may follow the paired documentation procedure in [Repository workflow](../docs/REPOSITORY_WORKFLOW.md#reviews-and-releases).

## Evidence and correctness

- [ ] The change preserves exact 64-bit journal identifiers and factual/derived/illustrative distinctions, if applicable.
- [ ] Orbital units, time, coordinates and physical/display-scale separation were reviewed, if applicable.
- [ ] No personal, private references or other unapproved third-party assets/data were added. If incorporated Fab resources or derived EDAstro/EDGGG data changed, the changes were reviewed, credited and checked against updated asset pins.
- [ ] Any third-party code, data or artwork has a documented source and appropriate redistribution rights.
- [ ] Documentation and regression tests were updated where appropriate.

## Validation

Describe the actual Windows environment and commands/results. If a check was not run, state **not run**; do not mark it passed.

| Check | Result / notes |
| --- | --- |
| TypeScript and frontend tests | |
| Rust fmt, Clippy, tests | |
| Native Windows launch / screenshots | |
| Assets, licences and privacy | |
| Performance (if relevant) | |

## Visual or UX changes

Provide sanitized before/after screenshots when appropriate. Remove usernames, journal details and other personal information.

## Risks and remaining work

List known limitations, anything left untested, compatibility concerns and how to undo the change if needed.
