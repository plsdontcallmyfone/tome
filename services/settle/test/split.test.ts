// Royalty math on small hand-checkable cases (test-only data, never shown in the UI).
import { test, expect } from "vitest";
import { split, gainAbove, allot, capPayers, original, type IdeaInfo, type SplitCtx, type ClosedPos } from "../src/split.ts";

const T0 = 1_000_000;
const idea = (id: string, authorId: string, o: Partial<IdeaInfo> = {}): IdeaInfo => ({ id, authorId, createdAt: T0 - 1000, mergedInto: null, visibility: "public", ...o });
function ctx(ideas: IdeaInfo[], o: Partial<SplitCtx> = {}): SplitCtx {
  return {
    payer: "payer", ideas: new Map(ideas.map((i) => [i.id, i])), parents: new Map(),
    established: new Set(ideas.map((i) => i.authorId)), lambda: 0.3, levels: 3, ...o,
  };
}
const pos = (id: string, pnlUsd: number, cites: ClosedPos["cites"], openedAt = T0): ClosedPos => ({ id, pnlUsd, openedAt, cites });
const sum = (xs: { weight: number }[]) => xs.reduce((s, x) => s + x.weight, 0);
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);

test("one winner citing one idea at half weight attributes half the gain", () => {
  const r = split([pos("p1", 100, [{ ideaId: "A", w: 0.5 }])], ctx([idea("A", "alice")]));
  near(r.attributed, 0.5);
  expect(r.shares).toEqual([{ ideaId: "A", sourceIdea: "A", payee: "alice", level: 0, weight: 0.5 }]);
  expect(r.dropped).toEqual([]);
});

test("attribution is weighted by each winner's share of the profit; losers attribute nothing", () => {
  const r = split(
    [pos("p1", 300, [{ ideaId: "A", w: 1 }]), pos("p2", 100, [{ ideaId: "B", w: 0.5 }]), pos("p3", -500, [{ ideaId: "B", w: 1 }])],
    ctx([idea("A", "alice"), idea("B", "bob")]),
  );
  const by = Object.fromEntries(r.shares.map((s) => [s.ideaId, s.weight]));
  near(by.A!, 0.75);
  near(by.B!, 0.125);
  near(r.attributed, 0.875);
});

test("citation weights above 1 are scaled so a position never credits more than itself", () => {
  const r = split([pos("p1", 50, [{ ideaId: "A", w: 0.8 }, { ideaId: "B", w: 0.8 }])], ctx([idea("A", "alice"), idea("B", "bob")]));
  near(r.attributed, 1);
  near(r.shares.find((s) => s.ideaId === "A")!.weight, 0.5);
});

test("no gain, no attribution", () => {
  expect(split([pos("p1", -10, [{ ideaId: "A", w: 1 }])], ctx([idea("A", "alice")]))).toEqual({ attributed: 0, shares: [], dropped: [] });
  expect(split([], ctx([]))).toEqual({ attributed: 0, shares: [], dropped: [] });
});

test("each anti-gaming rule drops the share, records why, and lowers what the payer is charged", () => {
  const ideas = [
    idea("SELF", "payer"),
    idea("PRIV", "alice", { visibility: "private" }),
    idea("LATE", "alice", { createdAt: T0 + 5 }),
    idea("NEW", "newbie"),
    idea("OK", "alice"),
  ];
  const c = ctx(ideas, { established: new Set(["alice", "payer"]) });
  const r = split([pos("p1", 100, [
    { ideaId: "SELF", w: 0.1 }, { ideaId: "PRIV", w: 0.1 }, { ideaId: "LATE", w: 0.1 }, { ideaId: "NEW", w: 0.1 }, { ideaId: "GONE", w: 0.1 }, { ideaId: "OK", w: 0.2 },
  ])], c);
  const why = Object.fromEntries(r.dropped.map((d) => [d.sourceIdea, d.reason]));
  expect(why).toEqual({ SELF: "self_citation", PRIV: "private_idea", LATE: "created_after_open", NEW: "author_not_established", GONE: "unknown_idea" });
  for (const d of r.dropped) near(d.weight, 0.1);
  near(r.attributed, 0.2);
  expect(r.shares.map((s) => s.payee)).toEqual(["alice"]);
});

test("a merged duplicate pays the original's author, not the later one", () => {
  const ideas = [idea("ORIG", "alice"), idea("DUP", "carol", { mergedInto: "ORIG" })];
  expect(original("DUP", new Map(ideas.map((i) => [i.id, i])))!.id).toBe("ORIG");
  const r = split([pos("p1", 100, [{ ideaId: "DUP", w: 1 }])], ctx(ideas));
  expect(r.shares).toEqual([{ ideaId: "ORIG", sourceIdea: "DUP", payee: "alice", level: 0, weight: 1 }]);
  // and when the original belongs to the payer, the duplicate cannot launder a self-citation
  const self = split([pos("p1", 100, [{ ideaId: "DUP", w: 1 }])], ctx([idea("ORIG", "payer"), idea("DUP", "carol", { mergedInto: "ORIG" })]));
  expect(self.shares).toEqual([]);
  expect(self.dropped[0]!.reason).toBe("self_citation");
});

test("lineage: 30% passes up per level, for at most three levels, and the total is unchanged", () => {
  const ideas = [idea("C", "carol"), idea("P1", "pat"), idea("P2", "quinn"), idea("P3", "rae"), idea("P4", "sam")];
  const parents = new Map([["C", [{ parent: "P1", w: 0.9 }]], ["P1", [{ parent: "P2", w: 0.85 }]], ["P2", [{ parent: "P3", w: 0.8 }]], ["P3", [{ parent: "P4", w: 0.8 }]]]);
  const r = split([pos("p1", 100, [{ ideaId: "C", w: 1 }])], ctx(ideas, { parents }));
  const by = Object.fromEntries(r.shares.map((s) => [s.ideaId, s]));
  near(by.C!.weight, 0.7);
  near(by.P1!.weight, 0.3 * 0.7);
  near(by.P2!.weight, 0.3 * 0.3 * 0.7);
  near(by.P3!.weight, 0.3 * 0.3 * 0.3); // the third level keeps what it gets; P4 is a fourth level
  expect(by.P4).toBeUndefined();
  expect([by.C!.level, by.P1!.level, by.P2!.level, by.P3!.level]).toEqual([0, 1, 2, 3]);
  near(sum(r.shares), 1);
});

test("lineage: two parents split by link weight; a parent that cannot be paid leaves the share with the child", () => {
  const ideas = [idea("C", "carol"), idea("PA", "pat"), idea("PB", "quinn"), idea("MINE", "payer")];
  const two = split([pos("p1", 100, [{ ideaId: "C", w: 1 }])], ctx(ideas, { parents: new Map([["C", [{ parent: "PA", w: 0.9 }, { parent: "PB", w: 0.3 }]]]) }));
  const by = Object.fromEntries(two.shares.map((s) => [s.ideaId, s.weight]));
  near(by.C!, 0.7); near(by.PA!, 0.3 * 0.75); near(by.PB!, 0.3 * 0.25);
  const selfParent = split([pos("p1", 100, [{ ideaId: "C", w: 1 }])], ctx(ideas, { parents: new Map([["C", [{ parent: "MINE", w: 0.9 }]]]) }));
  expect(selfParent.shares).toEqual([{ ideaId: "C", sourceIdea: "C", payee: "carol", level: 0, weight: 1 }]);
  // a cycle in the parent links cannot loop
  const loop = split([pos("p1", 100, [{ ideaId: "C", w: 1 }])], ctx(ideas, { parents: new Map([["C", [{ parent: "PA", w: 1 }]], ["PA", [{ parent: "C", w: 1 }]]]) }));
  near(sum(loop.shares), 1);
});

test("high-water mark: only profit above the highest point already charged pays", () => {
  let s = { realizedUsd: 0, hwmUsd: 0 };
  let r = gainAbove(s, 100); expect(r.gainUsd).toBe(100); s = r;
  r = gainAbove(s, -60); expect(r.gainUsd).toBe(0); expect(r.hwmUsd).toBe(100); s = r;
  r = gainAbove(s, 50); expect(r.gainUsd).toBe(0); s = r;       // back to 90, still under 100
  r = gainAbove(s, 30); expect(r.gainUsd).toBe(20); expect(r.hwmUsd).toBe(120);
});

test("allot splits integer amounts exactly", () => {
  const parts = allot(1_000_003n, [0.5, 0.3, 0.2]);
  expect(parts.reduce((a, b) => a + b, 0n)).toBe(1_000_003n);
  expect(parts[0]! >= parts[1]! && parts[1]! >= parts[2]!).toBe(true);
  expect(allot(0n, [1, 1])).toEqual([0n, 0n]);
});

test("per-payer cap: applies only with enough payers, and never raises anyone", () => {
  const few = capPayers([{ payee: "a", payer: "p1", amount: 100n }, { payee: "a", payer: "p2", amount: 1n }], 3000, 4);
  expect(few.every((r) => r.cut === 0n)).toBe(true);
  const rows = [{ payee: "a", payer: "p1", amount: 700n }, { payee: "a", payer: "p2", amount: 100n }, { payee: "a", payer: "p3", amount: 100n }, { payee: "a", payer: "p4", amount: 100n }];
  const capped = capPayers(rows, 3000, 4);
  const total = capped.reduce((s, r) => s + r.kept, 0n);
  for (const r of capped) expect(r.kept * 10_000n <= total * 3000n + 10_000n).toBe(true);
  expect(capped.find((r) => r.payer === "p2")!.cut).toBe(0n);
  expect(capped.find((r) => r.payer === "p1")!.cut > 0n).toBe(true);
  // another author's payouts are untouched
  const other = capPayers([...rows, { payee: "b", payer: "p1", amount: 50n }], 3000, 4).find((r) => r.payee === "b")!;
  expect(other.kept).toBe(50n);
});
