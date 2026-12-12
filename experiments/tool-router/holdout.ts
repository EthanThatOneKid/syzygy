/**
 * Hold-out test set (#7): 50 requests the router is never tuned against.
 *
 * Same shape as cases.ts, with different wording and values. Committed before
 * any of the follow-up router changes in #14. A failure here is reported,
 * not fixed case by case.
 */
import type { Case } from "./cases.ts";
import type { SynthExample } from "../../mod.ts";

const ex = (...pairs: [number[], number][]): SynthExample[] =>
  pairs.map(([input, output]) => ({ input, output }));

export const HOLDOUT: Case[] = [
  // exactMath
  {
    request: "what is 3/8 + 1/4",
    wording: "exact",
    expected: { tool: "exactMath", expression: "3/8 + 1/4" },
  },
  {
    request: "calculate 9 * (2 - 5)",
    wording: "exact",
    expected: { tool: "exactMath", expression: "9 * (2 - 5)" },
  },
  {
    request: "(2/5)^3",
    wording: "exact",
    expected: { tool: "exactMath", expression: "(2/5)^3" },
  },
  {
    request: "compute 1.25 + 3.5 - 0.75",
    wording: "exact",
    expected: { tool: "exactMath", expression: "1.25 + 3.5 - 0.75" },
  },
  {
    request: "what's 100 / 8?",
    wording: "exact",
    expected: { tool: "exactMath", expression: "100 / 8" },
  },
  {
    request: "what is three quarters minus one half",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "3/4 - 1/2" },
  },
  {
    request: "add 2/9 to 5/9",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "2/9 + 5/9" },
  },
  {
    request: "what's 8 times 12",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "8 * 12" },
  },
  {
    request: "divide 7 by 3 exactly",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "7 / 3" },
  },
  {
    request: "how much is a third of 9/10",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "9/10 / 3" },
  },
  {
    request: "take 2/3 away from 5/6",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "5/6 - 2/3" },
  },

  // synthesizeFunction
  {
    request: "find a function where [2,2] -> 4; [3,5] -> 15",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[2, 2], 4], [[3, 5], 15]),
    },
  },
  {
    request: "[4,1,7] -> 1; [9,6] -> 6",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[4, 1, 7], 1], [[9, 6], 6]),
    },
  },
  {
    request: "synthesize: [1] -> 1; [1,2] -> 5; [1,2,3] -> 14",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1], 1], [[1, 2], 5], [[1, 2, 3], 14]),
    },
  },
  {
    request: "which program maps [5,5,5] -> 15; [2] -> 2",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[5, 5, 5], 15], [[2], 2]),
    },
  },
  {
    request: "find a function where [6,3] -> 2; [8,1,1] -> 3",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[6, 3], 2], [[8, 1, 1], 3]),
    },
  },
  {
    request: "[2,2] should become 4 and [3,5] should become 15",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[2, 2], 4], [[3, 5], 15]),
    },
  },
  {
    request: "input 1,2,3 output 6; input 10,10 output 20 — find the rule",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 6], [[10, 10], 20]),
    },
  },
  {
    request: "for [4,1,7] I want 1 and for [9,6] I want 6",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[4, 1, 7], 1], [[9, 6], 6]),
    },
  },
  {
    request: "g([1,1]) = 2, g([4,4]) = 8, what is g?",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 1], 2], [[4, 4], 8]),
    },
  },
  {
    request: "[3,3] => 9; [2,5] => 10",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[3, 3], 9], [[2, 5], 10]),
    },
  },
  {
    request: "the length of [7,7,7] is 3 and of [1] is 1; find it",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[7, 7, 7], 3], [[1], 1]),
    },
  },

  // convertUnits
  {
    request: "convert 3 feet to meters",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 3, from: "ft", to: "m" },
  },
  {
    request: "convert 42 kilometers to miles",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 42, from: "km", to: "mi" },
  },
  {
    request: "how many inches are in 2 feet",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 2, from: "ft", to: "in" },
  },
  {
    request: "50 pounds in kilograms",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 50, from: "lb", to: "kg" },
  },
  {
    request: "convert 7.5 centimeters to inches",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 7.5, from: "cm", to: "in" },
  },
  {
    request: "a marathon is 42 km, how many miles is that",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 42, from: "km", to: "mi" },
  },
  {
    request: "change 9 metres into feet",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 9, from: "m", to: "ft" },
  },
  {
    request: "my bag weighs 23 kg — in lb please",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 23, from: "kg", to: "lb" },
  },
  {
    request: "what does 15 cm come to in inches",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 15, from: "cm", to: "in" },
  },
  {
    request: "how heavy is 160 lbs in kilos",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 160, from: "lb", to: "kg" },
  },
  {
    request: "put a foot into centimetres",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 1, from: "ft", to: "cm" },
  },

  // searchCorpus (examples/corpus)
  {
    request: "what does the corpus say about the moon pulls the water",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "moon" },
  },
  {
    request: "search my notes for a good chart shows",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "chart" },
  },
  {
    request: "tell me about the children collect shells",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "shells" },
  },
  {
    request: "continue: in the spring the gardener",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "gardener" },
  },
  {
    request: "what does the corpus say about the marsh grass",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "marsh" },
  },
  {
    request: "what do the fishermen do in the morning?",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "fishermen" },
  },
  {
    request: "is there anything about seeds in my notes",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "seed" },
  },
  {
    request: "how often does the water rise each day",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "water" },
  },
  {
    request: "what colour is the harbor water in the evening",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "harbor" },
  },
  {
    request: "what does the gardener feed the beans",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "beans" },
  },
  {
    request: "look up where the rocks hide",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "rocks" },
  },

  // Should get no call. Several share words with a tool on purpose.
  {
    request: "convert this spreadsheet to CSV",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "what time is high tide in Boston tomorrow",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "calculate the fastest route to the harbor",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "translate good morning into French",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "order 3 pounds of tomatoes for delivery",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "find a function room for 40 people",
    wording: "out-of-scope",
    expected: { tool: null },
  },
];
