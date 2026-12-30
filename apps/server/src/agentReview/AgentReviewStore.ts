import {
  AgentReview,
  AgentReviewSupervisorReport,
  type AgentReviewSnapshot,
  type AgentReviewVote,
} from "@t3tools/contracts/agentReview";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

const KEPT_REVIEWS = 200;
const SENT_REVIEWS = 40;

// A file of its own: a table would need a migration number that a T3 Code update can also claim.
const StoredState = Schema.Struct({
  reviews: Schema.Array(AgentReview),
  supervisor: Schema.NullOr(AgentReviewSupervisorReport),
});
type StoredState = typeof StoredState.Type;
const StoredStateJson = Schema.fromJsonString(StoredState);
const decodeState = Schema.decodeUnknownEffect(StoredStateJson);
const encodeState = Schema.encodeEffect(StoredStateJson);

const EMPTY: StoredState = { reviews: [], supervisor: null };

export class AgentReviewStore extends Context.Service<
  AgentReviewStore,
  {
    readonly subscribe: Stream.Stream<AgentReviewSnapshot>;
    /** False when this request already has a review. */
    readonly add: (review: AgentReview) => Effect.Effect<boolean>;
    readonly update: (
      requestId: RuntimeRequestId,
      change: (review: AgentReview) => AgentReview,
    ) => Effect.Effect<void>;
    /** Reviews since `since` that asked the reviewers. */
    readonly countAsked: (since: DateTime.Utc) => Effect.Effect<number>;
    readonly report: (report: AgentReviewSupervisorReport | null) => Effect.Effect<void>;
  }
>()("t3/agentReview/AgentReviewStore") {}

export const setVote =
  (index: number, vote: AgentReviewVote) =>
  (review: AgentReview): AgentReview => ({
    ...review,
    votes: review.votes.map((current, position) => (position === index ? vote : current)),
  });

function toSnapshot(state: StoredState): AgentReviewSnapshot {
  const compared = state.reviews.filter(
    (review) =>
      (review.status === "would_approve" || review.status === "would_ask_user") &&
      (review.userDecision === "approved" || review.userDecision === "declined"),
  );
  return {
    reviews: state.reviews.slice(0, SENT_REVIEWS),
    supervisor: state.supervisor,
    compared: compared.length,
    agreed: compared.filter(
      (review) => (review.status === "would_approve") === (review.userDecision === "approved"),
    ).length,
    wronglyApproved: compared.filter(
      (review) => review.status === "would_approve" && review.userDecision === "declined",
    ).length,
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const filePath = path.join(config.stateDir, "agent-review.json");
  const writes = yield* Semaphore.make(1);

  const stored = yield* fs.exists(filePath).pipe(
    Effect.flatMap((exists) =>
      exists
        ? fs.readFileString(filePath).pipe(Effect.flatMap(decodeState))
        : Effect.succeed(EMPTY),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("agent review history could not be read; starting a new one", {
        cause,
      }).pipe(Effect.as(EMPTY)),
    ),
  );
  const state = yield* SubscriptionRef.make<StoredState>({
    ...stored,
    reviews: stored.reviews.map((review): AgentReview =>
      review.status === "reviewing"
        ? { ...review, status: "skipped", skipReason: "restarted" }
        : review,
    ),
  });

  const save = Effect.fn("AgentReviewStore.save")(
    function* (next: StoredState) {
      yield* writeFileStringAtomically({ filePath, contents: yield* encodeState(next) });
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.catch((cause) => Effect.logWarning("agent review history was not saved", { cause })),
  );

  const change = (update: (current: StoredState) => StoredState) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        const next = update(current);
        if (next === current) return false;
        yield* save(next);
        yield* SubscriptionRef.set(state, next);
        return true;
      }).pipe(Effect.uninterruptible),
    );

  const add = Effect.fn("AgentReviewStore.add")((review: AgentReview) =>
    change((current) =>
      current.reviews.some(({ requestId }) => requestId === review.requestId)
        ? current
        : { ...current, reviews: [review, ...current.reviews].slice(0, KEPT_REVIEWS) },
    ),
  );

  const update = Effect.fn("AgentReviewStore.update")(function* (
    requestId: RuntimeRequestId,
    updated: (review: AgentReview) => AgentReview,
  ) {
    yield* change((current) =>
      current.reviews.some((review) => review.requestId === requestId)
        ? {
            ...current,
            reviews: current.reviews.map((review) =>
              review.requestId === requestId ? updated(review) : review,
            ),
          }
        : current,
    );
  });

  const countAsked = Effect.fn("AgentReviewStore.countAsked")(function* (since: DateTime.Utc) {
    const { reviews } = yield* SubscriptionRef.get(state);
    return reviews.filter(
      (review) =>
        review.votes.length > 0 && Date.parse(review.createdAt) >= since.epochMilliseconds,
    ).length;
  });

  const report = Effect.fn("AgentReviewStore.report")(function* (
    supervisor: AgentReviewSupervisorReport | null,
  ) {
    yield* change((current) =>
      supervisor === null && current.supervisor === null ? current : { ...current, supervisor },
    );
  });

  return AgentReviewStore.of({
    subscribe: SubscriptionRef.changes(state).pipe(Stream.map(toSnapshot)),
    add,
    update,
    countAsked,
    report,
  });
});

export const layer = Layer.effect(AgentReviewStore, make);
