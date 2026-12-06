# Agent Scrum

Agent Scrum is a scrum toolkit for teams of coding agents. A scrum master runs one sprint backlog (a packet of rows), a planner proposes it, reviewers read each row's change, and a product owner decides. The toolkit lints a sprint backlog and tallies its points.

It is not on npm yet: run it from a clone of this repository.

## Install

From a clone for now (the installed package comes later). It needs Node 22.18 or newer and has no runtime dependencies, so there is nothing to install before you run a command.

## Commands

`agent-scrum-lint` checks that a sprint packet is ready to start. From a clone, run `scripts/packet-lint.ts`:

```
node scripts/packet-lint.ts --seal logs/teams/team-a/packets/sprint-1/packet.md --velocity 8
```

`agent-scrum-points` prints a sprint's points, counting each row once, in the sprint where its pull request merges. From a clone, run `scripts/team-points.ts`:

```
node scripts/team-points.ts --team-dir logs/teams/team-a --packet sprint-1
```

## Host settings

The toolkit speaks in roles: the packet field `Approver:`, a merge value of `team`, `owner` or `approver`, and a wait kind `owner`. A host that spells them differently, names its own repositories or lists its send scripts puts them in `config/agent-scrum-host.json` (`owner`, `approver`, `sendScripts`, `repos`). Without that file the toolkit uses the role names and one example repository. A file it cannot read or parse is an error (exit 2), never a fall back to the defaults.

## Status contract

Every check exits with one of three codes:

| exit | meaning |
|---|---|
| 0 | PASS: every item holds |
| 1 | FAIL: at least one item does not hold |
| 2 | UNKNOWN: an input could not be read, so there is no verdict |

A check that cannot run never reports PASS or FAIL. `agent-scrum-points` has no FAIL: it exits 0 with a count or 2 when it cannot count.

## License

Apache License 2.0. See `LICENSE`.
