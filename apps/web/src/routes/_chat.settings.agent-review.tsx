import { createFileRoute } from "@tanstack/react-router";
import { AgentReviewSettingsPanel } from "../components/settings/AgentReviewSettingsPanel";

export const Route = createFileRoute("/_chat/settings/agent-review")({
  component: AgentReviewSettingsPanel,
});
