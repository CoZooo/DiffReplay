import {
  type PluginClientContext,
  type PluginTimelineItemProps,
  type PluginWorkspacePanelProps,
  type PluginAgentPanelProps,
  type PluginHostProps,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useContext, useState } from "react";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { ScrollView, View } from "react-native";
import { z } from "zod";
import { Language, StepMode, copy, messages, useCopy, useHostLanguage, type Lang } from "./client/text";
import { cardSchema } from "./shared/contract";
import { CaptureSettings } from "./client/settings";
import { RecordingControl } from "./client/recording";
import { Confirm, Review } from "./client/review";
import { Snapshot, HistoryList, type Filters, type List, type FileReceipt } from "./client/history";
import { type Intent, type Target } from "./client/rpc";
import { Action, Card, Label, Palette, Pill, Row, Summary, shortId, tone, Viewport } from "./client/view";
import { Steps, type StepScope } from "./client/steps";
import { Overview, type Selection } from "./client/overview";

const params = z.object({
  turnId: z.string().optional(),
  agentId: z.string().optional(),
  mode: z.enum(["step", "turn"]).optional(),
});
type Props = PluginWorkspacePanelProps<z.output<typeof params>> | PluginAgentPanelProps;
type Screen = { target: Target; initialPath?: string } | { checkpoint: string };

type Origin = { workspaceId: string; params: z.output<typeof params> };

function Dashboard(props: PluginHostProps & { origin?: Origin }) {
  const hostLanguage = useHostLanguage();
  const [override, setOverride] = useState<Lang>();
  const lang = override ?? hostLanguage;
  const changeLanguage = () => setOverride(lang === "zh" ? "en" : "zh");
  const [search, setSearch] = useState("");
  const [entry, select] = useState<Selection>();
  const current = entry
    ? {
        workspaceId: entry.tree.workspaceId,
        params: { turnId: entry.page === "latest" ? entry.tree.lastTurn?.id : undefined },
      }
    : props.origin;
  return (
    <Palette.Provider value={props.theme}>
      <Language.Provider value={lang}>
        {!current ? (
          <Overview
            {...props}
            {...{ search, setSearch, changeLanguage }}
            open={select}
          />
        ) : (
          // Unmount the entire review, including pending previews and pinned
          // checkpoints, on every trip through the overview.
          <Browser
            key={current.workspaceId}
            {...props}
            {...current}
            entry={entry}
            onOverview={entry ? () => select(undefined) : undefined}
            changeLanguage={changeLanguage}
          />
        )}
      </Language.Provider>
    </Palette.Provider>
  );
}

function Panel(props: Props) {
  return (
    <Dashboard
      key={props.host.id + ":" + props.workspaceId + ":" + props.revision}
      {...props}
      origin={{ workspaceId: props.workspaceId, params: props.params }}
    />
  );
}

function Projects(props: PluginScreenProps) {
  return <Dashboard key={props.host.id + ":" + props.params?.visit} {...props} />;
}

function Sidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="GitCompareArrows"
      active={currentScreen?.screenId === "projects"}
      onPress={() => openScreen({ screenId: "projects", params: {visit: String(Date.now())} })}
    />
  );
}

function NativeChanges({ workspaceId }: { workspaceId: string }) {
  const tabs = useWorkspaceLayout(workspaceId);
  const t = useCopy();
  return (
    <Action quiet onPress={() => tabs.open({ panelId: "paseo/diff", params: {} })}>
      {t("tabs.gitChanges")}
    </Action>
  );
}

function heading(target: Target, t: ReturnType<typeof useCopy>) {
  if ("turnId" in target) return t("review.turnHeading");
  if ("workspace" in target) return t("review.workspaceHeading");
  if ("agent" in target) return t("history.agentHeading", { id: shortId(target.agent) });
  if ("session" in target)
    return target.until
      ? t("history.sessionThrough", { id: shortId(target.until) })
      : t("history.sessionHeading", { id: shortId(target.session) });
  return t("snapshots.comparison");
}

function Browser({
  params,
  workspaceId,
  host,
  theme,
  layout,
  entry,
  origin,
  onOverview,
  changeLanguage,
}: PluginHostProps &
  Origin & {
    entry?: Selection;
    origin?: Origin;
    onOverview?: () => void;
    changeLanguage: () => void;
  }) {
  const t = useCopy();
  const lang = useContext(Language);
  const [step, setStep] = useState("mode" in params && params.mode === "step");
  const scope = { workspaceId, hostId: host.id, agentId: params.agentId };
  const [size, measure] = useState({ width: layout.compact ? 360 : 1000, height: 760 });
  const compact = size.width < 640;

  const name = useWorkspace(workspaceId, (w) => w.name);
  const turnId = "turnId" in params ? params.turnId : undefined;
  const [section, select] = useState<List>("history");
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState<Filters>(
    params.agentId ? { agent: params.agentId, platform: "paseo" } : {},
  );
  const [pins, setPins] = useState<string[]>([]);
  const [intent, preview] = useState<Intent>();
  const [screen, setScreen] = useState<Screen | undefined>(
    turnId
      ? { target: { turnId } }
      : entry?.page === "workspace"
        ? { target: { workspace: true } }
        : undefined,
  );
  const [stepScope, focusSteps] = useState<StepScope | undefined>(step ? { turnId, ...filters } : undefined);
  function openSteps(id?: string) {
    const target = screen && "target" in screen ? screen.target : undefined;
    const selected = id ?? (target && "turnId" in target ? target.turnId : undefined);
    let focus: StepScope;
    if (selected)
      focus = { turnId: selected, ...(params.agentId ? { agent: params.agentId, platform: "paseo" } : {}) };
    else if (target && "session" in target)
      focus = { session: target.session, platform: target.platform, backend: target.backend };
    else if (target && "agent" in target)
      focus = { agent: target.agent, platform: target.platform, backend: target.backend };
    else {
      const { path, ...others } = filters;
      focus = { ...others, search: path };
    }
    focusSteps(focus);
    setStep(true);
  }
  const [notice, report] = useState<number>();
  const [receipt, remember] = useState<FileReceipt>();
  function show(list: List) {
    select(list);
    setOffset(0);
    setScreen(undefined);
    report(undefined);
  }
  function filter(f: Filters) {
    remember(undefined);
    setFilters(f);
    setOffset(0);
  }
  function open(target: Target, initialPath?: string) {
    setScreen({ target, initialPath });
    report(undefined);
  }
  const key = intent
    ? "preview"
    : screen
      ? JSON.stringify(screen)
      : section + offset + JSON.stringify(filters);
  const common = { scope, preview };
  const workspace = screen && "target" in screen && "workspace" in screen.target;
  const active = workspace ? "workspace" : section;
  const pages = {
    workspace: "FolderGit2",
    history: "History",
    checkpoints: "GitCommitHorizontal",
    operations: "Undo2",
  } as const;
  const colors = theme.colors;
  return (
    <Viewport.Provider value={size}>
      <View
        onLayout={({ nativeEvent: { layout: actual } }) =>
          measure((prev) =>
            prev.width === actual.width && prev.height === actual.height
              ? prev
              : { width: actual.width, height: actual.height },
          )
        }
        style={{ flex: 1, backgroundColor: colors.surface0 }}
      >
        <View
          style={{
            backgroundColor: colors.surface1,
            paddingHorizontal: compact ? 10 : 16,
            paddingVertical: 9,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Row spread gap={6}>
            <Row gap={12}>
              {size.width >= 950 && (
                <Row gap={6}>
                  <Icon name="GitCompareArrows" size={17} color={colors.statusSuccess} />
                  <Label bold>{t("app.title")}</Label>
                </Row>
              )}
              <View
                style={{
                  flexDirection: "row",
                  gap: 2,
                  padding: 3,
                  borderRadius: 9,
                  backgroundColor: colors.surface2,
                }}
              >
                <Action
                  primary={!step}
                  quiet
                  selected={!step}
                  icon={size.width < 460 ? undefined : "MessagesSquare"}
                  onPress={() => setStep(false)}
                >
                  {t("mode.turn")}
                </Action>
                <Action
                  primary={step}
                  quiet
                  selected={step}
                  icon={size.width < 460 ? undefined : "ListTree"}
                  onPress={() => !step && openSteps()}
                >
                  {t("mode.step")}
                </Action>
              </View>
            </Row>
            <RecordingControl host={host.id} lang={lang} step={step} />
            <Action quiet icon="Languages" onPress={changeLanguage}>
              {t("mode.language")}
            </Action>
          </Row>
          {entry && (
            <View style={{ paddingTop: 6 }}>
              <Row gap={6}>
                {onOverview && (
                  <Action quiet icon="ArrowLeft" onPress={onOverview}>
                    {t("overview.back")}
                  </Action>
                )}
                <Icon name="GitBranch" size={14} color={colors.foregroundMuted} />
                <Label small bold>
                  {entry.tree.projectName} / {name ?? entry.tree.name}
                </Label>
                {!!entry.tree.branch && <Pill>{entry.tree.branch}</Pill>}
                <Label small tone="foregroundMuted">
                  {entry.tree.worktree}
                </Label>
              </Row>
            </View>
          )}
        </View>
        {stepScope && (
          <StepMode.Provider value={!step}>
            <View
              style={{ flex: 1, display: step ? "flex" : "none" }}
              accessibilityElementsHidden={!step}
              importantForAccessibility={step ? "auto" : "no-hide-descendants"}
            >
              <Steps key={JSON.stringify(stepScope)} scope={scope} initial={stepScope} />
            </View>
          </StepMode.Provider>
        )}
        <StepMode.Provider value={step}>
          <View
            style={{ flex: 1, display: step ? "none" : "flex" }}
            accessibilityElementsHidden={step}
            importantForAccessibility={step ? "no-hide-descendants" : "auto"}
          >
            <View
              style={{
                borderBottomWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: compact ? 8 : 16,
                paddingVertical: 7,
              }}
            >
              <Row spread gap={5}>
                {!intent && (
                  <Row gap={2}>
                    {(Object.keys(pages) as (keyof typeof pages)[]).map((s) => (
                      <View
                        key={s}
                        style={{
                          borderBottomWidth: 2,
                          borderColor: active === s ? colors.statusSuccess : colors.surface0,
                          paddingVertical: 1,
                        }}
                      >
                        <Action
                          quiet
                          icon={size.width < 430 ? undefined : pages[s]}
                          selected={active === s}
                          onPress={() => (s === "workspace" ? open({ workspace: true }) : show(s))}
                        >
                          {t(`tabs.${s}`)}
                        </Action>
                      </View>
                    ))}
                  </Row>
                )}
                <Row>
                  {!entry && (!compact || intent) && (
                    <Row gap={5}>
                      <Icon name="GitBranch" size={14} color={colors.foregroundMuted} />
                      <Label small tone="foregroundMuted" lines={1}>
                        {host.label} / {name ?? workspaceId}
                        {params.agentId ? " / " + shortId(params.agentId) : ""}
                      </Label>
                    </Row>
                  )}
                  {!intent && workspaceId === origin?.workspaceId && (
                    <NativeChanges workspaceId={workspaceId} />
                  )}
                </Row>
              </Row>
            </View>
            <ScrollView key={key} contentContainerStyle={{ padding: compact ? 10 : 18, gap: 13 }}>
              {intent ? (
                <Confirm
                  scope={scope}
                  intent={intent}
                  close={() => preview(undefined)}
                  applied={(n, operation) => {
                    preview(undefined);
                    if (intent.action === "restoreFile") {
                      remember({ ...intent, operation });
                      report(undefined);
                      return;
                    }
                    remember(undefined);
                    show("operations");
                    report(n);
                  }}
                />
              ) : (
                <>
                  {notice !== undefined && (
                    <Label tone="statusSuccess">{t("stats.processed", { count: notice })}</Label>
                  )}
                  {screen && !workspace && "checkpoint" in screen && (
                    <Row>
                      <Action quiet icon="ArrowLeft" onPress={() => setScreen(undefined)}>
                        {t("common.back")} · {t(`tabs.${section}`)}
                      </Action>
                    </Row>
                  )}
                  {!screen ? (
                    <HistoryList
                      {...common}
                      receipt={receipt}
                      openSteps={openSteps}
                      {...{ section, filters, filter, offset, setOffset, pins, setPins, open }}
                      snapshot={(checkpoint) => setScreen({ checkpoint })}
                    />
                  ) : "checkpoint" in screen ? (
                    <Snapshot {...common} checkpoint={screen.checkpoint} />
                  ) : (
                    <Review
                      {...common}
                      target={screen.target}
                      initialPath={screen.initialPath}
                      title={heading(screen.target, t)}
                      back={workspace ? undefined : () => setScreen(undefined)}
                      history={(path) => {
                        filter({ path });
                        show("history");
                      }}
                    />
                  )}
                </>
              )}
            </ScrollView>
          </View>
        </StepMode.Provider>
      </View>
    </Viewport.Provider>
  );
}

function Timeline({ agentId, theme, item: { data } }: PluginTimelineItemProps<z.output<typeof cardSchema>>) {
  const lang = useHostLanguage(),
    t = copy[lang];
  const tabs = useWorkspaceLayout(data.workspaceId);
  return (
    <Palette.Provider value={theme}>
      <Language.Provider value={lang}>
        <Card>
          <Row>
            <Icon name="FileDiff" size={18} color={theme.colors.statusSuccess} />
            <Label title>{t("review.turnHeading")}</Label>
            <Pill tone={tone(data.status)}>{t.local(data.status)}</Pill>
            <Summary stats={data} />
            <View style={{ flexGrow: 1 }} />
            <Action
              icon="ListTree"
              onPress={() =>
                tabs.open({ panelId: "review", params: { turnId: data.turnId, agentId, mode: "step" } })
              }
            >
              {t("steps.view")}
            </Action>
            <Action
              primary
              onPress={() => tabs.open({ panelId: "review", params: { turnId: data.turnId, agentId } })}
            >
              {t("review.reviewDiff")}
            </Action>
          </Row>
        </Card>
      </Language.Provider>
    </Palette.Provider>
  );
}

export default function contribute(client: PluginClientContext) {
  const off = [
    client.addScreen({
      id: "projects",
      title: messages.message("app.overviewTitle"),
      Component: Projects,
    }),
    client.addSidebarHeaderItem({
      id: "projects",
      title: messages.message("app.title"),
      Component: Sidebar,
    }),
    client.addSettingsScreen({
      id: "capture",
      title: messages.message("app.captureTitle"),
      icon: "SlidersHorizontal",
      Component: CaptureSettings,
    }),
    client.addWorkspacePanel({
      id: "review",
      title: messages.message("app.title"),
      icon: "FileDiff",
      params,
      locations: ["workspace", "explorer"],
      Component: Panel,
    }),
    client.addAgentPanel({
      id: "history",
      title: messages.message("app.historyTitle"),
      icon: "History",
      locations: ["workspace", "explorer"],
      Component: Panel,
    }),
    client.addTimelineRenderer({
      kind: "diffreplay",
      version: 1,
      schema: cardSchema,
      Component: Timeline,
    }),
    client.addCommandCenterItem({
      id: "review",
      title: messages.message("app.title"),
      icon: "FileDiff",
      context: "workspace",
      onSelect({ workspaceLayout }) {
        workspaceLayout.open({ panelId: "review", params: {} });
      },
    }),
  ];
  return () => {
    for (const remove of off) remove();
  };
}
