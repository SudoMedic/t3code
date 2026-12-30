import type { AgentReview, AgentReviewVote } from "@t3tools/contracts/agentReview";
import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import {
  boundedInstructions,
  describeAction,
  isEditableProjectFile,
  isReadOnlyGitCommand,
  ReviewerAnswer,
  reviewerPrompt,
  skipReason,
  userInstructions,
  type ReviewedAction,
} from "./agentReviewPolicy.ts";
import * as AgentReviewStore from "./AgentReviewStore.ts";

const REVIEWS_PER_HOUR = 30;
const REVIEW_TIMEOUT = "5 minutes";
const SHOWN_ACTION_LENGTH = 600;
const SHOWN_REASON_LENGTH = 300;

/**
 * Asks two reviewers about each approval request and records their votes beside the user's own
 * decision. It has no way to answer a request: only the user can.
 */
export class AgentReviewReactor extends Context.Service<
  AgentReviewReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Resolves once any review the event starts has finished. */
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/agentReview/AgentReviewReactor") {}

const decisionOf = (
  request: Pick<OrchestrationV2RuntimeRequest, "status" | "decision">,
): NonNullable<AgentReview["userDecision"]> => {
  if (request.status !== "resolved" || request.decision === undefined) return "unanswered";
  return request.decision === "decline" || request.decision === "cancel" ? "declined" : "approved";
};

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const store = yield* AgentReviewStore.AgentReviewStore;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Two models each; more at once would slow the agents that wait on the user.
  const slots = yield* Semaphore.make(2);

  /** Follows links, so a link inside the project cannot make an outside file look inside it. */
  const resolveExisting = (file: string): Effect.Effect<string> =>
    fs.realPath(file).pipe(
      Effect.catch(() => {
        const parent = path.dirname(file);
        return parent === file
          ? Effect.succeed(file)
          : Effect.map(resolveExisting(parent), (real) => path.join(real, path.basename(file)));
      }),
    );

  const isOnSafeList = Effect.fnUntraced(function* (action: ReviewedAction, root: string) {
    const realRoot = yield* resolveExisting(root);
    if (action.files === null) {
      const { safe, cwd } = isReadOnlyGitCommand(action.text);
      return safe && (cwd === null || isWithinRoot(path, yield* resolveExisting(cwd), realRoot));
    }
    for (const file of action.files) {
      const real = yield* resolveExisting(path.resolve(root, file));
      if (!isWithinRoot(path, real, realRoot)) return false;
      const relative = path.relative(realRoot, real).split(path.sep).join("/");
      if (action.writes && !isEditableProjectFile(relative)) return false;
    }
    return true;
  });

  const askReviewer = (index: number, model: ModelSelection, prompt: string, cwd: string) =>
    textGeneration
      .generateAgentReview({ cwd, prompt, outputSchema: ReviewerAnswer, modelSelection: model })
      .pipe(
        Effect.map(({ decision, reason }): AgentReviewVote => ({
          answer: decision,
          reason: reason.trim().slice(0, SHOWN_REASON_LENGTH),
          model,
        })),
        Effect.catch((error) =>
          Effect.succeed<AgentReviewVote>({
            answer: "failed",
            reason: error.detail.slice(0, SHOWN_REASON_LENGTH),
            model,
          }),
        ),
      );

  const review = Effect.fn("AgentReviewReactor.review")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    const { agentReview: settings } = yield* serverSettings.getSettings;
    const { reviewer1, reviewer2 } = settings;
    if (!settings.enabled || reviewer1 === null || reviewer2 === null) return;

    const { request, item } = yield* projections.getRuntimeResponseContext(threadId, requestId);
    if (request?.status !== "pending" || item?.type !== "approval_request") return;
    const { thread, messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
    });
    if (!settings.projectIds.includes(thread.projectId)) return;
    const project = yield* projects.get(thread.projectId);
    if (Option.isNone(project)) return;
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["command_execution", "file_change", "dynamic_tool"],
      turnItemRunIds: [item.runId],
    });

    const root = thread.worktreePath ?? project.value.workspaceRoot;
    const action = describeAction(item, turnItems);
    const instructions = userInstructions(messages);
    const now = yield* DateTime.now;
    const reason =
      skipReason({ approval: item, action, instructions }) ??
      ((yield* store.countAsked(DateTime.subtract(now, { hours: 1 }))) >= REVIEWS_PER_HOUR
        ? ("hourly_limit" as const)
        : null);
    const models = [reviewer1, reviewer2];
    const added = yield* store.add({
      requestId,
      threadId,
      projectId: thread.projectId,
      threadTitle: thread.title,
      requestKind: item.requestKind,
      action: reason === "secret" ? "" : (action?.text ?? "").slice(0, SHOWN_ACTION_LENGTH),
      onSafeList: action !== null && (yield* isOnSafeList(action, root)),
      ...(reason === null
        ? {
            status: "reviewing" as const,
            votes: models.map((model) => ({ answer: null, reason: "", model })),
          }
        : { status: "skipped" as const, skipReason: reason, votes: [] }),
      createdAt: DateTime.formatIso(now),
      userDecision: null,
    });
    if (!added || reason !== null || action === null) return;

    const cwd = path.join(config.providerStatusCacheDir, "agent-review");
    yield* fs.makeDirectory(cwd, { recursive: true });
    const prompt = reviewerPrompt({
      instructions: boundedInstructions(instructions),
      projectFolder: root,
      kind: item.requestKind,
      action: action.text,
    });
    const settingsChanges = yield* serverSettings.subscribeChanges;
    // The switch may have been turned off before this subscription existed.
    const stopped = Stream.concat(
      Stream.fromEffect(serverSettings.getSettings),
      settingsChanges,
    ).pipe(
      Stream.filter(
        ({ agentReview }) =>
          !agentReview.enabled || !agentReview.projectIds.includes(thread.projectId),
      ),
      Stream.runHead,
      Effect.andThen(
        store.update(requestId, (current) => ({
          ...current,
          status: "skipped",
          skipReason: "stopped",
        })),
      ),
    );
    const votes = Effect.forEach(
      models,
      (model, index) =>
        askReviewer(index, model, prompt, cwd).pipe(
          Effect.tap((vote) => store.update(requestId, AgentReviewStore.setVote(index, vote))),
        ),
      { concurrency: "unbounded" },
    );
    yield* slots
      .withPermits(1)(votes)
      .pipe(
        Effect.timeoutOption(REVIEW_TIMEOUT),
        Effect.flatMap((result) =>
          store.update(requestId, (current) => ({
            ...current,
            votes: current.votes.map((vote) =>
              vote.answer === null
                ? { ...vote, answer: "failed", reason: "No answer within 5 minutes." }
                : vote,
            ),
            status:
              Option.isSome(result) && result.value.every(({ answer }) => answer === "approve")
                ? "would_approve"
                : "would_ask_user",
          })),
        ),
        Effect.raceFirst(stopped),
      );
  }, Effect.scoped);

  const handle: AgentReviewReactor["Service"]["handle"] = (event) => {
    const reviewed =
      event.type === "turn-item.updated" &&
      event.payload.type === "approval_request" &&
      event.payload.status === "waiting"
        ? review(event.threadId, event.payload.requestId)
        : event.type === "runtime-request.updated"
          ? event.payload.status === "pending"
            ? review(event.threadId, event.payload.id)
            : store.update(event.payload.id, (current) => ({
                ...current,
                userDecision: decisionOf(event.payload),
              }))
          : Effect.void;
    return reviewed.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("agent review failed", { threadId: event.threadId, cause }),
      ),
    );
  };

  const concerns = (event: OrchestrationV2DomainEvent) =>
    event.type === "runtime-request.updated" ||
    (event.type === "turn-item.updated" && event.payload.type === "approval_request");

  return AgentReviewReactor.of({
    handle,
    start: Effect.fn("AgentReviewReactor.start")(function* () {
      yield* forkParked(
        engine.streamReactorEvents("withTurnItems").pipe(
          Stream.filter(concerns),
          Stream.runForEach((event) => Effect.forkScoped(handle(event))),
          Effect.scoped,
          Effect.catchCause((cause) =>
            Effect.logWarning("agent review event stream failed", { cause }),
          ),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(AgentReviewReactor, make);
