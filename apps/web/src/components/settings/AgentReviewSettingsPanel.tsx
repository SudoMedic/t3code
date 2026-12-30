import type { AgentReviewSettings } from "@t3tools/contracts/agentReview";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, Var } from "gt-react";

import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { isProviderInstancePickerReady } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { AgentReviewVotes } from "../board/AgentReviewVotes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { RelativeTime } from "../RelativeTime";
import { Switch } from "../ui/switch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type Role = "supervisor" | "reviewer1" | "reviewer2";

/** The providers that can answer without using tools, besides plain model APIs. */
const TOOL_FREE_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

export function AgentReviewSettingsPanel() {
  const subsection = useSettingsSubsection();
  const setting = useSearchableSetting();
  const gt = useGT();
  const { enabled, reviewer1, reviewer2, projectIds } = useScopedSettings(
    (settings) => settings.agentReview,
  );
  const updateSettings = useUpdateScopedSettings();
  const missing =
    reviewer1 === null || reviewer2 === null
      ? gt`Choose both reviewers to start getting votes.`
      : projectIds.length === 0
        ? gt`Turn on at least one project to start getting votes.`
        : null;
  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("agent-review")}>
        <SettingsRow
          serverScoped
          {...setting("agent-review-enabled")}
          settingKeys={["agentReview"]}
          title={gt`Practice mode`}
          description={gt`Two agents vote on each permission request and the board shows their votes. You still decide every request. Turning this off stops all reviews at once.`}
          status={enabled ? missing : null}
          control={
            <Switch
              checked={enabled}
              onCheckedChange={(checked) =>
                updateSettings({ agentReview: { enabled: Boolean(checked) } })
              }
              aria-label={gt`Practice mode`}
            />
          }
        />
        <ModelRow
          role="supervisor"
          id="agent-review-supervisor"
          description={gt`Watches the board and points out what needs you. It never votes.`}
        />
        <ModelRow
          role="reviewer1"
          id="agent-review-reviewer-1"
          description={gt`Sees only the requested action and your own messages, never the other vote.`}
        />
        <ModelRow
          role="reviewer2"
          id="agent-review-reviewer-2"
          description={gt`A different provider than Reviewer 1 is less likely to make the same mistake.`}
        />
      </SettingsSection>
      <ProjectsSection />
      <ResultsSection />
    </SettingsPageContainer>
  );
}

function ModelRow(props: {
  readonly role: Role;
  readonly id: "agent-review-supervisor" | "agent-review-reviewer-1" | "agent-review-reviewer-2";
  readonly description: string;
}) {
  const { role } = props;
  const gt = useGT();
  const setting = useSearchableSetting()(props.id);
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers =
    (environment ? providersByEnvironment.get(environment.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS;
  const selection = settings.agentReview[role];
  const targets = useTextGenerationTargets({
    environmentId: environment?.environmentId ?? null,
    settings,
    providers: providers.filter(
      (provider) =>
        TOOL_FREE_DRIVERS.has(provider.driver) && provider.supportsTextGeneration !== false,
    ),
    projectId: null,
    selections: [selection],
  });
  const ready = targets.entries.filter(isProviderInstancePickerReady);
  const entry = targets.entries.find((option) => option.instanceId === selection?.instanceId);
  const save = (next: ModelSelection | null) => {
    const patch: Partial<Record<Role, AgentReviewSettings[Role]>> = { [role]: next };
    updateSettings({ agentReview: patch });
  };
  const turnOn = () => {
    const preferred = role === "reviewer2" ? "codex" : "claudeAgent";
    const chosen = ready.find((option) => option.driverKind === preferred) ?? ready[0];
    const provider = targets.providers.find((option) => option.instanceId === chosen?.instanceId);
    if (provider) save(resolveAppModelSelectionState(settings, [provider]));
  };
  return (
    <SettingsRow
      serverScoped
      {...setting}
      settingKeys={["agentReview"]}
      description={props.description}
      status={
        selection !== null && entry === undefined
          ? gt`${{ provider: selection.instanceId }} is no longer available. Turn this off and on to choose again.`
          : ready.length === 0
            ? gt`Set up Claude, Codex or a text generation API first.`
            : null
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
          {selection === null ? (
            <span className="text-sm text-muted-foreground">
              <T>Not set</T>
            </span>
          ) : entry === undefined ? null : (
            <>
              <ProviderModelPicker
                environmentId={environment?.environmentId ?? null}
                activeInstanceId={selection.instanceId}
                model={selection.model}
                lockedProvider={null}
                instanceEntries={targets.entries}
                modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
                  settings,
                  targets.providers,
                  selection.instanceId,
                  selection.model,
                )}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                settingLabel={setting.title}
                onInstanceModelChange={(instanceId, model) =>
                  save(pickModelSelection(selection, instanceId, model))
                }
              />
              <TraitsPicker
                provider={entry.driverKind}
                models={entry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  save(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            </>
          )}
          <Switch
            checked={selection !== null}
            disabled={selection === null && ready.length === 0}
            onCheckedChange={(checked) => (checked ? turnOn() : save(null))}
            aria-label={setting.title}
          />
        </div>
      }
    />
  );
}

function ProjectsSection() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const { projectIds } = useScopedSettings((settings) => settings.agentReview);
  const updateSettings = useUpdateScopedSettings();
  const projects = useProjects().filter(
    (project) => project.environmentId === environment?.environmentId,
  );
  return (
    <SettingsSection id="agent-review-projects" title={gt`Projects`}>
      {projects.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          <T>No projects yet.</T>
        </p>
      ) : (
        projects.map((project) => (
          <SettingsRow
            key={project.id}
            serverScoped
            settingKeys={["agentReview"]}
            title={<bdi>{project.title}</bdi>}
            description={<bdi className="wrap-anywhere">{project.workspaceRoot}</bdi>}
            control={
              <Switch
                checked={projectIds.includes(project.id)}
                onCheckedChange={(checked) =>
                  updateSettings({
                    agentReview: {
                      projectIds: checked
                        ? [...projectIds, project.id]
                        : projectIds.filter((id) => id !== project.id),
                    },
                  })
                }
                aria-label={gt`Review requests in ${{ project: project.title }}`}
              />
            }
          />
        ))
      )}
    </SettingsSection>
  );
}

function ResultsSection() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  // Set reviewers prove the server has this feature; older servers would reject the request.
  const known = useScopedSettings(
    ({ agentReview }) => agentReview.enabled || agentReview.reviewer1 !== null,
  );
  const live = useEnvironmentQuery(
    known && environment
      ? serverEnvironment.agentReviewLive({ environmentId: environment.environmentId, input: {} })
      : null,
  ).data;
  if (live === null) return null;
  const decisions = {
    approved: gt`You approved it.`,
    declined: gt`You declined it.`,
    unanswered: gt`It ended without your answer.`,
  };
  return (
    <SettingsSection id="agent-review-results" title={gt`Practice results`}>
      <div className="flex flex-col gap-1 p-4 text-sm">
        {live.compared === 0 ? (
          <p className="text-muted-foreground">
            <T>Votes show here once the reviewers have checked a request.</T>
          </p>
        ) : (
          <>
            <p>
              <T>
                The reviewers agreed with you on <Var name="agreed">{live.agreed}</Var> of{" "}
                <Var name="compared">{live.compared}</Var> requests.
              </T>
            </p>
            <p className="text-muted-foreground">
              <T>
                Said yes to something you declined: <Var name="wrong">{live.wronglyApproved}</Var>
              </T>
            </p>
          </>
        )}
      </div>
      {live.reviews.map((review) => (
        <div key={review.requestId} className="flex flex-col gap-1 border-t p-4">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <bdi className="font-medium">{review.threadTitle}</bdi>
            <span className="text-xs text-muted-foreground">
              <RelativeTime timestamp={review.createdAt} />
            </span>
          </p>
          {review.action === "" ? null : (
            <pre className="max-h-24 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">
              {review.action}
            </pre>
          )}
          <AgentReviewVotes review={review} />
          {review.userDecision === null ? null : (
            <p className="text-xs">{decisions[review.userDecision]}</p>
          )}
        </div>
      ))}
    </SettingsSection>
  );
}
