---
name: sprint-planning
description: Plan and commit the team's next sprint backlog: capacity, stuck PRs, spillover, the mix from the team-shares file, ranked ready rows, the planner agent and the product owner's review. Trigger phrases - /sprint-planning, sprint planning, plan the next sprint.
user-invocable: true
---

# /sprint-planning: commit the team's next sprint backlog

The product owner runs this. This file is the procedure. It points to these authorities and copies none of them:

| Fact | Authority |
|---|---|
| Project mix | `config/team-shares.tsv` |
| Sprint backlog format, lints, seats, `R` lines | `<team docs>/packet-format.md` |
| Product owner rules, Scrum terms | `<product owner definition>` |
| Project decisions and goals | `docs/projects/<repo>.md` |
| Repo ids, prefixes, seats, WIP cap | `config/projects.json` |

## Steps

1. **Find the slot.** A sprint starts every `cadence_h` hours (`config/teams.tsv`); `scripts/lib/slots.ts --day
   <today>` prints each start and end. Plan the next slot after the running one. If it is planned, stop.
2. **Measure capacity.** Run `scripts/session-plan.ts --no-fix-drift --out <tmp>/plan.md` against a temporary
   sprint-state file, so a plain run does not overwrite the team's state. Exit 2 means no rate reading: rerun after
   a fresh one, never size from memory. Record the readings on the `Budget:` line and apply each:

   | Reading | Effect on the commitment |
   |---|---|
   | Model rate limits (5-hour, 7-day) | Commit no more tasks than fit under the ceilings. Near the 7-day ceiling, cut rows with the costliest engine or seats first. |
   | An engine account `walled` | No row names that engine or seat; rows name an open seat. |
   | Host load, memory, disk | High: mark qualifying rows cloud (`<adopter: cloud launch step>`); keep the commitment. |
   | Live tasks, open PRs, `in-progress` issues | No row on top of running work. |
   | `UNMEASURED` | Not "ok": say so; do not size on it. |

3. **Stuck approved PRs first.** `scripts/stuck-merges.ts` lists GitHub PRs approved or handed over for at least 24 hours, stalled in CI for at
   least 24 hours, or unrecorded and non-draft for at least 72 hours in active projects. It skips non-GitHub
   repositories; check those separately. Over 24
   hours: it is the first row, and no new implementation goes ahead of it. Over 72 hours: `<adopter: notify step>`.
4. **Start the brief:** copy the newest seal brief under the next key letter; update timebox, end, budget, rows.
5. **Collect rows,** in order: spillover from the running sprint; ready backlog rows; open plan rows; the pared
   lists from refinement; today's filed stories. Ready means preconditions are met (a prerequisite PR is MERGED) and
   you read each row's last 3 comments. Then the fourth read, which those cannot replace: grep or reproduce on the
   default branch the behavior the issue describes, and write what you read in the row's `fourth read:` (file and
   line, or the command and its output). A row already fixed is closed with that evidence, not committed. A row that
   raises a dependency by a major version also records the peer range of every package that declares it as a peer;
   a range that excludes the target version makes the row blocked. Leave out anything waiting on the owner.
6. **Read the mix.** `config/team-shares.tsv` holds each repo's share of committed points (quota = share x
   velocity). Never use a number from prose. A repo with no share gets no rows, except plan rows (step 8), which
   sit outside the mix. A break that blocks the sprint is still fixed at once.
7. **Order each project's rows** by `docs/projects/<repo>.md`. `<adopter: per-project ordering rules>`.
8. **Size and commit.** Velocity is line 1 of `scripts/team-velocity.ts --team <team>`; exit 2 means no number, so
   never type one. Pass `--velocity V` to both lints.
   - Ready Overflow: at least 1.5 times the committed points. At least 6 committed rows can start at sprint start.
   - 2 to 3 one-point plan rows. One is a backlog refinement that posts 8 or more ready rows an hour before the next
     planning, each carrying the fourth read of step 5.
   - A build row also carries the call path from the behavior a user sees to the file it changes, and greps what it
     adds or removes against mock factories, fixtures, goldens and exhaustive matches; a hit joins the named files.
   - Rows over 3 points start in the first 90 minutes. Only merged work is done. Related 1 to 2 point rows that
     touch the same files are bundled into one row of 3 to 5 points.
9. **Write each `What:` line for the owner,** who reads it on the board: one or two plain sentences on what a user
   can do or see once it merges. No file names, functions, line budgets or task instructions; those go in the brief.
10. **Delegate to one planner.** Spawn one planner agent, briefed from the newest planner brief. If the sprint
    directory exists, a planner is already running: do not start a second. It runs `scripts/packet-lint.ts --seal`
    and `--start` until both PASS.
11. **Review the result yourself** against steps 2 to 9: stuck PR first, prerequisites merged, mix matches the file,
    capacity applied, bundling, WIP cap, engines and seats, `What:` lines. Answer open `R` lines in `rulings.md`.
12. **Tell the team** when the lints PASS: sprint key, slot, goal, commitment, Overflow points, `packet.md` path.
