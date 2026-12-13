/**
 * Multi-call test set (#13): requests with several asks, and requests that
 * must not be split. Written with the feature, not before it, so read its
 * score as a check that the feature works, not as a hold-out score.
 *
 * `expected` lists the calls in order: the parts' calls in request order, and
 * a chained call after the call it copies from. An empty list means no call.
 * Chained amounts are what the earlier tool returns, as JSON writes them.
 */
import type { Expected } from "./cases.ts";
import type { SynthExample } from "../../mod.ts";

export type MultiKind = "parallel" | "chained" | "no-split" | "out-of-scope";

export interface MultiCase {
  request: string;
  kind: MultiKind;
  expected: Exclude<Expected, { tool: null }>[];
}

const ex = (...pairs: [number[], number][]): SynthExample[] =>
  pairs.map(([input, output]) => ({ input, output }));
const math = (expression: string) =>
  ({ tool: "exactMath", expression }) as const;
const convert = (amount: number, from: string, to: string) =>
  ({ tool: "convertUnits", amount, from, to }) as const;

export const MULTI: MultiCase[] = [
  // Parallel: independent asks, one call each in the same step.
  {
    request: "convert 10 km to miles and what is 2/3 + 5/7",
    kind: "parallel",
    expected: [convert(10, "km", "mi"), math("2/3 + 5/7")],
  },
  {
    request: "what is 3 * 4; convert 5 miles to km",
    kind: "parallel",
    expected: [math("3 * 4"), convert(5, "mi", "km")],
  },
  {
    request: "what is 1/2 + 1/3 and then convert 2 kg to pounds",
    kind: "parallel",
    expected: [math("1/2 + 1/3"), convert(2, "kg", "lb")],
  },
  {
    request: "tell me about the tide and also what is 7 * 6",
    kind: "parallel",
    expected: [{ tool: "searchCorpus", mustInclude: "tide" }, math("7 * 6")],
  },
  {
    request: "convert 3 feet to meters, then what is 2^10",
    kind: "parallel",
    expected: [convert(3, "ft", "m"), math("2^10")],
  },
  {
    request: "what is 9 - 4? convert 100 cm to inches",
    kind: "parallel",
    expected: [math("9 - 4"), convert(100, "cm", "in")],
  },
  {
    request: "what is 2 + 2 and what is 3 + 3",
    kind: "parallel",
    expected: [math("2 + 2"), math("3 + 3")],
  },
  {
    request:
      "find a function where [2,2] -> 4; [3,5] -> 15 and what is 5/6 - 1/3",
    kind: "parallel",
    expected: [
      { tool: "synthesizeFunction", examples: ex([[2, 2], 4], [[3, 5], 15]) },
      math("5/6 - 1/3"),
    ],
  },
  {
    request:
      "convert 42 kilometers to miles and convert 50 pounds to kilograms",
    kind: "parallel",
    expected: [convert(42, "km", "mi"), convert(50, "lb", "kg")],
  },
  {
    request: "what is three times four and then convert 6 feet to meters",
    kind: "parallel",
    expected: [math("3 * 4"), convert(6, "ft", "m")],
  },

  // Chained: a later ask uses an earlier result.
  {
    request: "what is 2/3 + 5/7, then convert it from km to miles",
    kind: "chained",
    expected: [math("2/3 + 5/7"), convert(1.380952380952381, "km", "mi")],
  },
  {
    request: "what is 6 * 7 and then multiply the result by 2",
    kind: "chained",
    expected: [math("6 * 7"), math("42 * 2")],
  },
  {
    request: "what is 1/4 + 1/4 then convert that from kg to pounds",
    kind: "chained",
    expected: [math("1/4 + 1/4"), convert(0.5, "kg", "lb")],
  },
  {
    request: "convert 10 km to miles, then multiply it by 3",
    kind: "chained",
    expected: [convert(10, "km", "mi"), math("6.2137119223733395 * 3")],
  },
  {
    request:
      "convert 5 miles to km and then convert the result from km to meters",
    kind: "chained",
    expected: [convert(5, "mi", "km"), convert(8.04672, "km", "m")],
  },

  // Must not split: one ask with a separator in it, or a part that doesn't route.
  {
    request: "add 2 and 3",
    kind: "no-split",
    expected: [math("2 + 3")],
  },
  {
    request: "find a function where [2,2] -> 4; [3,5] -> 15",
    kind: "no-split",
    expected: [
      { tool: "synthesizeFunction", examples: ex([[2, 2], 4], [[3, 5], 15]) },
    ],
  },
  {
    request: "convert 10 km to miles and tell me a joke",
    kind: "no-split",
    expected: [convert(10, "km", "mi")],
  },
  {
    request: "what is 2/3 + 5/7 and is that more than 1",
    kind: "no-split",
    expected: [math("2/3 + 5/7")],
  },
  {
    request: "what is 3 + 4 and then something else",
    kind: "no-split",
    expected: [math("3 + 4")],
  },
  {
    request: "what is 5 + 5? tell me a joke",
    kind: "no-split",
    expected: [math("5 + 5")],
  },

  // Out of scope: no part routes.
  {
    request: "tell me a joke and then sing a song",
    kind: "out-of-scope",
    expected: [],
  },
  {
    request: "what time is high tide in Boston and what's the weather",
    kind: "out-of-scope",
    expected: [],
  },
  {
    request:
      "order 3 pounds of tomatoes and then convert this spreadsheet to CSV",
    kind: "out-of-scope",
    expected: [],
  },
];
