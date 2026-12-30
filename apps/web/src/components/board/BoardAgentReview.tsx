import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { AgentReviewVotes } from "./AgentReviewVotes";

/** Null while review is off, which also covers servers that don't have it. */
function useLiveAgentReview(environmentId: EnvironmentId) {
  const { environments } = useEnvironments();
  const enabled =
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.settings.agentReview.enabled === true;
  return useEnvironmentQuery(
    enabled ? serverEnvironment.agentReviewLive({ environmentId, input: {} }) : null,
  ).data;
}

export function BoardCardVotes({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const review = useLiveAgentReview(thread.environmentId)?.reviews.find(
    (candidate) => candidate.threadId === thread.id && candidate.userDecision === null,
  );
  return review === undefined ? null : <AgentReviewVotes review={review} />;
}

export function BoardSupervisorReports() {
  const { environments } = useEnvironments();
  return environments.map((environment) => (
    <SupervisorReport
      key={environment.environmentId}
      environmentId={environment.environmentId}
      label={environments.length > 1 ? environment.label : null}
    />
  ));
}

function SupervisorReport(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const report = useLiveAgentReview(props.environmentId)?.supervisor ?? null;
  if (report === null) return null;
  return (
    <section
      aria-label={gt`Supervisor`}
      className="flex max-h-48 shrink-0 flex-col gap-1 overflow-y-auto border-b px-4 py-3 text-sm"
    >
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">
          <T context="the agent that watches the board">Supervisor</T>
        </span>
        {props.label === null ? null : <bdi className="text-muted-foreground">{props.label}</bdi>}
        <span className="min-w-0 wrap-anywhere">
          {report.error !== null
            ? gt`The last check failed: ${{ error: report.error }}`
            : report.summary || gt`Watching the board.`}
        </span>
        <span className="text-xs text-muted-foreground">
          <RelativeTime timestamp={report.checkedAt} />
        </span>
      </p>
      {report.alerts.length === 0 ? null : (
        <ul className="flex flex-col gap-1">
          {report.alerts.map((alert) => (
            <li key={`${alert.threadId}:${alert.message}`} className="flex items-baseline gap-2">
              {alert.urgent ? (
                <Badge size="sm" variant="warning">
                  <T>Urgent</T>
                </Badge>
              ) : null}
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(scopeThreadRef(props.environmentId, alert.threadId))}
                className="min-w-0 rounded-sm wrap-anywhere outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <bdi className="font-medium">{alert.threadTitle}</bdi>
                {": "}
                <bdi>{alert.message}</bdi>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
