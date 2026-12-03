import { readFileSync, statSync } from "node:fs";
import { DEBATE_FORMATS, SPEECH_TYPES, type DebateFormat } from "../contract.js";

/**
 * The team rubric, server/rubrics/debate-rubric.json. This file reads it,
 * checks it, and picks out the part the judge needs for one speech.
 *
 * Shape (keys are the exact names the submit picker sends):
 *   _scale      { min, max, anchors: { "1": "...", ... } }       applies to every speech
 *   _delivery   [{ signal, source: "transcript" | "audio", measure_for }]
 *   <format>    { _reference?, grader_notes?: string[],
 *                 categories: { <category>: [{ signal, measure_for }] },
 *                 speeches: { <speech>: { graded, minutes?, subsections?: [{ name, category, measure_for, notes? }] } } }
 * Keys starting with "_" inside a format (e.g. _reference) are for people and
 * are never sent to the model.
 */

/** The four categories the judge scores. Rubric rows must belong to one of them. */
export const JUDGE_CATEGORIES = ["Delivery", "Argumentation", "Evidence & Warrants", "Refutation & Weighing"] as const;
export type JudgeCategory = (typeof JUDGE_CATEGORIES)[number];

export interface RubricRow {
  signal: string;
  measure_for: string;
}
export interface DeliveryRow extends RubricRow {
  /** "audio" rows need audio analysis, which doesn't exist yet, so they are not sent. */
  source: "transcript" | "audio";
}
export interface Subsection {
  name: string;
  category: JudgeCategory;
  measure_for: string;
  notes?: string;
}
export interface SpeechRubric {
  graded: boolean;
  minutes?: number | null;
  subsections?: Subsection[];
}
export interface FormatRubric {
  grader_notes?: string[];
  categories: Partial<Record<JudgeCategory, RubricRow[]>>;
  speeches: Record<string, SpeechRubric>;
}
export interface Rubric {
  _scale?: { min?: number; max?: number; anchors?: Record<string, string> };
  _delivery?: DeliveryRow[];
  formats: Partial<Record<DebateFormat, FormatRubric>>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const isCategory = (v: unknown): v is JudgeCategory => (JUDGE_CATEGORIES as readonly unknown[]).includes(v);

/** Checks a parsed rubric file. Returns the problems found; an empty list means it can be used. */
export function validateRubric(raw: unknown): { rubric: Rubric; problems: string[] } {
  const problems: string[] = [];
  const rubric: Rubric = { formats: {} };
  if (!isObj(raw)) return { rubric, problems: ["the rubric is not a JSON object"] };

  if (raw._scale !== undefined) {
    if (!isObj(raw._scale)) problems.push("_scale must be an object");
    else rubric._scale = raw._scale as Rubric["_scale"];
  }
  if (raw._delivery !== undefined) {
    if (!Array.isArray(raw._delivery)) problems.push("_delivery must be a list");
    else {
      raw._delivery.forEach((d, i) => {
        if (!isObj(d) || !text(d.signal) || !text(d.measure_for)) problems.push(`_delivery[${i}] needs a signal and measure_for`);
        else if (d.source !== "transcript" && d.source !== "audio") problems.push(`_delivery "${d.signal}": source must be "transcript" or "audio"`);
      });
      rubric._delivery = raw._delivery as DeliveryRow[];
    }
  }

  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith("_")) continue;
    if (!(DEBATE_FORMATS as readonly string[]).includes(key)) {
      problems.push(`"${key}" isn't a format the picker offers (${DEBATE_FORMATS.join(", ")})`);
      continue;
    }
    const format = key as DebateFormat;
    if (!isObj(value)) {
      problems.push(`${format} must be an object`);
      continue;
    }
    if (value.grader_notes !== undefined && (!Array.isArray(value.grader_notes) || !value.grader_notes.every(text))) {
      problems.push(`${format}.grader_notes must be a list of sentences`);
    }
    if (!isObj(value.categories)) problems.push(`${format}.categories is missing`);
    else {
      for (const [cat, rows] of Object.entries(value.categories)) {
        if (!isCategory(cat)) problems.push(`${format}.categories: "${cat}" isn't one of ${JUDGE_CATEGORIES.join(", ")}`);
        if (!Array.isArray(rows)) problems.push(`${format}.categories["${cat}"] must be a list`);
        else rows.forEach((r, i) => {
          if (!isObj(r) || !text(r.signal) || !text(r.measure_for)) problems.push(`${format}.categories["${cat}"][${i}] needs a signal and measure_for`);
        });
      }
    }
    if (!isObj(value.speeches)) problems.push(`${format}.speeches is missing`);
    else {
      for (const [speech, s] of Object.entries(value.speeches)) {
        const where = `${format} → "${speech}"`;
        if (!SPEECH_TYPES[format].includes(speech)) problems.push(`${where} isn't a speech the picker offers for ${format}`);
        if (!isObj(s) || typeof s.graded !== "boolean") {
          problems.push(`${where} needs "graded": true or false`);
          continue;
        }
        if (s.minutes !== undefined && s.minutes !== null && typeof s.minutes !== "number") problems.push(`${where}.minutes must be a number or null`);
        if (s.subsections !== undefined && !Array.isArray(s.subsections)) problems.push(`${where}.subsections must be a list`);
        else (s.subsections ?? []).forEach((sub: unknown, i: number) => {
          if (!isObj(sub) || !text(sub.name) || !text(sub.measure_for)) problems.push(`${where}.subsections[${i}] needs a name and measure_for`);
          else if (!isCategory(sub.category)) problems.push(`${where} → "${sub.name}": category must be one of ${JUDGE_CATEGORIES.join(", ")}`);
        });
      }
    }
    rubric.formats[format] = value as unknown as FormatRubric;
  }
  return { rubric, problems };
}

/** A rubric file that can't be used. `problems` lists why, for the server log. */
export class RubricError extends Error {
  constructor(public problems: string[]) {
    super(`The rubric file has ${problems.length} problem(s): ${problems.join("; ")}`);
    this.name = "RubricError";
  }
}

let cache: { file: string; mtimeMs: number; rubric: Rubric } | null = null;

/**
 * Reads and checks the rubric file. Throws RubricError if it can't be used.
 * Re-reads only when the file changes, so editing the rubric needs no restart.
 */
export function loadRubric(file: string): Rubric {
  let mtimeMs: number;
  let raw: unknown;
  try {
    mtimeMs = statSync(file).mtimeMs;
    if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.rubric;
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new RubricError([`can't read ${file}: ${e instanceof Error ? e.message : String(e)}`]);
  }
  const { rubric, problems } = validateRubric(raw);
  if (problems.length) throw new RubricError(problems);
  cache = { file, mtimeMs, rubric };
  return rubric;
}

/**
 * The rubric for one speech as compact text for the judge, or null when that
 * speech has no rubric: its format or speech is missing, it's marked
 * "graded": false (Crossfire, Cross-Examination), or it has no rows at all.
 * Sends only what applies: the scale, the transcript-based delivery rows,
 * the format's notes and category rows, and that speech's subsections.
 */
export function rubricPrompt(rubric: Rubric, format: string, speechType: string): string | null {
  const f = rubric.formats[format as DebateFormat];
  const speech = f?.speeches[speechType];
  if (!f || !speech || !speech.graded) return null;
  const subsections = speech.subsections ?? [];
  const categoryRows = Object.entries(f.categories).filter(([, rows]) => rows && rows.length > 0);
  if (!subsections.length && !categoryRows.length) return null;

  const out: string[] = [];
  const s = rubric._scale;
  if (s?.anchors) {
    out.push(`Scale (score each row ${s.min ?? 1}-${s.max ?? 5}):`);
    for (const [n, d] of Object.entries(s.anchors)) out.push(`${n} = ${d}`);
  }
  if (f.grader_notes?.length) out.push("", "Grader notes:", ...f.grader_notes.map((n) => `- ${n}`));

  const delivery = (rubric._delivery ?? []).filter((d) => d.source === "transcript");
  if (delivery.length) {
    out.push("", "Delivery (score from the measured numbers):", ...delivery.map((d) => `- ${d.signal}: ${d.measure_for}`));
  }
  for (const [cat, rows] of categoryRows) {
    out.push("", `${cat}:`, ...rows!.map((r) => `- ${r.signal}: ${r.measure_for}`));
  }
  if (subsections.length) {
    const limit = typeof speech.minutes === "number" ? ` (time limit ${speech.minutes} min)` : "";
    out.push("", `This speech, ${speechType}${limit}:`);
    for (const sub of subsections) {
      out.push(`- [${sub.category}] ${sub.name}: ${sub.measure_for}${sub.notes ? ` Note: ${sub.notes}` : ""}`);
    }
  }
  return out.join("\n").trim();
}
