import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderRequestKind } from "./providerPolicy.ts";

const reviewerModel = Schema.NullOr(ModelSelection).pipe(
  Schema.withDecodingDefault(Effect.succeed(null)),
);

/** Practice only: reviewers vote on approval requests, and the user still decides every one. */
export const AgentReviewSettings = Schema.Struct({
  /** The stop switch. Off ends reviews in progress and starts no new ones. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Watches the board and points out what needs the user. It never votes. */
  supervisor: reviewerModel,
  reviewer1: reviewerModel,
  reviewer2: reviewerModel,
  projectIds: Schema.Array(ProjectId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type AgentReviewSettings = typeof AgentReviewSettings.Type;

export const AgentReviewSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  supervisor: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewer1: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewer2: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
});

export const AgentReviewVote = Schema.Struct({
  /** Null while the reviewer is still deciding. `failed` never counts as a yes. */
  answer: Schema.NullOr(Schema.Literals(["approve", "deny", "failed"])),
  reason: Schema.String,
  model: ModelSelection,
});
export type AgentReviewVote = typeof AgentReviewVote.Type;

/** Why the reviewers were not asked, so the request is the user's alone. */
export const AgentReviewSkipReason = Schema.Literals([
  "secret",
  "user_only",
  "no_user_instructions",
  "incomplete",
  "too_long",
  "hourly_limit",
  "stopped",
  "restarted",
]);
export type AgentReviewSkipReason = typeof AgentReviewSkipReason.Type;

export const AgentReview = Schema.Struct({
  requestId: RuntimeRequestId,
  threadId: ThreadId,
  projectId: ProjectId,
  threadTitle: Schema.String,
  requestKind: ProviderRequestKind,
  /** The start of the requested action. Empty when it may hold a secret. */
  action: Schema.String,
  /** Whether live review could ever approve this kind of action. */
  onSafeList: Schema.Boolean,
  status: Schema.Literals(["reviewing", "would_approve", "would_ask_user", "skipped"]),
  skipReason: Schema.optionalKey(AgentReviewSkipReason),
  votes: Schema.Array(AgentReviewVote),
  createdAt: IsoDateTime,
  userDecision: Schema.NullOr(Schema.Literals(["approved", "declined", "unanswered"])),
});
export type AgentReview = typeof AgentReview.Type;

export const AgentReviewAlert = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  urgent: Schema.Boolean,
  message: Schema.String,
});
export type AgentReviewAlert = typeof AgentReviewAlert.Type;

export const AgentReviewSupervisorReport = Schema.Struct({
  checkedAt: IsoDateTime,
  summary: Schema.String,
  alerts: Schema.Array(AgentReviewAlert),
  /** Set when the last check failed; the summary and alerts are then empty. */
  error: Schema.NullOr(Schema.String),
});
export type AgentReviewSupervisorReport = typeof AgentReviewSupervisorReport.Type;

export const AgentReviewSnapshot = Schema.Struct({
  /** Newest first. */
  reviews: Schema.Array(AgentReview),
  supervisor: Schema.NullOr(AgentReviewSupervisorReport),
  /** Finished reviews the user has also decided, out of all that are kept. */
  compared: NonNegativeInt,
  agreed: NonNegativeInt,
  /** The reviewers said yes to something the user declined: the mistake that matters. */
  wronglyApproved: NonNegativeInt,
});
export type AgentReviewSnapshot = typeof AgentReviewSnapshot.Type;

export const AgentReviewSubscribeInput = Schema.Struct({});
