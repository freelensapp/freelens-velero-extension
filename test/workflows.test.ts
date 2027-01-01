import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WITHOUT_A_CONTROLLER } from "../e2e/scripts/local-fixtures.mts";

// The rules of the workflows that run tests, read as files (docs/development/TESTING.md, "When The Long Suites Run"):
// what each of them may run, and the gate of the end to end tests. The hosted runners are shared by the repositories
// of the organization, so the suites of the views, which hold them for longer than twenty minutes, run on a
// workstation.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// What a workflow or an action does, without the lines of its comments.
const withoutComments = (text: string) => text.replace(/^[ \t]*#.*$/gm, "");

// The commands that run a test or reach a cluster, as a workflow, an action or a script of package.json writes them.
const COMMANDS = [
  // A script of package.json by its name, wherever it is written: after pnpm, in a matrix, in an `env`.
  /(?<![\w./-])(?:(?:test|e2e|demo):[\w:-]+|pre-review)/g,
  // The two scripts whose name is a word, after pnpm and its flags.
  /(?<=\bpnpm(?:\s+(?:run|-\S+))*\s+)(?:test|e2e)(?![\w:./-])/g,
  // A script of the test environment with its action, and Vitest, with no script of package.json.
  /[\w-]+\.mts(?:[ \t]+[^\s"']+)?/g,
  /\bvitest\b/g,
];

// The commands of a text, each once, one written on several lines read as on one.
function commandsOf(text: string): string[] {
  const script = withoutComments(text).replace(/\s*\\\n\s*/g, " ");

  return [...new Set(COMMANDS.flatMap((command) => script.match(command) ?? []))].sort();
}

describe("the tests the workflows run", () => {
  const files = readdirSync(new URL("../.github", import.meta.url), { encoding: "utf8", recursive: true })
    .filter((name) => /^(?:workflows|actions)\/.+\.ya?ml$/.test(name))
    .sort();
  const run = Object.fromEntries(
    files.map((name) => [name, commandsOf(read(`.github/${name}`))]).filter(([, commands]) => commands.length > 0),
  ) as Record<string, string[]>;

  it("are the ones of this list, which has no way to start the suites of the views", () => {
    expect(run).toEqual({
      "workflows/e2e-tests.yaml": ["e2e", "e2e:cluster:down", "e2e:cluster:up"],
      "workflows/integration-tests.yaml": [
        "e2e:cluster:down",
        "e2e:cluster:up:definitions",
        "local-demo.mts integration",
      ],
      "workflows/unit-tests.yaml": ["test:unit"],
    });
  });

  it("run on a schedule in the workflow of the end to end tests alone", () => {
    expect(
      Object.keys(run).filter((name) => /\bschedule["']?:/.test(withoutComments(read(`.github/${name}`)))),
    ).toEqual(["workflows/e2e-tests.yaml"]);
  });

  it.each([
    ["run: pnpm e2e:views", "e2e:views"],
    ["run: corepack pnpm --color=always run pre-review", "pre-review"],
    ["script: [e2e:views, pre-review]", "e2e:views"],
    ["run: node e2e/scripts/local-demo.mts views --context kind-freelens-velero-dev", "local-demo.mts views"],
    ["node e2e/scripts/local-demo.mts \\\n  views", "local-demo.mts views"],
    ["run: pnpm demo:up", "demo:up"],
    ["run: pnpm test:integration velero-e2e", "test:integration"],
    ["run: pnpm exec vitest run --config vitest.integration.config.ts", "vitest"],
  ])("are read in a step by each way to start the suites of the views: %s", (step, command) => {
    expect(commandsOf(step)).toContain(command);
  });

  it("are read by its name in every script of package.json that runs a test or reaches a cluster, and not in a comment", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    const names = Object.keys(scripts).filter((name) => commandsOf(scripts[name]).length > 0);

    expect(names).toEqual(expect.arrayContaining(["demo:up", "e2e:views", "pre-review"]));
    expect(names.filter((name) => !commandsOf(`run: pnpm ${name}`).includes(name))).toEqual([]);
    expect(commandsOf("      # As `pnpm e2e:views` runs them.\n")).toEqual([]);
  });

  it("leave to the two commands of the guide every suite of the views, the pre-review and FND-10, each once and on the environment it needs, and no session of the integration test", () => {
    const guide = read("docs/development/TESTING.md");
    const runs = [
      ...guide.matchAll(/^E2E_ENVIRONMENT=([a-z]+) E2E_TEST_PATTERN="([a-z0-9 -]+)" pnpm e2e:views$/gm),
    ].map((match) => ({ environment: match[1], names: match[2].split(" ") }));
    const suites = ["e2e/__tests__", "integration/__tests__"].flatMap((directory) =>
      readdirSync(new URL(`../${directory}`, import.meta.url), { encoding: "utf8", recursive: true })
        .filter((name) => name.endsWith(".tests.ts"))
        .map((name) => `${directory}/${name}`),
    );
    // Vitest takes a name as a part of the path of a file.
    const started = (names: string[]) => suites.filter((suite) => names.some((name) => suite.includes(name)));

    expect(runs.map(({ environment }) => environment)).toEqual(["demo", "definitions"]);
    // The suites of the second count every write of a schedule, and the server of the demo makes one a minute.
    expect(runs[1].names).toEqual(WITHOUT_A_CONTROLLER);
    expect(suites.length).toBeGreaterThan(16);
    expect(runs.flatMap(({ names }) => started(names)).sort()).toEqual(
      suites
        .filter((suite) => suite.startsWith("e2e/") || suite === "integration/__tests__/extensions.tests.ts")
        .sort(),
    );
    // Each run brings its environment up before the suites, and takes it down after them.
    expect(guide).toMatch(
      /\npnpm demo:up\nE2E_ENVIRONMENT=demo [^\n]+\nnode [^\n]+ fixtures-cleanup [^\n]+\nnode [^\n]+ verify [^\n]+\npnpm demo:down\n/,
    );
    expect(guide).toMatch(
      /\npnpm e2e:cluster:up:definitions\nnode [^\n]+ fixtures-static [^\n]+\nE2E_ENVIRONMENT=definitions [^\n]+\npnpm e2e:cluster:down\n/,
    );
  });
});

describe("the runs of the end to end tests, at night and by hand", () => {
  // The workflow: what starts it, the entries of its schedule, the job that holds the gate and the script of the gate
  // as its step runs it. The job is held whole, from the line of its id to its last line. The lines of the step after
  // the script, which are what the step gives the script, are held too, every one of them, past an empty line as well.
  const workflow = read(".github/workflows/e2e-tests.yaml");
  const on = workflow.slice(workflow.indexOf("\non:\n") + 1, workflow.indexOf("\npermissions:\n") + 1);
  const entries = [...on.matchAll(/^ {4}- cron: (.*)$/gm)].map((match) => match[1]);
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + 1).match(/^ {2}[\w-]+:\n(?:(?: {4}[^\n]*)?\n)+/gm) ?? [];
  const job = jobs.find((text) => /\n {8}id: decide\n/.test(text)) ?? "";
  const step = /\n {8}id: decide\n {8}run: \|\n((?: {10}[^\n]*\n)+)((?:\n* {8}[^\n]*\n)*)/.exec(workflow);
  const gate = step?.[1].replace(/^ {10}/gm, "") ?? "";
  const given = step?.[2] ?? "";

  // A run as the gate reads it: the repository, the commit and the id of the run, the same in every case.
  const repository = "synthetic-owner/synthetic-extension";
  const commit = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
  const id = "30000000001";

  // The gate, run once as its step runs it, under `bash -e`, with a `gh` of the test in the place of the real one: a
  // function of the shell of the gate, so that a case starts one process and asks GitHub nothing. That `gh` writes its
  // arguments, one on a line, prints what the case has it answer, which from the real one is the word the filter of
  // the gate gives for the run just before this one (how it ended, its status while it has not ended, `none` with no
  // such run), and ends with the status of the case. A case reads the status of the shell, the answer of the gate, its
  // log, what the shell wrote of an error and what `gh` was asked.
  function decide({
    event,
    schedule,
    answer,
    status,
  }: {
    event: string;
    schedule: string;
    answer: string;
    status: number;
  }) {
    const directory = mkdtempSync(join(tmpdir(), "gate-"));

    try {
      const output = join(directory, "output");
      const asked = join(directory, "asked");
      const gh = 'gh() { printf "%s\\n" "$@" >> "$ASKED"; printf "%s" "$ANSWER"; return "$STATUS"; }';

      writeFileSync(output, "");
      writeFileSync(asked, "");
      const result = spawnSync("/bin/bash", ["-e", "-c", [gh, gate].join("\n")], {
        env: {
          GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: repository,
          GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/e2e-tests.yaml@refs/heads/main`,
          GITHUB_SHA: commit,
          GITHUB_RUN_ID: id,
          SCHEDULE: schedule,
          ASKED: asked,
          ANSWER: answer,
          STATUS: `${status}`,
        },
        encoding: "utf8",
        timeout: 10_000,
      });

      return {
        status: result.status,
        output: readFileSync(output, "utf8"),
        log: result.stdout,
        errors: result.stderr,
        asked: readFileSync(asked, "utf8").split("\n").slice(0, -1),
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  it("start at night and by hand, never for a push or a pull request", () => {
    expect([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1])).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("are due at night by two entries at the same hour and minute, one for every day but Monday and one for Monday", () => {
    expect(entries).toEqual(["47 5 * * 0,2-6", "47 5 * * 1"]);
  });

  it("have a gate, and no other workflow has one", () => {
    const withAGate = readdirSync(new URL("../.github/workflows", import.meta.url)).filter((name) =>
      read(`.github/workflows/${name}`).includes("id: decide"),
    );

    expect(withAGate).toEqual(["e2e-tests.yaml"]);
    // A run runs unless the gate finds that it has nothing to prove.
    expect(gate).toMatch(/^run=true\n/);
  });

  it("read no clock and nothing of git: the script of the gate names neither date nor git", () => {
    // The gate decides by the runs GitHub lists. A gate that called `date` or `git` would decide by the day of the week
    // or by the age of the last commit too, and the cases that run it could miss that: they give it a `gh` of their
    // own, and the `date` and the `git` it would find are the ones of the machine.
    expect(gate).not.toMatch(/\b(?:date|git)\b/);
  });

  it("give the gate the token that reads the runs and the entry that started the run, and its job the permission to read the runs", () => {
    expect(given).toMatch(
      /^ {8}env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {10}SCHEDULE: \$\{\{ github\.event\.schedule \}\}\n$/,
    );
    // The permissions of a job replace the ones of the workflow: the job only asks GitHub, checks nothing out and has
    // no other.
    expect(job).not.toMatch(/\n {8}uses: /);
    expect(/\n {4}permissions:\n((?: {6}[^\n]*\n)+)/.exec(job)?.[1]).toBe("      actions: read\n");
  });

  it("are decided every time: neither the step of the gate nor its job has a condition, and a job of the gate that fails fails the run", () => {
    // A step that is skipped gives no answer: the end to end tests, which run on `true`, would be skipped in a green
    // run. The step begins with its name, its id and its script, with no `if:` among them, and the lines after the
    // script are held with what the step gives it. The job has no `if:` of its own, and no `continue-on-error`, which
    // lets a run pass when the job fails: a run that passed that way, with no suite run, would be read by the next one
    // as a success.
    expect(job).toMatch(/\n {6}- name: Decide\n {8}id: decide\n {8}run: \|\n/);
    expect(job).not.toMatch(/\n {4}if:/);
    expect(job).not.toMatch(/\n {4}continue-on-error:/);
  });

  it("run the gate under the shell of the cases: the workflow gives its steps no `defaults`, of its own or of a job", () => {
    // The step of the gate names no shell, so the runner runs its script under `bash -e`, as the cases below do. A
    // `defaults` of the workflow or of a job could give it another shell, which the cases would not see.
    expect(workflow).not.toMatch(/^(?: {4})?defaults:/m);
  });

  it("ask GitHub for the runs of the schedule of their own workflow on the commit, with no status in the request, and for the end or the status of the one just before their own", () => {
    const { asked } = decide({ event: "schedule", schedule: entries[0], answer: "none\n", status: 0 });

    expect(asked).toEqual([
      "api",
      `repos/${repository}/actions/workflows/e2e-tests.yaml/runs?event=schedule&head_sha=${commit}&per_page=100`,
      "--jq",
      `[.workflow_runs[] | select(.id < ${id})] | max_by(.id) | .conclusion // .status // "none"`,
    ]);
    // The request names no status at all: a list of the completed runs alone would leave out a run that is still
    // going, and the gate would read the run before that one. The status of each run comes with the answer.
    expect(asked.join("\n")).not.toContain("status=");
  });

  it("skip the suite only when the run of the schedule just before on the commit has ended in success, and run it with no earlier run, after any other end, and while that run is still going or waiting", () => {
    // What the real `gh` prints: `none` with no earlier run; how the run just before this one ended, in the words
    // GitHub has for the end of a run; and, while that run has not ended, its status, in the words GitHub has for a
    // run that is going or waiting. A run that has not ended has not succeeded.
    for (const [last, run] of [
      ["none", "true"],
      ["success", "false"],
      ["failure", "true"],
      ["cancelled", "true"],
      ["timed_out", "true"],
      ["startup_failure", "true"],
      ["action_required", "true"],
      ["neutral", "true"],
      ["skipped", "true"],
      ["stale", "true"],
      ["in_progress", "true"],
      ["queued", "true"],
      ["waiting", "true"],
      ["requested", "true"],
      ["pending", "true"],
    ] as const) {
      const decided = decide({ event: "schedule", schedule: entries[0], answer: `${last}\n`, status: 0 });

      expect([last, decided]).toMatchObject([
        last,
        {
          status: 0,
          output: `run=${run}\n`,
          log: `The last earlier run of the schedule on ${commit}: ${last}: run=${run}\n`,
          errors: "",
        },
      ]);
    }
  });

  it("run the suite when the answer is not `success` to the letter: nothing at all, or a word that is neither the end nor the status of a run", () => {
    for (const answer of ["", "\n", "null\n", "Success\n", "successful\n", "success failure\n", " success\n"]) {
      const decided = decide({ event: "schedule", schedule: entries[0], answer, status: 0 });

      // The shell drops the end of the line of the answer, and the gate says the rest as it read it.
      expect([answer, decided]).toMatchObject([
        answer,
        {
          status: 0,
          output: "run=true\n",
          log: `The last earlier run of the schedule on ${commit}: ${answer.replace(/\n$/, "")}: run=true\n`,
          errors: "",
        },
      ]);
    }
  });

  it("run the suite when the earlier runs cannot be read", () => {
    // A `gh` that fails, with nothing printed and with `success` printed before it failed.
    for (const answer of ["", "success\n"]) {
      const decided = decide({ event: "schedule", schedule: entries[0], answer, status: 1 });

      expect([answer, decided]).toMatchObject([
        answer,
        {
          status: 0,
          output: "run=true\n",
          log: "The earlier runs of the schedule could not be read: run=true\n",
          errors: "",
        },
      ]);
    }
  });

  it("run the suite for the entry of Monday whatever the run just before did, and by hand, and ask GitHub nothing", () => {
    // The `gh` of these cases would answer that the run just before this one ended in success: it is not asked.
    expect(decide({ event: "schedule", schedule: entries[1], answer: "success\n", status: 0 })).toEqual({
      status: 0,
      output: "run=true\n",
      log: "The entry of Monday started the run: run=true\n",
      errors: "",
      asked: [],
    });
    expect(decide({ event: "workflow_dispatch", schedule: "", answer: "success\n", status: 0 })).toEqual({
      status: 0,
      output: "run=true\n",
      log: "",
      errors: "",
      asked: [],
    });
  });

  it("are decided by the run just before when the schedule names no entry, which is not taken for the entry of Monday", () => {
    for (const [last, run] of [
      ["none", "true"],
      ["success", "false"],
      ["failure", "true"],
      ["in_progress", "true"],
    ] as const) {
      const decided = decide({ event: "schedule", schedule: "", answer: `${last}\n`, status: 0 });

      expect([last, decided]).toMatchObject([
        last,
        {
          status: 0,
          output: `run=${run}\n`,
          log: `The last earlier run of the schedule on ${commit}: ${last}: run=${run}\n`,
          errors: "",
        },
      ]);
    }
  });

  it("hold the suite to the gate", () => {
    expect(workflow).toMatch(/\n {4}outputs:\n {6}run: \$\{\{ steps\.decide\.outputs\.run \}\}\n/);
    expect(workflow).toMatch(
      /\n {4}name: e2e tests\n {4}needs: night\n {4}if: \$\{\{ needs\.night\.outputs\.run == 'true' \}\}\n/,
    );
  });

  it("let no suite fail in a green run: no job has `continue-on-error`, and neither has the step that runs the suite", () => {
    // With that key on its job or on its step, a suite that fails can leave a green run, and the gate of the next runs
    // of the other entry then reads a success and skips the suite, until main moves or the entry of Monday. No job has
    // the key among its own. The step that runs the suite is held whole: its name and its script, then one empty line
    // and the step that follows.
    expect(workflow).not.toMatch(/\n {4}continue-on-error:/);
    expect(workflow).toMatch(
      /\n {6}- name: Run the fixtures and the transport proof\n {8}run: pnpm --color=always e2e\n\n {6}- name: /,
    );
  });
});
