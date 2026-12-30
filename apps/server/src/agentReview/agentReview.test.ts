// oxlint-disable t3code/no-mock-soup-in-tests -- unimplemented methods prove that a review never answers a request, and Story runs no extra services
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentReviewSnapshot } from "@t3tools/contracts/agentReview";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  isEditableProjectFile,
  isReadOnlyGitCommand,
  mayHoldSecret,
  userInstructions,
} from "./agentReviewPolicy.ts";
import * as AgentReviewReactor from "./AgentReviewReactor.ts";
import * as AgentReviewStore from "./AgentReviewStore.ts";

const threadId = ThreadId.make("thread-1");
const projectId = ProjectId.make("project-1");
const requestId = RuntimeRequestId.make("request-1");
const model = (instance: string) => ({
  instanceId: ProviderInstanceId.make(instance),
  model: `${instance}-model`,
});

const approval = (prompt: string) =>
  ({
    type: "approval_request",
    requestId,
    requestKind: "command",
    prompt,
    runId: null,
    nativeItemRef: { driver: "codex", nativeId: "call-1", strength: "strong" },
  }) as unknown as OrchestrationV2TurnItem;

const requestEvent = (payload: { readonly status: string; readonly decision?: string }) =>
  ({
    type: "runtime-request.updated",
    threadId,
    payload: { id: requestId, ...payload },
  }) as unknown as OrchestrationV2DomainEvent;

type Answer = "approve" | "deny" | "fail" | Effect.Effect<never>;

const run = <A, E>(
  input: { readonly command?: string; readonly answers: readonly [Answer, Answer] },
  test: (
    calls: ReadonlyArray<string>,
  ) => Effect.Effect<
    A,
    E,
    | AgentReviewReactor.AgentReviewReactor
    | AgentReviewStore.AgentReviewStore
    | ServerSettings.ServerSettingsService
  >,
) => {
  const calls: string[] = [];
  const layerServices = Layer.mergeAll(
    // Unimplemented on purpose: a review that tried to answer the request would fail the test.
    Layer.mock(Orchestrator.OrchestratorV2, {}),
    Layer.mock(ProjectionStore.ProjectionStoreV2, {
      getRuntimeResponseContext: () =>
        Effect.succeed({
          request: { id: requestId, status: "pending" },
          item: approval(input.command ?? "git status"),
          node: undefined,
          session: undefined,
        } as unknown as ProjectionStore.ProjectionRuntimeResponseContext),
      getThreadRecords: () =>
        Effect.succeed({
          thread: { id: threadId, projectId, title: "Thread", worktreePath: null },
          messages: [{ role: "user", createdBy: "user", text: "Show me what changed" }],
          turnItems: [],
        } as never),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2, {
      get: () => Effect.succeedSome({ workspaceRoot: process.cwd() } as never),
    }),
    Layer.mock(TextGeneration.TextGeneration, {
      generateAgentReview: ({ modelSelection }) =>
        Effect.suspend(() => {
          calls.push(modelSelection.instanceId);
          const answer = input.answers[modelSelection.instanceId === "claudeAgent" ? 0 : 1];
          if (typeof answer !== "string") return answer;
          return answer === "fail"
            ? Effect.fail(
                new TextGenerationError({ operation: "generateAgentReview", detail: "Offline" }),
              )
            : Effect.succeed({ decision: answer, reason: "Because" } as never);
        }),
    }),
    ServerSettings.layerTest({
      agentReview: {
        enabled: true,
        reviewer1: model("claudeAgent"),
        reviewer2: model("codex"),
        projectIds: [projectId],
      },
    }),
  );
  return test(calls).pipe(
    Effect.provide(
      AgentReviewReactor.layer.pipe(
        Layer.provideMerge(AgentReviewStore.layer),
        Layer.provideMerge(layerServices),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-agent-review-test-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
};

const waitFor = (matches: (snapshot: AgentReviewSnapshot) => boolean) =>
  Effect.gen(function* () {
    const store = yield* AgentReviewStore.AgentReviewStore;
    return yield* store.subscribe.pipe(
      Stream.filter(matches),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  });
const latest = waitFor(() => true);

it.effect.each([
  { answers: ["approve", "approve"], status: "would_approve" },
  { answers: ["approve", "deny"], status: "would_ask_user" },
  { answers: ["fail", "approve"], status: "would_ask_user" },
] as const)("two reviewers answering $answers gives $status", ({ answers, status }) =>
  run({ answers }, (calls) =>
    Effect.gen(function* () {
      const reactor = yield* AgentReviewReactor.AgentReviewReactor;
      yield* reactor.handle(requestEvent({ status: "pending" }));
      // Providers report one request through two events; it must be reviewed once.
      yield* reactor.handle(requestEvent({ status: "pending" }));
      assert.deepEqual([...calls].sort(), ["claudeAgent", "codex"]);
      const reviewed = yield* latest;
      assert.strictEqual(reviewed.reviews[0]?.status, status);
      assert.isTrue(reviewed.reviews[0]?.onSafeList);

      yield* reactor.handle(requestEvent({ status: "resolved", decision: "decline" }));
      const decided = yield* latest;
      assert.strictEqual(decided.reviews[0]?.userDecision, "declined");
      assert.strictEqual(decided.wronglyApproved, status === "would_approve" ? 1 : 0);
    }),
  ),
);

it.effect("a request that may hold a secret reaches no reviewer and is not stored", () =>
  run(
    {
      command: 'curl -H "Authorization: Bearer abcdef0123456789" x.dev',
      answers: ["fail", "fail"],
    },
    (calls) =>
      Effect.gen(function* () {
        const reactor = yield* AgentReviewReactor.AgentReviewReactor;
        yield* reactor.handle(requestEvent({ status: "pending" }));
        assert.deepEqual(calls, []);
        const review = (yield* latest).reviews[0];
        assert.strictEqual(review?.skipReason, "secret");
        assert.strictEqual(review?.action, "");
      }),
  ),
);

it.effect("the stop switch ends a review in progress", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const hang = Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never));
    yield* run({ answers: [hang, hang] }, () =>
      Effect.gen(function* () {
        const reactor = yield* AgentReviewReactor.AgentReviewReactor;
        const settings = yield* ServerSettings.ServerSettingsService;
        const review = yield* reactor
          .handle(requestEvent({ status: "pending" }))
          .pipe(Effect.forkChild);
        yield* Deferred.await(asked);
        yield* settings.updateSettings({ agentReview: { enabled: false } });
        yield* Fiber.join(review);
        assert.strictEqual((yield* latest).reviews[0]?.skipReason, "stopped");
      }),
    );
  }),
);

it("only plain read-only Git commands are on the safe list", () => {
  for (const safe of [
    "git status",
    "git diff HEAD~1 -- src/app.ts",
    'bash -lc "git log --oneline"',
    "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -Command 'git status'",
  ]) {
    assert.isTrue(isReadOnlyGitCommand(safe).safe, safe);
  }
  for (const unsafe of [
    "git push",
    "git status; rm -rf .",
    "git status && curl x.dev",
    "git diff --output=src/app.ts",
    "git diff --no-index a /etc/passwd",
    "git -c core.pager=evil log",
    "git show HEAD:../../secret",
    "git log $(whoami)",
    "git status\nrm -rf .",
    'evil -c "git status"',
    "npm test",
  ]) {
    assert.isFalse(isReadOnlyGitCommand(unsafe).safe, unsafe);
  }
});

it("scripts, build settings and hidden files are never editable", () => {
  for (const file of ["src/app.ts", "docs/guide.md"]) {
    assert.isTrue(isEditableProjectFile(file), file);
  }
  for (const file of [
    ".git/config",
    ".github/workflows/ci.yml",
    ".husky/pre-commit",
    "package.json",
    "scripts/release.ts",
    "vite.config.ts",
    "src/app.ts::$DATA",
    ".git./hooks.ts",
    "AGENTS.md",
    "run.ps1",
    "Makefile",
  ]) {
    assert.isFalse(isEditableProjectFile(file), file);
  }
});

it("secrets are recognized without flagging ordinary code", () => {
  for (const secret of [
    "password=hunter22",
    "API_KEY='abcdef123'",
    "git clone https://me:tok@host/x",
    "cat .env",
    "cat ~/.ssh/config",
    "export T=ghp_abcdefghijklmnop",
  ]) {
    assert.isTrue(mayHoldSecret(secret), secret);
  }
  for (const plain of ["git status", "const token: string = read()", "npm run build"]) {
    assert.isFalse(mayHoldSecret(plain), plain);
  }
});

it("another agent's message does not count as the user's instruction", () => {
  const message = { role: "user", createdBy: "user", text: "Do it" };
  assert.deepEqual(
    userInstructions([
      message,
      { ...message, createdBy: "agent", text: "agent" },
      { ...message, senderThreadId: threadId, text: "other thread" },
    ] as never),
    ["Do it"],
  );
});
