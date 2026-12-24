import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WITHOUT_A_CONTROLLER } from "../e2e/scripts/local-fixtures.mts";
import { matrixOf, partsToRun, planOf, readViewsParts } from "../e2e/scripts/views-plan.mts";

const definition = readViewsParts();
const every = ["artifacts", "pre-review", "volumes-and-server", "static-views-1", "static-views-2", "actions"];
const statics = ["static-views-1", "static-views-2"];

describe("the parts of the views a run takes", () => {
  const nothingRead = () => {
    throw new Error("The changes are read only for a base");
  };
  // What the plan says of a run of the schedule that the gate stopped.
  const stopped =
    "No part: the run of the schedule just before this one on the same commit ended in success, and every part runs again when main moves and in the run of the entry of Monday";

  it("runs every part at night and by hand with no base, and says so", () => {
    expect(partsToRun(definition, undefined)).toEqual(every);
    for (const event of ["schedule", "workflow_dispatch"]) {
      expect(planOf(definition, { event, run: "true", base: "" }, nothingRead)).toEqual({
        names: every,
        reason: `Every part, for a run of ${event} with no base: ${every.join(", ")}`,
      });
    }
  });

  it("runs by hand with a base the parts the files changed since that commit reach", () => {
    const run = { event: "workflow_dispatch", run: "true", base: "0a1b2c3d" };
    const asked: string[] = [];
    const changed = (files: string[]) => (base: string) => {
      asked.push(base);
      return files;
    };

    expect(planOf(definition, run, changed(["README.md", "src/renderer/pages/overview-page.tsx"]))).toEqual({
      names: statics,
      reason: `Files changed since 0a1b2c3d: 2, which reach ${statics.join(", ")}`,
    });
    expect(planOf(definition, run, changed(["README.md"]))).toEqual({
      names: [],
      reason: "Files changed since 0a1b2c3d: 1, which reach no part",
    });
    expect(asked).toEqual(["0a1b2c3d", "0a1b2c3d"]);
  });

  it("refuses a base that is not the SHA of a commit, before git reads it", () => {
    for (const base of ["--output=x", "-p", "main", "origin/main", "HEAD", "0a1b2c", "0a1b2c3d ", "0a1b2c3d\n", " "]) {
      expect(() => planOf(definition, { event: "workflow_dispatch", run: "true", base }, nothingRead)).toThrow(
        `The base is not a commit, 7 to 40 characters of its SHA: ${JSON.stringify(base)}`,
      );
    }
    for (const base of ["0a1b2c3", "b67ec2d62ec2f92b305e8d66c2f1f4e531ba4173"]) {
      expect(planOf(definition, { event: "workflow_dispatch", run: "true", base }, () => []).names).toEqual([]);
    }
  });

  it("runs no part in a run of the schedule that the gate stopped, and says why", () => {
    expect(planOf(definition, { event: "schedule", run: "false", base: "" }, nothingRead)).toEqual({
      names: [],
      reason: stopped,
    });
  });

  it("reads the answer of the gate from RUN, as its step gives it, and writes the parts where the jobs that follow read them", () => {
    // The script as the step runs it, once for each answer of the gate: no test of `planOf` sees which variable the
    // script reads the answer from, and a script that read another would take every part in a run the gate stopped.
    const script = fileURLToPath(new URL("../e2e/scripts/views-plan.mts", import.meta.url));
    const directory = mkdtempSync(join(tmpdir(), "views-plan-"));

    try {
      const planned = (run: string) => {
        const output = join(directory, `output-${run}`);

        writeFileSync(output, "");
        const result = spawnSync(process.execPath, [script], {
          env: { GITHUB_EVENT_NAME: "schedule", GITHUB_OUTPUT: output, RUN: run, BASE_SHA: "" },
          encoding: "utf8",
          timeout: 10_000,
        });

        return { status: result.status, log: result.stdout, output: readFileSync(output, "utf8") };
      };

      expect(planned("false")).toEqual({ status: 0, log: `${stopped}\n`, output: "parts=[]\n" });
      expect(planned("true")).toEqual({
        status: 0,
        log: `Every part, for a run of schedule with no base: ${every.join(", ")}\n`,
        output: `parts=${JSON.stringify(matrixOf(definition, every))}\n`,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("runs every part for a change to the runner, the environment, the main process or the toolchain", () => {
    for (const file of [
      "e2e/scripts/local-demo.mts",
      "e2e/views-parts.json",
      "src/main/diagnostic-transport.ts",
      ".github/workflows/views-tests.yaml",
      ".github/actions/build-freelens/action.yaml",
      "package.json",
      "pnpm-lock.yaml",
      "vite.config.mjs",
      "build/vite-plugin-host-modules.mjs",
      "mise.toml",
      "test/tls-fixture.ts",
      "src/renderer/tsconfig.json",
      "integration/tsconfig.json",
    ]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, every]);
    }
    // An action of this repository the job of the views runs, the build of Freelens, is a part of its workflow.
    const workflow = readFileSync(new URL("../.github/workflows/views-tests.yaml", import.meta.url), "utf8");
    const actions = [...workflow.matchAll(/uses: \.\/(\.github\/actions\/[^\s]+)/g)].map(
      (match) => `${match[1]}/action.yaml`,
    );

    expect(actions).toEqual([".github/actions/build-freelens/action.yaml"]);
    for (const file of actions) expect([file, partsToRun(definition, [file])]).toEqual([file, every]);
  });

  it("runs no part for documents, unit tests, other workflows and the configuration of the linters", () => {
    for (const file of [
      "README.md",
      "docs/development/TESTING.md",
      "src/common/schedule-adherence.test.ts",
      "src/renderer/components/workspace.test.tsx",
      "test/environment.test.ts",
      ".github/workflows/unit-tests.yaml",
      ".trunk/trunk.yaml",
      ".renovaterc.json5",
      "integration/__tests__/backups.tests.ts",
    ]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, []]);
    }
    expect(partsToRun(definition, [])).toEqual([]);
  });

  it("runs the parts a view of the renderer or a module of common reaches, and the static views with them", () => {
    expect(partsToRun(definition, ["src/renderer/pages/schedules-page.tsx"])).toEqual([...statics, "actions"]);
    // The parser of the expressions, which the form of a schedule and its review read as well.
    expect(partsToRun(definition, ["src/common/schedule-adherence.ts"])).toEqual([...statics, "actions"]);
    // The view of a backup, where Restore is asked: its tabs, and the actions.
    expect(partsToRun(definition, ["src/renderer/pages/backup-workspace.tsx"])).toEqual([
      "artifacts",
      ...statics,
      "actions",
    ]);
    expect(partsToRun(definition, ["src/renderer/components/log-viewer.tsx"])).toEqual(["artifacts", ...statics]);
    expect(partsToRun(definition, ["src/common/artifact-log.ts"])).toEqual(["artifacts", ...statics]);
    expect(partsToRun(definition, ["src/renderer/pages/server-band.tsx"])).toEqual(["volumes-and-server", ...statics]);
    expect(partsToRun(definition, ["src/renderer/pages/overview-page.tsx"])).toEqual(statics);
    // The band of the volumes, its index and the references of an operation make the ways of the Volumes tab too.
    for (const file of ["src/common/volume-band.ts", "src/common/volume-index.ts", "src/common/volume-references.ts"]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, ["artifacts", "volumes-and-server", ...statics]]);
    }
    expect(partsToRun(definition, ["src/common/volume-words.ts"])).toEqual(["volumes-and-server", ...statics]);
    // The sections of the host of the three kinds of the volumes, whose cases are in the suites with the server.
    for (const file of [
      "src/renderer/details/repository-details.tsx",
      "src/renderer/details/volume-operation-details.tsx",
    ]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, ["volumes-and-server", ...statics]]);
    }
    // The pages of the data movement, whose lists are the ones of the volume operations.
    for (const file of ["src/renderer/pages/data-uploads-page.tsx", "src/renderer/pages/data-downloads-page.tsx"]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, ["volumes-and-server", ...statics]]);
    }
    expect(partsToRun(definition, ["src/renderer/components/views.module.css"])).toEqual(["pre-review", ...statics]);
  });

  it("runs the parts with a server for the state, the reads, the way between the processes and the frame they rest on", () => {
    // What only those suites see: the loads of the tabs, the answers of the server, the tab in the address, the reads
    // a view asks for on demand, the confirmation of a write.
    for (const file of ["src/renderer/state/installation.ts", "src/renderer/api/ipc.ts", "src/common/ipc.ts"]) {
      expect([file, partsToRun(definition, [file])]).toEqual([
        file,
        ["artifacts", "volumes-and-server", ...statics, "actions"],
      ]);
    }
    expect(partsToRun(definition, ["src/renderer/navigation.ts"])).toEqual(["artifacts", ...statics, "actions"]);
    expect(partsToRun(definition, ["src/renderer/details/backup-details.tsx"])).toEqual(["artifacts", ...statics]);
    expect(partsToRun(definition, ["src/common/discovery.ts"])).toEqual(["volumes-and-server", ...statics]);
    expect(partsToRun(definition, ["src/renderer/components/target-bar.tsx"])).toEqual(every);
    expect(partsToRun(definition, ["src/renderer/components/workspace.tsx"])).toEqual([
      "pre-review",
      ...statics,
      "actions",
    ]);
    // What the actions are made of, which the suite of the actions proves on the CRDs alone: the workspace, the view
    // and the list it is asked from, the view that mounts it, its words and the ones of an end kept, and the history
    // that lists the backup it created.
    for (const file of [
      "src/renderer/pages/backup-now-workspace.tsx",
      "src/renderer/pages/schedule-workspace.tsx",
      "src/renderer/pages/open-view.tsx",
      "src/common/backup-from-schedule.ts",
      "src/common/backup-now-words.ts",
      "src/common/kept-end-words.ts",
      "src/common/schedule-history.ts",
      "src/renderer/pages/backup-create-workspace.tsx",
      "src/renderer/components/backup-template-form.tsx",
      "src/common/backup-create-words.ts",
      "src/common/backup-form.ts",
      "src/common/backup-template.ts",
      "src/common/label-selector.ts",
      "src/common/go-duration.ts",
      "src/renderer/pages/backups-page.tsx",
      "src/common/location-view.ts",
      "src/renderer/pages/schedule-create-workspace.tsx",
      "src/renderer/components/template-choices.ts",
      "src/common/schedule-create-words.ts",
      "src/common/schedule-form.ts",
      "src/renderer/pages/restore-create-workspace.tsx",
      "src/common/restore-form.ts",
      "src/common/restore-create-words.ts",
      "src/common/restore-candidates.ts",
      "src/renderer/pages/schedule-patch-workspace.tsx",
      "src/common/schedule-patch.ts",
      "src/common/schedule-patch-words.ts",
      "src/common/schedule-signal.ts",
      "src/renderer/pages/backup-delete-workspace.tsx",
      "src/common/backup-delete-words.ts",
      "src/common/delete-request.ts",
      "e2e/__tests__/velero-e2e-actions.tests.ts",
    ]) {
      expect([file, partsToRun(definition, [file])]).toEqual([file, [...statics, "actions"]]);
    }
    // The helpers the workspaces of the actions share with other views: the escape of a field and the focus of a view.
    expect(partsToRun(definition, ["src/renderer/components/artifact-viewer.ts"])).toEqual([
      "artifacts",
      ...statics,
      "actions",
    ]);
    expect(partsToRun(definition, ["src/renderer/components/views-frame.tsx"])).toEqual([
      "pre-review",
      "volumes-and-server",
      ...statics,
      "actions",
    ]);
    // The page of a list, which the pre-review looks at, and which holds the command of the backup of the form.
    expect(partsToRun(definition, ["src/renderer/components/family-page.tsx"])).toEqual([
      "pre-review",
      ...statics,
      "actions",
    ]);
    // The views of a page, which the reads of the suites with a server name as well.
    expect(partsToRun(definition, ["src/common/views.ts"])).toEqual(["volumes-and-server", ...statics, "actions"]);
    expect(partsToRun(definition, ["src/renderer/components/write-confirmation.tsx"])).toEqual([
      "artifacts",
      "volumes-and-server",
      ...statics,
      "actions",
    ]);
  });

  it("runs the part of a suite that changed, and every part for a file no rule knows", () => {
    expect(partsToRun(definition, ["e2e/__tests__/velero-e2e-artifacts.tests.ts"])).toEqual(["artifacts", ...statics]);
    expect(partsToRun(definition, ["e2e/__tests__/pre-review.tests.ts"])).toEqual(["pre-review", ...statics]);
    expect(partsToRun(definition, ["e2e/__tests__/velero-e2e-journey.tests.ts"])).toEqual(statics);
    expect(partsToRun(definition, ["integration/__tests__/extensions.tests.ts"])).toEqual(statics);
    expect(partsToRun(definition, ["assets/new-icon.svg"])).toEqual(every);
    expect(partsToRun(definition, ["README.md", "assets/new-icon.svg"])).toEqual(every);
  });

  it("gives the matrix of the job the name, the environment and the suites of each part, in their order", () => {
    expect(matrixOf(definition, ["static-views-2", "artifacts"])).toEqual([
      { name: "artifacts", environment: "demo", suites: ["velero-e2e-artifacts"] },
      { name: "static-views-2", environment: "definitions", suites: definition.parts[4].suites },
    ]);
    expect(matrixOf(definition, [])).toEqual([]);
  });

  it("names every suite of the views, the pre-review and FND-10 in one part, and only suites without a controller in a part on the CRDs alone", () => {
    const files = ["e2e/__tests__", "integration/__tests__"].flatMap((directory) =>
      readdirSync(new URL(`../${directory}`, import.meta.url), { encoding: "utf8", recursive: true })
        .filter((name) => name.endsWith(".tests.ts"))
        .map((name) => `${directory}/${name}`),
    );
    const partsOf = (file: string) =>
      definition.parts.filter((part) => part.suites.some((suite) => file.includes(suite))).map((part) => part.name);

    expect(definition.parts.map((part) => [part.name, part.environment])).toEqual([
      ["artifacts", "demo"],
      ["pre-review", "demo"],
      ["volumes-and-server", "demo"],
      ["static-views-1", "definitions"],
      ["static-views-2", "definitions"],
      ["actions", "definitions"],
    ]);
    expect(
      definition.parts
        .filter((part) => part.environment === "definitions")
        .flatMap((part) => part.suites.filter((suite) => !WITHOUT_A_CONTROLLER.includes(suite))),
    ).toEqual([]);
    expect(definition.parts.filter((part) => part.suites.length === 0 || part.suites.join("+").length > 255)).toEqual(
      [],
    );
    expect(files.length).toBeGreaterThan(16);
    expect(Object.fromEntries(files.map((file) => [file, partsOf(file)]))).toEqual(
      Object.fromEntries(
        files.map((file) => [
          file,
          file.startsWith("e2e/") || file === "integration/__tests__/extensions.tests.ts" ? [expect.any(String)] : [],
        ]),
      ),
    );
    expect(
      definition.parts.flatMap((part) => part.suites).filter((suite) => !files.some((file) => file.includes(suite))),
    ).toEqual([]);
    // Every rule is a valid expression.
    for (const pattern of [
      ...definition.everyPart,
      ...definition.noPart,
      ...definition.parts.flatMap((p) => p.paths),
    ]) {
      expect(() => new RegExp(pattern)).not.toThrow();
    }
  });

  it("takes the parts from the job that decides them, and passes the check when no part was needed", () => {
    const workflow = readFileSync(new URL("../.github/workflows/views-tests.yaml", import.meta.url), "utf8");

    expect(workflow).toMatch(/\n {4}needs: plan\n {4}if: \$\{\{ needs\.plan\.outputs\.parts != '\[\]' \}\}\n/);
    expect(workflow).toMatch(/\n {8}part: \$\{\{ fromJSON\(needs\.plan\.outputs\.parts\) \}\}\n/);
    // The parts those two read are the ones of the step that decides them, in the job of the plan.
    expect(workflow).toMatch(
      /\n {2}plan:\n(?:(?: {4}[^\n]*)?\n)*? {4}outputs:\n {6}parts: \$\{\{ steps\.plan\.outputs\.parts \}\}\n/,
    );
    // That step runs in every run: skipped, it would give no parts at all, which is not the `[]` of a run that needs
    // none. It is the last step of its job, the job that holds the gate. So it is held from its name to the end of that
    // job, past an empty line too, with no `if:` among its lines. What it is given is the answer of the gate of the
    // night and the base of a run by hand, the two things the plan reads of the run.
    expect(ofTheNight[1].job).toMatch(
      /\n {6}- name: Decide the parts\n {8}id: plan\n {8}run: node e2e\/scripts\/views-plan\.mts\n {8}env:\n {10}RUN: \$\{\{ steps\.decide\.outputs\.run \}\}\n {10}BASE_SHA: \$\{\{ inputs\.base \}\}\n+$/,
    );
    expect(workflow).toMatch(/\n {4}inputs:\n {6}base:\n(?: {8}[^\n]*\n)* {8}required: false\n/);
    // A run holds three of the shared runners at most.
    expect(workflow).toMatch(/\n {6}max-parallel: 3\n/);
    expect(workflow).toMatch(/\n {4}needs: \[plan, test-views\]\n {4}if: \$\{\{ always\(\) \}\}\n/);
    expect(workflow).toMatch(
      /\n {10}PLAN: \$\{\{ needs\.plan\.result \}\}\n {10}PARTS: \$\{\{ needs\.plan\.outputs\.parts \}\}\n {10}RESULT: \$\{\{ needs\.test-views\.result \}\}\n/,
    );
  });
});

// The workflows of the long suites, which run at night on main and by hand. For each: what starts it, the entries of
// its schedule, the job that holds the gate and the script of the gate as its step runs it. The job is held whole,
// from the line of its id to its last line. The lines of the step after the script, which are what the step gives the
// script, are held too, every one of them, past an empty line as well.
const ofTheNight = ["e2e-tests.yaml", "views-tests.yaml"].map((name) => {
  const workflow = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
  const on = workflow.slice(workflow.indexOf("\non:\n") + 1, workflow.indexOf("\npermissions:\n") + 1);
  const entries = [...on.matchAll(/^ {4}- cron: (.*)$/gm)].map((match) => match[1]);
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + 1).match(/^ {2}[\w-]+:\n(?:(?: {4}[^\n]*)?\n)+/gm) ?? [];
  const job = jobs.find((text) => /\n {8}id: decide\n/.test(text)) ?? "";
  const step = /\n {8}id: decide\n {8}run: \|\n((?: {10}[^\n]*\n)+)((?:\n* {8}[^\n]*\n)*)/.exec(workflow);
  const gate = step?.[1].replace(/^ {10}/gm, "") ?? "";
  const given = step?.[2] ?? "";

  return { name, workflow, on, entries, job, gate, given };
});

describe("the runs of the night and by hand", () => {
  // A run as the gate reads it: the repository, the commit and the id of the run, the same in every case.
  const repository = "synthetic-owner/synthetic-extension";
  const commit = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
  const id = "30000000001";

  // The gate of a workflow, run once as its step runs it, under `bash -e`, with a `gh` of the test in the place of the
  // real one: a function of the shell of the gate, so that a case starts one process and asks GitHub nothing. That
  // `gh` writes its arguments, one on a line, prints what the case has it answer, which from the real one is the word
  // the filter of the gate gives for the run just before this one (how it ended, its status while it has not ended,
  // `none` with no such run), and ends with the status of the case. A case reads the status of the shell, the answer
  // of the gate, its log, what the shell wrote of an error and what `gh` was asked.
  function decide(
    { name, gate }: { name: string; gate: string },
    { event, schedule, answer, status }: { event: string; schedule: string; answer: string; status: number },
  ) {
    const directory = mkdtempSync(join(tmpdir(), "views-plan-"));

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
          GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/${name}@refs/heads/main`,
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

  it("starts the long suites at night and by hand, never for a push or a pull request", () => {
    for (const { name, on } of ofTheNight) {
      const events = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);

      expect([name, events]).toEqual([name, ["schedule", "workflow_dispatch"]]);
    }
  });

  it("is due at night by two entries at the same hour and minute, one for every day but Monday and one for Monday", () => {
    expect(ofTheNight.map(({ name, entries }) => [name, entries])).toEqual([
      ["e2e-tests.yaml", ["47 5 * * 0,2-6", "47 5 * * 1"]],
      ["views-tests.yaml", ["17 5 * * 0,2-6", "17 5 * * 1"]],
    ]);
  });

  it("holds one gate, the same script in the two workflows, and no other workflow has one", () => {
    const withAGate = readdirSync(new URL("../.github/workflows", import.meta.url))
      .filter((name) =>
        readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8").includes("id: decide"),
      )
      .sort();

    expect(withAGate).toEqual(ofTheNight.map(({ name }) => name));
    // A run runs unless the gate finds that it has nothing to prove.
    expect(ofTheNight[0].gate).toMatch(/^run=true\n/);
    expect(ofTheNight[1].gate).toBe(ofTheNight[0].gate);
  });

  it("reads no clock and nothing of git: the script of the gate names neither date nor git", () => {
    // The gate decides by the runs GitHub lists. A gate that called `date` or `git` would decide by the day of the week
    // or by the age of the last commit too, and the cases that run it could miss that: they give it a `gh` of their
    // own, and the `date` and the `git` it would find are the ones of the machine.
    for (const { name, gate } of ofTheNight) {
      expect([name, gate]).toEqual([name, expect.not.stringMatching(/\b(?:date|git)\b/)]);
    }
  });

  it("gives the gate the token that reads the runs and the entry that started the run, and its job the permission to read the runs", () => {
    for (const { name, given } of ofTheNight) {
      expect([name, given]).toEqual([
        name,
        expect.stringMatching(
          /^ {8}env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {10}SCHEDULE: \$\{\{ github\.event\.schedule \}\}\n$/,
        ),
      ]);
    }
    // The permissions of a job replace the ones of the workflow: the job that checks the repository out, for the plan
    // of the views, keeps the read of its contents, and the one that only asks GitHub has no other.
    expect(
      ofTheNight.map(({ name, job }) => [
        name,
        /\n {8}uses: actions\/checkout@/.test(job),
        /\n {4}permissions:\n((?: {6}[^\n]*\n)+)/.exec(job)?.[1],
      ]),
    ).toEqual([
      ["e2e-tests.yaml", false, "      actions: read\n"],
      ["views-tests.yaml", true, "      contents: read\n      actions: read\n"],
    ]);
  });

  it("decides in every run: neither the step of the gate nor its job has a condition, and a job of the gate that fails fails the run", () => {
    // A step that is skipped gives no answer: the end to end tests, which run on `true`, would be skipped in a green
    // run, and the plan of the views, which stops on `false`, would take every part in every run of the schedule. The
    // step begins with its name, its id and its script, with no `if:` among them, and the lines after the script are
    // held with what the step gives it. The job has no `if:` of its own, and no `continue-on-error`, which lets a run
    // pass when the job fails: a run that passed that way, with no suite run, would be read by the next one as a
    // success.
    expect(
      ofTheNight.map(({ name, job }) => [
        name,
        /\n {6}- name: Decide\n {8}id: decide\n {8}run: \|\n/.test(job),
        /\n {4}if:/.test(job),
        /\n {4}continue-on-error:/.test(job),
      ]),
    ).toEqual([
      ["e2e-tests.yaml", true, false, false],
      ["views-tests.yaml", true, false, false],
    ]);
  });

  it("runs the gate under the shell of the cases: neither workflow gives its steps `defaults`, of its own or of a job", () => {
    // The step of the gate names no shell, so the runner runs its script under `bash -e`, as the cases below do. A
    // `defaults` of the workflow or of a job could give it another shell, which the cases would not see.
    expect(ofTheNight.map(({ name, workflow }) => [name, /^(?: {4})?defaults:/m.test(workflow)])).toEqual([
      ["e2e-tests.yaml", false],
      ["views-tests.yaml", false],
    ]);
  });

  it("asks GitHub for the runs of the schedule of its own workflow on the commit, with no status in the request, and for the end or the status of the one just before its own", () => {
    for (const workflow of ofTheNight) {
      const run = { event: "schedule", schedule: workflow.entries[0], answer: "none\n", status: 0 };
      const { asked } = decide(workflow, run);

      expect([workflow.name, asked]).toEqual([
        workflow.name,
        [
          "api",
          `repos/${repository}/actions/workflows/${workflow.name}/runs?event=schedule&head_sha=${commit}&per_page=100`,
          "--jq",
          `[.workflow_runs[] | select(.id < ${id})] | max_by(.id) | .conclusion // .status // "none"`,
        ],
      ]);
      // The request names no status at all: a list of the completed runs alone would leave out a run that is still
      // going, and the gate would read the run before that one. The status of each run comes with the answer.
      expect([workflow.name, asked.join("\n")]).toEqual([workflow.name, expect.not.stringContaining("status=")]);
    }
  });

  it("skips the suite only when the run of the schedule just before it on the commit has ended in success, and runs it with no earlier run, after any other end, and while that run is still going or waiting", () => {
    for (const workflow of ofTheNight) {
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
        const decided = decide(workflow, {
          event: "schedule",
          schedule: workflow.entries[0],
          answer: `${last}\n`,
          status: 0,
        });

        expect([workflow.name, last, decided]).toMatchObject([
          workflow.name,
          last,
          {
            status: 0,
            output: `run=${run}\n`,
            log: `The last earlier run of the schedule on ${commit}: ${last}: run=${run}\n`,
            errors: "",
          },
        ]);
      }
    }
  });

  it("runs the suite when the answer is not `success` to the letter: nothing at all, or a word that is neither the end nor the status of a run", () => {
    for (const workflow of ofTheNight) {
      for (const answer of ["", "\n", "null\n", "Success\n", "successful\n", "success failure\n", " success\n"]) {
        const decided = decide(workflow, { event: "schedule", schedule: workflow.entries[0], answer, status: 0 });

        // The shell drops the end of the line of the answer, and the gate says the rest as it read it.
        expect([workflow.name, answer, decided]).toMatchObject([
          workflow.name,
          answer,
          {
            status: 0,
            output: "run=true\n",
            log: `The last earlier run of the schedule on ${commit}: ${answer.replace(/\n$/, "")}: run=true\n`,
            errors: "",
          },
        ]);
      }
    }
  });

  it("runs the suite when the earlier runs cannot be read", () => {
    for (const workflow of ofTheNight) {
      // A `gh` that fails, with nothing printed and with `success` printed before it failed.
      for (const answer of ["", "success\n"]) {
        const decided = decide(workflow, { event: "schedule", schedule: workflow.entries[0], answer, status: 1 });

        expect([workflow.name, answer, decided]).toMatchObject([
          workflow.name,
          answer,
          {
            status: 0,
            output: "run=true\n",
            log: "The earlier runs of the schedule could not be read: run=true\n",
            errors: "",
          },
        ]);
      }
    }
  });

  it("runs for the entry of Monday whatever the run just before it did, and by hand, and asks GitHub nothing", () => {
    for (const workflow of ofTheNight) {
      // The `gh` of these cases would answer that the run just before this one ended in success: it is not asked.
      expect([
        workflow.name,
        decide(workflow, { event: "schedule", schedule: workflow.entries[1], answer: "success\n", status: 0 }),
      ]).toEqual([
        workflow.name,
        {
          status: 0,
          output: "run=true\n",
          log: "The entry of Monday started the run: run=true\n",
          errors: "",
          asked: [],
        },
      ]);
      expect([
        workflow.name,
        decide(workflow, { event: "workflow_dispatch", schedule: "", answer: "success\n", status: 0 }),
      ]).toEqual([workflow.name, { status: 0, output: "run=true\n", log: "", errors: "", asked: [] }]);
    }
  });

  it("decides a run of the schedule that names no entry by the run just before it, and does not take it for the entry of Monday", () => {
    for (const workflow of ofTheNight) {
      for (const [last, run] of [
        ["none", "true"],
        ["success", "false"],
        ["failure", "true"],
        ["in_progress", "true"],
      ] as const) {
        const decided = decide(workflow, { event: "schedule", schedule: "", answer: `${last}\n`, status: 0 });

        expect([workflow.name, last, decided]).toMatchObject([
          workflow.name,
          last,
          {
            status: 0,
            output: `run=${run}\n`,
            log: `The last earlier run of the schedule on ${commit}: ${last}: run=${run}\n`,
            errors: "",
          },
        ]);
      }
    }
  });

  it("holds the end to end tests to the gate of the night", () => {
    const { workflow } = ofTheNight[0];

    expect(workflow).toMatch(/\n {4}outputs:\n {6}run: \$\{\{ steps\.decide\.outputs\.run \}\}\n/);
    expect(workflow).toMatch(
      /\n {4}name: e2e tests\n {4}needs: night\n {4}if: \$\{\{ needs\.night\.outputs\.run == 'true' \}\}\n/,
    );
  });

  it("lets no suite fail in a green run: no job of the two workflows has `continue-on-error`, and neither has the step that runs the suite", () => {
    // With that key on its job or on its step, a suite that fails can leave a green run, and the gate of the next runs
    // of the other entry then reads a success and skips the suite, until main moves or the entry of Monday. No job has
    // the key among its own. The step that runs the suite is held whole: its name, its script and what it is given,
    // then one empty line and the step or the comment that follows.
    const suites = [
      /\n {6}- name: Run the fixtures and the transport proof\n {8}run: pnpm --color=always e2e\n\n {6}- name: /,
      /\n {6}- name: Run the suites of the part\n {8}run: node e2e\/scripts\/local-demo\.mts views --context kind-freelens-velero-dev\n {8}env:\n {10}E2E_TEST_PATTERN: \$\{\{ join\(matrix\.part\.suites, ' '\) \}\}\n {10}E2E_ENVIRONMENT: \$\{\{ matrix\.part\.environment \}\}\n\n {6}# /,
    ];

    expect(
      ofTheNight.map(({ name, workflow }, index) => [
        name,
        /\n {4}continue-on-error:/.test(workflow),
        suites[index].test(workflow),
      ]),
    ).toEqual([
      ["e2e-tests.yaml", false, true],
      ["views-tests.yaml", false, true],
    ]);
  });
});
