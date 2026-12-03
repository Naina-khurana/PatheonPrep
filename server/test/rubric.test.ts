import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { config } from "../src/config.js";
import { DEBATE_FORMATS, SPEECH_TYPES } from "../src/contract.js";
import { loadRubric, RubricError, rubricPrompt, validateRubric } from "../src/pipeline/rubric.js";

const sample = {
  _scale: { min: 1, max: 5, anchors: { "1": "Absent.", "5": "Excellent." } },
  _delivery: [
    { signal: "Pace", source: "transcript", measure_for: "Words per minute" },
    { signal: "Volume", source: "audio", measure_for: "Loudness over time" },
  ],
  "Public Forum": {
    _reference: { full_round_minutes: 40, speech_order: [{ speech: "Secret reference row" }] },
    grader_notes: ["An upload is one person's section of the round."],
    categories: {
      Argumentation: [{ signal: "Position Clarity", measure_for: "States the side's position." }],
      "Refutation & Weighing": [{ signal: "Impact Comparison", measure_for: "Compares impacts." }],
    },
    speeches: {
      "Final Focus": {
        graded: true,
        minutes: 2,
        subsections: [{ name: "Ballot Ask", category: "Refutation & Weighing", measure_for: "Asks for the ballot.", notes: "Short." }],
      },
      Rebuttal: { graded: true, minutes: 4, subsections: [{ name: "Rebuttal-only row", category: "Argumentation", measure_for: "x" }] },
      Crossfire: { graded: false },
    },
  },
};

describe("validateRubric", () => {
  it("accepts a well-formed rubric", () => {
    assert.deepEqual(validateRubric(sample).problems, []);
  });

  it("names the wrong format, speech, category and source", () => {
    const bad = structuredClone(sample) as Record<string, any>;
    bad["Public Forum"].speeches["Final Focus (FF)"] = { graded: true };
    bad["Public Forum"].categories.Clarity = [];
    bad["Public Forum"].speeches["Final Focus"].subsections[0].category = "Weighing";
    bad["Public Forum"].speeches.Rebuttal = { minutes: 4 };
    bad._delivery[0].source = "video";
    bad.Parliamentary = { categories: {}, speeches: {} };
    const problems = validateRubric(bad).problems.join("\n");
    assert.match(problems, /"Final Focus \(FF\)" isn't a speech the picker offers/);
    assert.match(problems, /"Clarity" isn't one of/);
    assert.match(problems, /"Ballot Ask": category must be one of/);
    assert.match(problems, /"Rebuttal" needs "graded"/);
    assert.match(problems, /"Pace": source must be/);
    assert.match(problems, /"Parliamentary" isn't a format/);
  });
});

describe("rubricPrompt", () => {
  const rubric = validateRubric(sample).rubric;

  it("sends only what applies to the chosen speech", () => {
    const text = rubricPrompt(rubric, "Public Forum", "Final Focus")!;
    assert.match(text, /Scale \(score each row 1-5\)/);
    assert.match(text, /An upload is one person's section/);
    assert.match(text, /- Pace: Words per minute/);
    assert.match(text, /Argumentation:\n- Position Clarity/);
    assert.match(text, /This speech, Final Focus \(time limit 2 min\):/);
    assert.match(text, /- \[Refutation & Weighing\] Ballot Ask: Asks for the ballot\. Note: Short\./);
    // Not sent: audio-only delivery rows, other speeches, and the people-only reference.
    assert.doesNotMatch(text, /Volume|Rebuttal-only row|Secret reference row|full_round/);
  });

  it("has no rubric for ungraded, missing or unknown speeches", () => {
    assert.equal(rubricPrompt(rubric, "Public Forum", "Crossfire"), null);
    assert.equal(rubricPrompt(rubric, "Public Forum", "Summary"), null);
    assert.equal(rubricPrompt(rubric, "Policy", "1AC"), null);
  });
});

describe("loadRubric", () => {
  it("refuses a file that isn't valid JSON or fails the checks", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rubric-"));
    const broken = path.join(dir, "broken.json");
    writeFileSync(broken, "{ not json");
    assert.throws(() => loadRubric(broken), RubricError);
    const wrong = path.join(dir, "wrong.json");
    writeFileSync(wrong, JSON.stringify({ "Public Forum": { categories: {}, speeches: { FF: { graded: true } } } }));
    assert.throws(() => loadRubric(wrong), (e: unknown) => e instanceof RubricError && /"FF" isn't a speech/.test(e.problems.join()));
  });

  it("the repo rubric is valid and covers every graded speech in the picker", () => {
    const rubric = loadRubric(config.judgeRubricFile);
    for (const format of DEBATE_FORMATS) {
      for (const speech of SPEECH_TYPES[format]) {
        const text = rubricPrompt(rubric, format, speech);
        if (speech === "Crossfire" || speech === "Cross-Examination") assert.equal(text, null, `${format} ${speech} should not be graded`);
        else assert.ok(text, `${format} → ${speech} has no rubric`);
      }
    }
  });
});
