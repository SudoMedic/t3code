import type {
  AgentReview,
  AgentReviewSkipReason,
  AgentReviewVote,
} from "@t3tools/contracts/agentReview";
import { msg, useGT, useMessages, type Msg } from "gt-react";

const SKIP_REASONS: Readonly<Record<AgentReviewSkipReason, string | Msg>> = {
  secret: msg("Not reviewed: it may contain a password or key."),
  user_only: msg("Not reviewed: only you can answer this kind of request."),
  no_user_instructions: msg("Not reviewed: this thread has no instructions from you."),
  incomplete: msg("Not reviewed: the request doesn't show everything it would do."),
  too_long: msg("Not reviewed: the request is too long."),
  hourly_limit: msg("Not reviewed: the hourly review limit was reached."),
  stopped: msg("Review stopped: agent review was turned off."),
  restarted: msg("Review stopped: T3 Code restarted."),
};

const ANSWERS = {
  approve: { label: msg("Yes"), className: "font-medium text-success-foreground" },
  deny: { label: msg("No"), className: "font-medium text-destructive-foreground" },
  failed: { label: msg("No answer"), className: "font-medium text-warning-foreground" },
} as const satisfies Record<
  NonNullable<AgentReviewVote["answer"]>,
  { readonly label: string | Msg; readonly className: string }
>;

/** Both votes with their reasons, or why nobody was asked. */
export function AgentReviewVotes({ review }: { readonly review: AgentReview }) {
  const gt = useGT();
  const m = useMessages();
  const outcome =
    review.status === "reviewing"
      ? gt`Two agents are reviewing this…`
      : review.status === "would_approve"
        ? review.onSafeList
          ? gt`Practice: they would approve this.`
          : gt`Practice: both said yes, but this kind of action would still come to you.`
        : review.status === "would_ask_user"
          ? gt`Practice: they would leave this to you.`
          : review.skipReason === undefined
            ? null
            : m(SKIP_REASONS[review.skipReason]);
  return (
    <span className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{outcome}</span>
      {review.status === "skipped"
        ? null
        : review.votes.map((vote, index) => {
            const answer = vote.answer === null ? null : ANSWERS[vote.answer];
            return (
              // oxlint-disable-next-line react/no-array-index-key -- votes are the two fixed reviewer seats
              <span key={index} className="wrap-anywhere">
                {gt`Reviewer ${{ number: index + 1 }}`} <bdi>({vote.model.model})</bdi>:{" "}
                {answer === null ? (
                  gt`deciding…`
                ) : (
                  <>
                    <span className={answer.className}>{m(answer.label)}</span>
                    {vote.reason === "" ? null : (
                      <>
                        {" · "}
                        <bdi>{vote.reason}</bdi>
                      </>
                    )}
                  </>
                )}
              </span>
            );
          })}
    </span>
  );
}
