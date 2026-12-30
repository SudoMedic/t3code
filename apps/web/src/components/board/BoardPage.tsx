import { BoardCardVotes, BoardSupervisorReports } from "./BoardAgentReview";
import { textDirection } from "@t3tools/shared/textDirection";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  buildThreadBoard,
  THREAD_BOARD_COLUMNS,
  type ThreadBoardCard,
  type ThreadBoardColumn,
} from "@t3tools/client-runtime/state/thread-board";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { Plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useEnvironments } from "../../state/environments";
import {
  useAllEnvironmentShellsBootstrapped,
  useBoardThreadShells,
  useDelegatedUnderParent,
  useProjects,
} from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { RelativeTime } from "../RelativeTime";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import { resolveThreadStatusPresentation, ThreadTopStatusLabel } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const COLUMN_PAGE_SIZE = 30;

export function BoardPage() {
  const gt = useGT();
  const threads = useBoardThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const loaded = useAllEnvironmentShellsBootstrapped();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  const board = buildThreadBoard({ threads, now, delegatedUnderParent });
  const projectTitles = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const environmentLabels = new Map(
    environments.length > 1
      ? environments.map((environment) => [environment.environmentId, environment.label])
      : [],
  );
  const columns: Record<ThreadBoardColumn, { readonly title: string; readonly empty: string }> = {
    needsYou: {
      title: gt({ context: "board column: threads that wait on the user" })`Needs you`,
      empty: gt`Nothing needs you right now.`,
    },
    working: {
      title: gt({ context: "board column" })`Working`,
      empty: gt`No agents are working.`,
    },
    waiting: {
      title: gt({ context: "board column: threads waiting on background work" })`Waiting`,
      empty: gt`Nothing is waiting on background work.`,
    },
    done: {
      title: gt({ context: "board column" })`Done`,
      empty: gt`Finished threads show here until you settle them.`,
    },
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("board", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Board breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page showing every thread in columns by status">Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <BoardSupervisorReports />
        {!loaded && threads.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground" role="status">
            <T>Loading threads…</T>
          </p>
        ) : (
          <div className="flex min-h-0 flex-1 snap-x gap-3 overflow-x-auto p-3 sm:snap-none sm:p-4">
            {THREAD_BOARD_COLUMNS.map((column) => (
              <BoardColumn
                key={column}
                title={columns[column].title}
                empty={columns[column].empty}
                cards={board[column]}
                projectTitles={projectTitles}
                environmentLabels={environmentLabels}
              />
            ))}
          </div>
        )}
      </div>
    </SidebarInset>
  );
}

function BoardColumn(props: {
  readonly title: string;
  readonly empty: string;
  readonly cards: ReadonlyArray<ThreadBoardCard>;
  readonly projectTitles: ReadonlyMap<string, string>;
  readonly environmentLabels: ReadonlyMap<string, string>;
}) {
  const [limit, setLimit] = useState(COLUMN_PAGE_SIZE);
  return (
    <section
      aria-label={props.title}
      className="flex min-h-0 min-w-56 flex-1 basis-0 snap-start flex-col rounded-lg bg-muted/60"
    >
      <h2 className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2 text-sm font-medium">
        {props.title}
        <span className="text-xs font-normal text-muted-foreground tabular-nums">
          {props.cards.length}
        </span>
      </h2>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {props.cards.length === 0 ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">{props.empty}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {props.cards.slice(0, limit).map((card) => (
              <li
                key={threadKey({
                  environmentId: card.thread.environmentId,
                  threadId: card.thread.id,
                })}
              >
                <BoardCard
                  card={card}
                  project={props.projectTitles.get(
                    scopedProjectKey(
                      scopeProjectRef(card.thread.environmentId, card.thread.projectId),
                    ),
                  )}
                  environment={props.environmentLabels.get(card.thread.environmentId)}
                />
              </li>
            ))}
          </ul>
        )}
        {props.cards.length > limit ? (
          <div className="flex justify-center pt-2">
            <Button size="sm" variant="ghost" onClick={() => setLimit(limit + COLUMN_PAGE_SIZE)}>
              <T>Show more</T>
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function BoardCard(props: {
  readonly card: ThreadBoardCard;
  readonly project: string | undefined;
  readonly environment: string | undefined;
}) {
  const { thread } = props.card;
  const m = useMessages();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const helpers = thread.runningSubagentCount ?? 0;
  const endedAt = thread.latestRun?.completedAt ?? null;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="flex flex-col gap-1.5 rounded-md border bg-card p-3 text-card-foreground outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span dir={textDirection(thread.title)} className="line-clamp-2 text-sm font-medium">
        {thread.title}
      </span>
      {props.project === undefined && props.environment === undefined ? null : (
        <span dir="auto" className="truncate text-xs text-muted-foreground">
          <bdi>{props.project}</bdi>
          {props.project !== undefined && props.environment !== undefined ? " · " : null}
          <bdi>{props.environment}</bdi>
        </span>
      )}
      <span className="flex min-h-4.5 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <BoardCardStatus card={props.card} />
        {endedAt === null || props.card.status === "working" ? null : (
          <RelativeTime timestamp={endedAt} />
        )}
        {helpers > 0 ? (
          <T>
            <Plural
              n={helpers}
              one={
                <>
                  <Var name="count">{helpers}</Var> subagent running
                </>
              }
            >
              <Var name="count">{helpers}</Var> subagents running
            </Plural>
          </T>
        ) : null}
        {thread.runtimeMode === "full-access" ? (
          <Badge size="sm" variant="outline">
            {m(runtimeModeConfig["full-access"].label)}
          </Badge>
        ) : null}
      </span>
      {props.card.status === "approval" ? <BoardCardVotes thread={thread} /> : null}
    </Link>
  );
}

function BoardCardStatus({ card: { thread, status } }: { readonly card: ThreadBoardCard }) {
  const gt = useGT();
  const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  if (status === "plan") {
    return (
      <span className="font-medium text-warning-foreground">
        <T context="thread status: a finished plan waits for the user">Plan ready</T>
      </span>
    );
  }
  if (status === "stopped") {
    return (
      <span className="font-medium">
        <T context="thread status: the last run was stopped">Stopped</T>
      </span>
    );
  }
  if (status === "connecting" || status === "reconnecting" || status === "offline") {
    return (
      <span className="font-medium">
        {status === "connecting"
          ? gt`Connecting`
          : status === "reconnecting"
            ? gt`Reconnecting`
            : gt`Offline`}
      </span>
    );
  }
  const presentation = resolveThreadStatusPresentation(gt, {
    status,
    goal: thread.goal?.status === "active",
    woke: false,
    unread: hasUnseenCompletion({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    }),
  });
  return presentation === null ? null : (
    <ThreadTopStatusLabel topStatus={presentation} status={status} thread={thread} />
  );
}
