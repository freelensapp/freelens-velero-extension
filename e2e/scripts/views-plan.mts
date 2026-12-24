import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Which parts of the views a run of .github/workflows/views-tests.yaml runs. At night, on main, and started by hand,
// every part, and none in a run of the schedule that the gate of the workflow stops, because the run of the schedule
// just before it on the same commit ended in success. Started by hand with a base, a commit, the parts that the files
// changed since that commit reach, by the rules of e2e/views-parts.json, in order: a file of `everyPart` (the runner,
// the environment, the toolchain, the main process, this list) runs every part; a file of `noPart` (documents, unit
// tests, other workflows, configuration of the linters) runs none; any other file runs the parts whose `paths` it
// matches, and every part when it matches none, so that a file no rule knows is never left without the suites that
// could see it.

export interface ViewsPart {
  name: string;
  environment: "demo" | "definitions";
  suites: string[];
  paths: string[];
}

export interface ViewsParts {
  parts: ViewsPart[];
  everyPart: string[];
  noPart: string[];
}

export const VIEWS_PARTS_FILE = new URL("../views-parts.json", import.meta.url);

export function readViewsParts(file: URL = VIEWS_PARTS_FILE): ViewsParts {
  return JSON.parse(readFileSync(file, "utf8")) as ViewsParts;
}

const matches = (patterns: string[], file: string) => patterns.some((pattern) => new RegExp(pattern).test(file));

// The names of the parts to run, in the order of the list: every part when `changed` is undefined (a run with no
// base), otherwise the parts the changed files reach.
export function partsToRun(definition: ViewsParts, changed: string[] | undefined): string[] {
  const all = definition.parts.map((part) => part.name);

  if (changed === undefined) return all;
  const chosen = new Set<string>();

  for (const file of changed) {
    if (matches(definition.everyPart, file)) return all;
    if (matches(definition.noPart, file)) continue;
    const reached = definition.parts.filter((part) => matches(part.paths, file)).map((part) => part.name);

    if (reached.length === 0) return all;
    for (const name of reached) chosen.add(name);
  }
  return all.filter((name) => chosen.has(name));
}

// The parts as the matrix of the job takes them, without the paths, which only this script reads.
export function matrixOf(definition: ViewsParts, names: string[]) {
  return definition.parts
    .filter((part) => names.includes(part.name))
    .map(({ name, environment, suites }) => ({ name, environment, suites }));
}

export interface ViewsRun {
  // The event that started the run, for the log alone.
  event: string;
  // What the gate of the night answered, `false` in a run of the schedule that has nothing to prove.
  run: string;
  // The commit the changes are read from, empty for a run of every part.
  base: string;
}

// The parts of a run and the line of the log that says why it takes them. The gate comes first: a run it stopped takes
// no part. Without a base every part runs: git would read the range as HEAD...HEAD and list nothing. A base that is not
// the SHA of a commit stops the plan: git takes one that starts with a dash as an option, lists nothing and does not
// fail, and the check would pass with no part run.
export function planOf(
  definition: ViewsParts,
  { event, run, base }: ViewsRun,
  changedSince: (base: string) => string[],
): { names: string[]; reason: string } {
  if (run === "false") {
    return {
      names: [],
      reason:
        "No part: the run of the schedule just before this one on the same commit ended in success, and every part runs again when main moves and in the run of the entry of Monday",
    };
  }
  if (base === "") {
    const names = partsToRun(definition, undefined);

    return { names, reason: `Every part, for a run of ${event || "no event"} with no base: ${names.join(", ")}` };
  }
  if (!/^[0-9a-f]{7,40}$/.test(base)) {
    throw new Error(`The base is not a commit, 7 to 40 characters of its SHA: ${JSON.stringify(base)}`);
  }
  const changed = changedSince(base);
  const names = partsToRun(definition, changed);

  return {
    names,
    reason: `Files changed since ${base}: ${changed.length}, which reach ${names.length > 0 ? names.join(", ") : "no part"}`,
  };
}

// In the job: the event comes from GITHUB_EVENT_NAME, the answer of the gate of the night from RUN and the base from
// BASE_SHA, with the changed files from git, between the commit where HEAD left the base and HEAD, a renamed file by
// its old path and its new one; the matrix goes to GITHUB_OUTPUT as `parts`, with a line for the log.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const definition = readViewsParts();
  const { names, reason } = planOf(
    definition,
    {
      event: process.env.GITHUB_EVENT_NAME ?? "",
      run: process.env.RUN ?? "",
      base: process.env.BASE_SHA ?? "",
    },
    (base) =>
      execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...HEAD`], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean),
  );
  const output = process.env.GITHUB_OUTPUT;

  console.log(reason);
  if (output) appendFileSync(output, `parts=${JSON.stringify(matrixOf(definition, names))}\n`);
}
