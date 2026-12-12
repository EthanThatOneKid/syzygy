/**
 * The 50-request test set for the tool-router experiment.
 *
 * Written and committed before the router, so the router could not be tuned
 * to it. "exact" requests use the wording or notation of the tool's examples
 * in tools.ts; "reworded" requests ask for the same thing in other words.
 */
import type { SynthExample } from "../../mod.ts";

export type Wording = "exact" | "reworded" | "out-of-scope";

export type Expected =
  | { tool: "exactMath"; expression: string }
  | { tool: "synthesizeFunction"; examples: SynthExample[] }
  | { tool: "convertUnits"; amount: number; from: string; to: string }
  | { tool: "searchCorpus"; mustInclude: string }
  | { tool: null };

export interface Case {
  request: string;
  wording: Wording;
  expected: Expected;
}

const ex = (...pairs: [number[], number][]): SynthExample[] =>
  pairs.map(([input, output]) => ({ input, output }));

export const CASES: Case[] = [
  // exactMath
  {
    request: "what is 2/3 + 5/7",
    wording: "exact",
    expected: { tool: "exactMath", expression: "2/3 + 5/7" },
  },
  {
    request: "calculate (1/3)^2 - 1/9",
    wording: "exact",
    expected: { tool: "exactMath", expression: "(1/3)^2 - 1/9" },
  },
  {
    request: "2.5 * 4 - 1",
    wording: "exact",
    expected: { tool: "exactMath", expression: "2.5 * 4 - 1" },
  },
  {
    request: "compute 7/8 - 3/8, please",
    wording: "exact",
    expected: { tool: "exactMath", expression: "7/8 - 3/8" },
  },
  {
    request: "what's 12 * (3 + 4)?",
    wording: "exact",
    expected: { tool: "exactMath", expression: "12 * (3 + 4)" },
  },
  {
    request: "what is two thirds plus five sevenths",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "2/3 + 5/7" },
  },
  {
    request: "add 3/4 and 1/8",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "3/4 + 1/8" },
  },
  {
    request: "multiply 6 by 7",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "6 * 7" },
  },
  {
    request: "what do you get if you divide 10 by 4",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "10 / 4" },
  },
  {
    request: "what's half of 3/5",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "3/5 / 2" },
  },
  {
    request: "subtract 1/6 from 1/2",
    wording: "reworded",
    expected: { tool: "exactMath", expression: "1/2 - 1/6" },
  },

  // synthesizeFunction
  {
    request: "find a function where [1,2,3] -> 14; [4,5] -> 41",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 14], [[4, 5], 41]),
    },
  },
  {
    request: "[3,1,2] -> 3; [5,9] -> 9",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[3, 1, 2], 3], [[5, 9], 9]),
    },
  },
  {
    request: "synthesize: [1,2] -> 3; [10,20] -> 30",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2], 3], [[10, 20], 30]),
    },
  },
  {
    request: "what program maps [2,4] -> 8; [3,3] -> 9",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[2, 4], 8], [[3, 3], 9]),
    },
  },
  {
    request: "find a function where [] -> 0; [5] -> 5; [1,1] -> 2",
    wording: "exact",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[], 0], [[5], 5], [[1, 1], 2]),
    },
  },
  {
    request: "find a function that turns [1,2,3] into 14 and [4,5] into 41",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 14], [[4, 5], 41]),
    },
  },
  {
    request:
      "given 1,2,3 the answer is 6 and given 4,5 it is 9, what's the rule?",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 6], [[4, 5], 9]),
    },
  },
  {
    request: "[1,2,3] gives 3, [7,1] gives 2 — what function is that?",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 3], [[7, 1], 2]),
    },
  },
  {
    request: "f([2,3]) = 5 and f([10,1]) = 11; find f",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[2, 3], 5], [[10, 1], 11]),
    },
  },
  {
    request: "write a function: [1,2,3] => 6; [4,5] => 9",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[1, 2, 3], 6], [[4, 5], 9]),
    },
  },
  {
    request: "the max of [3,8,2] is 8 and of [1,4] is 4; generalize",
    wording: "reworded",
    expected: {
      tool: "synthesizeFunction",
      examples: ex([[3, 8, 2], 8], [[1, 4], 4]),
    },
  },

  // convertUnits
  {
    request: "convert 5 miles to km",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 5, from: "mi", to: "km" },
  },
  {
    request: "convert 100 cm to inches",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 100, from: "cm", to: "in" },
  },
  {
    request: "how many feet are in 3 meters",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 3, from: "m", to: "ft" },
  },
  {
    request: "10 kg in pounds",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 10, from: "kg", to: "lb" },
  },
  {
    request: "convert 2.5 kilometers to meters",
    wording: "exact",
    expected: { tool: "convertUnits", amount: 2.5, from: "km", to: "m" },
  },
  {
    request: "how far is 5 miles in kilometres",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 5, from: "mi", to: "km" },
  },
  {
    request: "I weigh 70 kilograms, what is that in lbs",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 70, from: "kg", to: "lb" },
  },
  {
    request: "turn 12 inches into centimeters",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 12, from: "in", to: "cm" },
  },
  {
    request: "what's 6 feet in metres",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 6, from: "ft", to: "m" },
  },
  {
    request: "express a mile in feet",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 1, from: "mi", to: "ft" },
  },
  {
    request: "how many pounds is 3 kilos",
    wording: "reworded",
    expected: { tool: "convertUnits", amount: 3, from: "kg", to: "lb" },
  },

  // searchCorpus (examples/corpus)
  {
    request: "what does the corpus say about the tide comes in",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "tide" },
  },
  {
    request: "search my notes for the keeper of the lighthouse",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "lighthouse" },
  },
  {
    request: "tell me about the gardener feeds the soil",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "gardener" },
  },
  {
    request: "continue: in the evening the harbor is",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "harbor" },
  },
  {
    request: "what does the corpus say about good soil",
    wording: "exact",
    expected: { tool: "searchCorpus", mustInclude: "soil" },
  },
  {
    request: "what happens when the sea rises over the beach?",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "rises" },
  },
  {
    request: "anything in my notes about fishermen?",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "fishermen" },
  },
  {
    request: "remind me what the lighthouse keeper writes in the evening",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "lighthouse" },
  },
  {
    request: "how does the gardener look after roses",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "roses" },
  },
  {
    request: "describe the harbor at dawn",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "harbor" },
  },
  {
    request: "what pulls the water toward the shore",
    wording: "reworded",
    expected: { tool: "searchCorpus", mustInclude: "pulls" },
  },

  // Should refuse: no tool fits. Several share words with a tool on purpose.
  {
    request: "book me a flight to Denver on Friday",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "what's the weather in the harbor tomorrow",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "send an email to my mom",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "convert my resume to a PDF",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "what is the capital of France",
    wording: "out-of-scope",
    expected: { tool: null },
  },
  {
    request: "calculate my taxes for 2026",
    wording: "out-of-scope",
    expected: { tool: null },
  },
];
