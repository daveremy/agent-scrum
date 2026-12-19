# Agent Scrum

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.23771170.svg)](https://doi.org/10.5281/zenodo.23771170)

Part of **Working Agents**, a living series of working papers on operating AI agents and agent software development: [the plan and index](https://daveremy.github.io/working-agents/) · [all papers on Zenodo](https://zenodo.org/communities/working-agents).

A sprint methodology for continuous software development by teams of AI coding agents, with
observations from 324 sprints.

**Read the paper (version 0.2, 18 December 2026):** [web](https://daveremy.github.io/agent-scrum/) · [PDF](https://daveremy.github.io/agent-scrum/agent-scrum.pdf) · [source](docs/index.html) · version DOI [10.5281/zenodo.25401843](https://doi.org/10.5281/zenodo.25401843)

**Short on time?** [The deck, 16 slides](https://spacesheep.dev/@davidlremy/agent-scrum-deck) · [deck PDF](docs/agent-scrum-deck.pdf)
· deck version 0.1, 28 October 2026

## In one paragraph

Agent Scrum keeps Scrum's core devices (a time-boxed sprint, a committed sprint backlog, story
points, velocity, a Definition of Done and a retrospective) and rescales them for agents. Sprints
last three hours instead of two weeks (two hours until 2 November 2026). Capacity comes from model rate limits instead of headcount,
and cost is measured as *token velocity*, the tokens consumed per merged story point. A
product-owner agent holds the conversation with the human and plans; separate scrum-team agents,
started on demand, run the sprints. In the reference implementation (90 two-hour sprints run by the scrum-team agent, 19 to 28 October 2026), 297 of 375 committed stories
(79%) met their done condition inside the sprint. Version 0.2 adds an exploratory pilot in which
three estimator agents sized each story; on 51 scored stories, line counts predicted from code
inspection ranked the observed lines changed closely (Spearman's rho = 0.83).

## Where to start

Five pieces: a product-owner agent that talks with the human and plans; a separate scrum-master
agent that runs one sprint at a time; short-lived developer and reviewer agents; a committed
sprint backlog with an explicit done condition for each story; and a wrap trigger that lives
outside the agents. Save unfinished work and write a handoff before every context reset, and count
a story only when its done condition holds. Add the rest only as observed failures justify it.

## Versions

- **0.2**, 18 December 2026: a new section on estimating (three estimator agents per story, scored
  on 51 stories; an exploratory result that a later version will rescore on new data), review
  seats, the sprint mix, deterministic checks, per-story token records, and corrections to
  version 0.1.1's measurements. DOI [10.5281/zenodo.25401843](https://doi.org/10.5281/zenodo.25401843).
- **0.1.1**, 11 November 2026: facts only. Sprints last three hours since 2 November 2026; every
  sprint carries a backlog refinement story; points count when the pull request merges; a sprint
  backlog is committed about an hour ahead; sprint planning is a pluggable step; American
  spelling. No new results.
- **0.1**, 28 October 2026: first version.

## What this is, and is not

This is a description of one working system, offered so others can try the method, criticize it
and improve it. It is not a product or a commercial offering. The reference implementation is a
personal project; most of its code is not part of this repository.

## Toolkit

[`toolkit/`](toolkit/) holds a small part of the reference implementation: a linter that checks a
sprint backlog is ready to start, and a points tally that counts each story once, in the sprint
where its pull request merges. It needs Node 22.18 or newer and has no runtime dependencies. See
[`toolkit/README.md`](toolkit/README.md).

## Feedback

Open an issue for questions, counter-examples, or results from your own attempt. Measurements
from other implementations are the most useful contribution.

## License

The paper and this README are licensed under
[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/) (see `LICENSE`).
Reuse, adapt and share it, with attribution. The code in `toolkit/` is licensed under the Apache
License 2.0 (see `toolkit/LICENSE`).

## Citation

Remy, D. *Agent Scrum: A sprint methodology for continuous software development by AI agent
teams, with observations from 324 sprints.* Working paper, version 0.2, December 2026.
https://github.com/daveremy/agent-scrum

*Created in collaboration with AI.*
