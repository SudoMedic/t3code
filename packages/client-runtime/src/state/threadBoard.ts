import type { EnvironmentThreadShell } from "./models.ts";
import { filterVisibleThreadListThreads } from "./threadList.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import {
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "./threadStatus.ts";

export const THREAD_BOARD_COLUMNS = ["needsYou", "working", "waiting", "done"] as const;
export type ThreadBoardColumn = (typeof THREAD_BOARD_COLUMNS)[number];

/** `plan`: a finished plan waits for the user. `stopped`: the last run ended without a result. */
export type ThreadBoardStatus = ThreadListStatus | "plan" | "stopped";

export interface ThreadBoardCard {
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadBoardStatus;
}

export type ThreadBoard = Readonly<Record<ThreadBoardColumn, ReadonlyArray<ThreadBoardCard>>>;

const COLUMN_BY_STATUS: Record<ThreadBoardStatus, ThreadBoardColumn> = {
  approval: "needsYou",
  input: "needsYou",
  action: "needsYou",
  request: "needsYou",
  plan: "needsYou",
  failed: "needsYou",
  limited: "needsYou",
  preparing: "working",
  working: "working",
  waiting: "waiting",
  connecting: "waiting",
  reconnecting: "waiting",
  offline: "waiting",
  ready: "done",
  stopped: "done",
};

function resolveThreadBoardStatus(thread: EnvironmentThreadShell): ThreadBoardStatus {
  const status = resolveThreadListStatus(thread);
  // Rows clear a failure once it is opened; under Done the same thread would read as a success.
  if (status !== "ready") return status;
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) return "plan";
  const rowStatus = resolveThreadListRowStatus(thread);
  if (rowStatus !== "ready") return rowStatus;
  const outcome = thread.latestRun?.status;
  return outcome === "interrupted" || outcome === "cancelled" ? "stopped" : "ready";
}

function needsYouSince(thread: EnvironmentThreadShell): number {
  const requestedAt = thread.source.pendingRuntimeRequest?.createdAt.epochMilliseconds;
  const since = Date.parse(
    thread.pendingUserInputAt ?? thread.latestRun?.completedAt ?? thread.updatedAt,
  );
  return requestedAt ?? since;
}

const lastRunAt = (thread: EnvironmentThreadShell): number =>
  Date.parse(
    thread.latestRun?.completedAt ??
      thread.latestRun?.startedAt ??
      thread.latestRun?.requestedAt ??
      thread.updatedAt,
  );

/** Every unsettled, unsnoozed thread that has run, by who has to act next. */
export function buildThreadBoard(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
}): ThreadBoard {
  const board: Record<ThreadBoardColumn, ThreadBoardCard[]> = {
    needsYou: [],
    working: [],
    waiting: [],
    done: [],
  };
  const visible = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  for (const thread of visible) {
    if (effectiveSnoozed(thread, { now: input.now })) continue;
    const status = resolveThreadBoardStatus(thread);
    const column = COLUMN_BY_STATUS[status];
    if (column === "done" && thread.latestRun === null) continue;
    // Settling dismisses a result, a plan or a failure, never work or a request still open.
    const live = resolveThreadListStatus(thread);
    const finished = live === "ready" || live === "failed" || live === "limited";
    if (thread.settledOverride === "settled" && finished) continue;
    board[column].push({ thread, status });
  }
  board.needsYou.sort((left, right) => needsYouSince(left.thread) - needsYouSince(right.thread));
  for (const column of [board.working, board.waiting, board.done]) {
    column.sort((left, right) => lastRunAt(right.thread) - lastRunAt(left.thread));
  }
  return board;
}
