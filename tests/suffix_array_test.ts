import { test } from "bun:test";
import { buildSuffixArray, Store } from "../mod.ts";
import { assert, assertEquals } from "./assert.ts";

test("suffix array sorts every suffix", () => {
  // "banana" as token ids, with 0 as the separator.
  const ids = [2, 1, 3, 1, 3, 1, 0];
  const sa = [...buildSuffixArray(ids)];
  const suffixes = sa.map((i) => ids.slice(i).join(","));
  const sorted = [...suffixes].sort();
  assertEquals(suffixes, sorted);
  assertEquals(sa.length, ids.length);
});

test("suffix array handles empty and single-token input", () => {
  assertEquals([...buildSuffixArray([])], []);
  assertEquals([...buildSuffixArray([7])], [0]);
});

test("suffix array matches a naive sort on random input", () => {
  let state = 42;
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  for (let trial = 0; trial < 25; trial++) {
    const n = 1 + Math.floor(random() * 60);
    const ids = Array.from({ length: n }, () => Math.floor(random() * 5));
    const sa = [...buildSuffixArray(ids)];
    const naive = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
      let i = a;
      let j = b;
      while (i < n && j < n) {
        // Separators sort by position, so a comparison stops at one.
        if (ids[i] === 0 && ids[j] === 0) return i - j;
        if (ids[i] !== ids[j]) return ids[i] - ids[j];
        i++;
        j++;
      }
      return n - i - (n - j);
    });
    assertEquals(sa, naive, `trial ${trial}: ids=${ids.join(",")}`);
  }
});

test("store finds occurrences and longest suffix matches", () => {
  const store = new Store("corpus", [
    { id: "a.md", text: "the tide comes in over the wet sand" },
    { id: "b.md", text: "the tide goes out over the dark rocks" },
  ]);
  assertEquals(store.occurrences(["the", "tide"]).length, 2);
  assertEquals(store.occurrences(["the", "tide", "comes"]).length, 1);
  assertEquals(store.occurrences(["nonexistent"]).length, 0);
  // A match never crosses a document boundary.
  assertEquals(store.occurrences(["sand", "the"]).length, 0);
  assertEquals(store.count(["the", "tide"]), 2);
  assertEquals(store.count(["over", "the"]), 2);
  assertEquals(store.count(["nonexistent"]), 0);
  assertEquals(store.count([]), 0);

  const context = ["say", "the", "tide", "comes", "in"];
  assertEquals(store.longestSuffixMatch(context, 24), 4);
  assertEquals(store.longestSuffixMatch(["unrelated", "words"], 24), 0);
});

test("store candidates carry exact provenance", () => {
  const text = "the tide comes in over the wet sand and fills the footprints";
  const store = new Store("corpus", [{ id: "a.md", text }]);
  const candidates = store.candidates(["the", "tide", "comes", "in"], 4, 5);
  assertEquals(candidates.length, 1);
  const candidate = candidates[0];
  assertEquals(candidate.values, ["over", "the", "wet", "sand", "and"]);
  assertEquals(
    text.slice(candidate.source.start, candidate.source.end),
    candidate.quote,
  );
  assertEquals(candidate.quote, "over the wet sand and");
  assert(candidate.occurrences >= 1);
});

test("store candidates evenly sample a large occurrence range", () => {
  const text = Array.from({ length: 50 }, (_, i) => `the tide w${i} .`).join(
    " ",
  );
  const store = new Store("corpus", [{ id: "a.md", text }]);
  assertEquals(store.count(["the", "tide"]), 50);
  const sampled = store.candidates(["the", "tide"], 2, 2, 10);
  assertEquals(sampled.length, 10);
  const all = store.candidates(["the", "tide"], 2, 2, 400);
  assertEquals(all.length, 50);
});
