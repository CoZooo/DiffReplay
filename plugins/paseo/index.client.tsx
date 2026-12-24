import {
  type PluginClientContext,
  type PluginTimelineItemProps,
  type PluginWorkspacePanelProps,
  type PluginAgentPanelProps,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ScrollView, View } from "react-native";
import { z } from "zod";
import { Language, StepMode, copy, messages, useCopy, useHostLanguage, type Lang } from "./client/text";
import { cardSchema } from "./shared/contract";
import { CaptureSettings } from "./client/settings";
import { Confirm, Review } from "./client/review";
import { Snapshot, HistoryList, type Filters, type List } from "./client/history";
import { type Intent, type Target } from "./client/rpc";
import { Action, Card, Label, Palette, Pill, Row, Summary, shortId, tone, Viewport } from "./client/view";

const params = z.object({ turnId: z.string().optional(), agentId: z.string().optional() });
type Props = PluginWorkspacePanelProps<z.output<typeof params>> | PluginAgentPanelProps;
type Screen = { target: Target } | { checkpoint: string };

function Panel(props: Props) {
  const hostLanguage = useHostLanguage();
  const [override, setOverride] = useState<Lang>();
  const lang = override ?? hostLanguage;
  return (
    <Palette.Provider value={props.theme}>
      <Language.Provider value={lang}>
        <Browser
          key={props.host.id + ":" + props.workspaceId + ":" + props.revision}
          {...props}
          changeLanguage={() => setOverride(lang === "zh" ? "en" : "zh")}
        />
      </Language.Provider>
    </Palette.Provider>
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
  changeLanguage,
}: Props & { changeLanguage: () => void }) {
  const t = useCopy();
  const [step, setStep] = useState(false);
  const scope = { workspaceId, hostId: host.id, agentId: params.agentId };
  const [size, measure] = useState({ width: layout.compact ? 360 : 1000, height: 760 });
  const compact = size.width < 640;

  const tabs = useWorkspaceLayout(workspaceId);
  const name = useWorkspace(workspaceId, (w) => w.name);
  const turnId = "turnId" in params ? params.turnId : undefined;
  const [section, select] = useState<List>("history");
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState<Filters>(
    params.agentId ? { agent: params.agentId, platform: "paseo" } : {},
  );
  const [pins, setPins] = useState<string[]>([]);
  const [intent, preview] = useState<Intent>();
  const [screen, setScreen] = useState<Screen | undefined>(turnId ? { target: { turnId } } : undefined);
  const [notice, report] = useState<number>();
  function show(list: List) {
    select(list);
    setOffset(0);
    setScreen(undefined);
    report(undefined);
  }
  function filter(f: Filters) {
    setFilters(f);
    setOffset(0);
  }
  function open(target: Target) {
    setScreen({ target });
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
              {size.width >= 590 && (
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
                  onPress={() => setStep(true)}
                >
                  {t("mode.step")}
                </Action>
              </View>
            </Row>
            <Action quiet icon="Languages" onPress={changeLanguage}>
              {t("mode.language")}
            </Action>
          </Row>
        </View>
        {step && (
          <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 15, padding: 24 }}>
            <Icon name="ListTree" size={32} color={colors.foregroundMuted} />
            <Label title>{t("mode.comingSoon")}</Label>
            <Action icon="ArrowLeft" onPress={() => setStep(false)}>
              {t("mode.backToTurn")}
            </Action>
          </View>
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
                  {(!compact || intent) && (
                    <Row gap={5}>
                      <Icon name="GitBranch" size={14} color={colors.foregroundMuted} />
                      <Label small tone="foregroundMuted" lines={1}>
                        {host.label} / {name ?? workspaceId}
                        {params.agentId ? " / " + shortId(params.agentId) : ""}
                      </Label>
                    </Row>
                  )}
                  {!intent && (
                    <Action quiet onPress={() => tabs.open({ panelId: "paseo/diff", params: {} })}>
                      {t("tabs.gitChanges")}
                    </Action>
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
                  applied={(n) => {
                    preview(undefined);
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
                      {...{ section, filters, filter, offset, setOffset, pins, setPins, open }}
                      snapshot={(checkpoint) => setScreen({ checkpoint })}
                    />
                  ) : "checkpoint" in screen ? (
                    <Snapshot {...common} checkpoint={screen.checkpoint} />
                  ) : (
                    <Review
                      {...common}
                      target={screen.target}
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
