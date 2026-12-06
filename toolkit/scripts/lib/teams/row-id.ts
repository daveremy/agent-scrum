// One rule for a sprint row id. The event log (events.ts) imports it. Before, the
// event log refused tl703a, a sealed packet's own id, so its sprint.start would not validate and the
// board showed "no sprint packet" for two sprints. packet-lint --seal imports it, so
// a packet cannot be sealed with an id this refuses; scripts/lib/packet.ts takes any id.
//
// The rule is the union of every id a sealed packet has used, so nothing sealed is refused:
//   tl381, lo2024, ab#2312   a 2-4 letter repo prefix, optional #, the issue number
//   tl703a, tl47d1           then an optional part of 1-4 letters, optionally numbered
//   tl703aa, tl703docs       (row 703 used up a-z, so packet 275ac sealed tl703aa/ab/ac/docs/pw/pr)
//   2019, 944, 2162a         a bare issue number (the early devteam-1 packets), same suffixes
//   2162-2a                  a hyphen part after the number
// A stricter rule for new seals is a separate decision.
export const ROW_ID = /^(?:[a-z]{2,4}#?)?\d+(?:[a-z]{1,4}\d*)?(?:-\d+[a-z]?)?$/;

export const isRowId = (s: unknown): s is string => typeof s === "string" && ROW_ID.test(s);
