import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  it("runs no part on a night with nothing to prove, and says why", () => {
    expect(planOf(definition, { event: "schedule", run: "false", base: "" }, nothingRead)).toEqual({
      names: [],
      reason:
        "No part: the last commit of main is thirty hours old or more, and with nothing new the night runs on Mondays alone",
    });
  });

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
    expect(workflow).toMatch(/\n {8}run: node e2e\/scripts\/views-plan\.mts\n/);
    // The answer of the gate of the night and the base of a run by hand, the two things the plan reads of the run.
    expect(workflow).toMatch(
      /\n {8}env:\n {10}RUN: \$\{\{ steps\.decide\.outputs\.run \}\}\n {10}BASE_SHA: \$\{\{ inputs\.base \}\}\n/,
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

// The workflows of the long suites, which run at night on main and by hand, each with the job that holds the gate.
const ofTheNight = ["e2e-tests.yaml", "views-tests.yaml"].map((name) => {
  const workflow = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
  const gate = /\n {8}id: decide\n {8}run: \|\n((?: {10}[^\n]*\n)+)/.exec(workflow)?.[1].replace(/^ {10}/gm, "") ?? "";

  return { name, workflow, gate };
});

describe("the runs of the night and by hand", () => {
  it("starts the long suites at night and by hand, never for a push or a pull request", () => {
    for (const { name, workflow } of ofTheNight) {
      const on = workflow.slice(workflow.indexOf("\non:\n") + 1, workflow.indexOf("\npermissions:\n") + 1);
      const events = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);

      expect([name, events]).toEqual([name, ["schedule", "workflow_dispatch"]]);
    }
  });

  it("runs the night when main moved in the last thirty hours, on Mondays whatever happened, and always by hand", () => {
    const directory = mkdtempSync(join(tmpdir(), "views-plan-"));
    const now = 1_800_000_000;

    try {
      // The clock and the last commit the gate reads, in place of the ones of the machine: functions of its shell, so
      // that a case starts one process.
      const script = [
        'date() { if [ "$1" = "-u" ]; then echo "$DAY"; else echo "$NOW"; fi; }',
        'git() { echo "$COMMITTED"; }',
        ofTheNight[0].gate,
      ].join("\n");

      expect(ofTheNight[0].gate).toBe(ofTheNight[1].gate);
      for (const [event, age, day, run] of [
        ["schedule", 0, 3, "true"],
        ["schedule", 107_999, 3, "true"],
        ["schedule", 108_000, 3, "false"],
        ["schedule", 108_000, 7, "false"],
        ["schedule", 108_000, 1, "true"],
        ["workflow_dispatch", 9_000_000, 3, "true"],
      ] as const) {
        const output = join(directory, "output");

        writeFileSync(output, "");
        const result = spawnSync("/bin/bash", ["-e", "-c", script], {
          env: {
            GITHUB_EVENT_NAME: event,
            GITHUB_OUTPUT: output,
            NOW: `${now}`,
            COMMITTED: `${now - age}`,
            DAY: `${day}`,
          },
          encoding: "utf8",
          timeout: 10_000,
        });

        expect([event, age, day, result.status, readFileSync(output, "utf8")]).toEqual([
          event,
          age,
          day,
          0,
          `run=${run}\n`,
        ]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("holds the end to end tests to the gate of the night", () => {
    const { workflow } = ofTheNight[0];

    expect(workflow).toMatch(/\n {4}outputs:\n {6}run: \$\{\{ steps\.decide\.outputs\.run \}\}\n/);
    expect(workflow).toMatch(
      /\n {4}name: e2e tests\n {4}needs: night\n {4}if: \$\{\{ needs\.night\.outputs\.run == 'true' \}\}\n/,
    );
  });
});
