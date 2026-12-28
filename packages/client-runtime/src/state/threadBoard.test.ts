import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { buildThreadBoard, type ThreadBoardColumn } from "./threadBoard.ts";

const environmentId = EnvironmentId.make("laptop");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 5, 20, 0, minute));
const now = "2026-06-20T02:00:00.000Z";

const thread = (id: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
  presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  });
const ran = (
  status: OrchestrationV2ThreadShell["status"],
  minute = 0,
): Partial<OrchestrationV2ThreadShell> => ({
  status,
  latestRunId: RunId.make("run"),
  latestRunRequestedAt: at(minute),
  latestRunStartedAt: at(minute),
  latestRunCompletedAt: status === "running" ? null : at(minute),
  activeRunId: status === "running" ? RunId.make("run") : null,
});
const approval = (minute: number): Partial<OrchestrationV2ThreadShell> => ({
  ...ran("running"),
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make(`request-${minute}`),
    kind: "command",
    createdAt: at(minute),
  },
});

const columnsOf = (threads: ReadonlyArray<ReturnType<typeof thread>>) => {
  const board = buildThreadBoard({ threads, now });
  const ids = (column: ThreadBoardColumn) => board[column].map((card) => String(card.thread.id));
  return {
    needsYou: ids("needsYou"),
    working: ids("working"),
    waiting: ids("waiting"),
    done: ids("done"),
  };
};

describe("buildThreadBoard", () => {
  it("puts requests and failures with the user, longest waiting first", () => {
    expect(
      columnsOf([
        thread("late", approval(20)),
        thread("early", approval(10)),
        thread("opened-failure", { ...ran("failed", 30), lastVisitedAt: at(40) }),
        thread("running", ran("running")),
        thread("finished", ran("completed")),
      ]),
    ).toEqual({
      needsYou: ["early", "late", "opened-failure"],
      working: ["running"],
      waiting: [],
      done: ["finished"],
    });
  });

  it("drops finished threads once settled, but never one that still waits on the user", () => {
    const settled = { settledOverride: "settled" as const, settledAt: at(50) };
    const snoozed = { snoozedAt: at(1), snoozedUntil: DateTime.makeUnsafe("2026-06-21T00:00:00Z") };
    expect(
      columnsOf([
        thread("settled-result", { ...ran("completed"), ...settled }),
        thread("settled-failure", { ...ran("failed"), ...settled }),
        thread("settled-approval", { ...approval(10), ...settled }),
        thread("snoozed-result", { ...ran("completed"), ...snoozed }),
        thread("snoozed-approval", { ...approval(20), ...snoozed }),
        thread("never-ran"),
      ]),
    ).toEqual({
      needsYou: ["settled-approval", "snoozed-approval"],
      working: [],
      waiting: [],
      done: [],
    });
  });
});
