import { useContext, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import type { Step, StepDetail, StepPage, StepKind } from "../shared/steps";
import { useCopy } from "./text";
import { type Scope, type Intent, type Target, useRead } from "./rpc";
import { HistoryList, Snapshot, type Filters, type FileReceipt } from "./history";
import { Review, Confirm } from "./review";
import { duration, Inspector, stepName, stepStatus, timestamp } from "./step-detail";
import { Role, StepTime } from "./step-time";
import {
  Action,
  Alert,
  Card,
  Field,
  Label,
  Row,
  Warnings,
  Viewport,
  blend,
  shortId,
  tone,
  mono,
  useTheme,
} from "./view";

export type StepScope = {
  turnId?: string;
  platform?: string;
  session?: string;
  agent?: string;
  backend?: string;
  search?: string;
};
type Page = { diff: Target; path?: string } | { snapshot: string } | { redo: true } | { history: Filters };

function EventRow({ step: s, selected, onPress }: { step: Step; selected: boolean; onPress: () => void }) {
  const t = useCopy();
  const { colors } = useTheme();
  const [hover, highlight] = useState(false);
  const title = stepName(t, s);
  const tool = s.kind === "tool" || s.kind === "subagent";
  const summary = s.command || s.summary || s.artifacts[0];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, summary, stepStatus(t, s)].filter(Boolean).join(" · ")}
      accessibilityState={{ selected }}
      onPress={onPress}
      onHoverIn={() => highlight(true)}
      onHoverOut={() => highlight(false)}
      style={{
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        borderLeftWidth: 3,
        borderLeftColor: selected ? colors.statusSuccess : colors.surface1,
        backgroundColor: selected
          ? blend(colors.surface1, colors.accent, 0.2)
          : hover
            ? colors.surface2
            : colors.surface1,
        paddingHorizontal: 11,
        paddingLeft: s.parentKey ? 24 : 11,
        paddingVertical: 7,
        gap: 4,
      }}
    >
      <Row spread gap={4}>
        <Row gap={5}>
          {s.parentKey && <Icon name="CornerDownRight" size={13} color={colors.foregroundMuted} />}
          <Role step={s} />
          {tool && (
            <Label bold lines={1}>
              {title}
            </Label>
          )}
        </Row>
        <Row gap={6}>
          <Label small tone={tone(s.status)}>
            {stepStatus(t, s)}
          </Label>
          <Label tone="foregroundMuted" small style={{ fontFamily: mono }}>
            {timestamp(s.started ?? s.ended)}
          </Label>
        </Row>
      </Row>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Label lines={1} small style={{ flex: 1, fontFamily: s.command ? mono : undefined }}>
          {summary}
        </Label>
        <Row gap={5}>
          {s.duration != null && (
            <Label small tone="foregroundMuted">
              {duration(t, s.duration)}
            </Label>
          )}
          {s.count > 0 && (
            <Label small tone="foregroundMuted">
              {t("steps.changeStats", { additions: s.additions, deletions: s.deletions })}
            </Label>
          )}
        </Row>
      </View>
    </Pressable>
  );
}

const pageSize = 60;

// Newest turns first, with each turn in the order recorded by the host.
function ordered(rows: Step[], group: boolean) {
  if (!group) return rows;
  const turns = new Map<string, Step[]>();
  for (const row of rows) {
    const events = turns.get(row.turnId) ?? [];
    events.push(row);
    turns.set(row.turnId, events);
  }
  return [...turns.values()].flatMap((events) => events.reverse());
}

export function Steps({ scope, initial }: { scope: Scope; initial: StepScope }) {
  const t = useCopy();
  const { colors } = useTheme();
  const { width, height } = useContext(Viewport);
  const [turnId, focus] = useState(initial.turnId);
  const [draft, type] = useState(initial.search ?? "");
  const [search, find] = useState(draft);
  const [kind, choose] = useState<StepKind>();
  const [failed, failures] = useState(false);
  const [group, groupByTurn] = useState(true);
  const [time, timeline] = useState(true);
  const [children, subcalls] = useState(true);
  const [offset, paginate] = useState(0);
  const [picked, pick] = useState("");
  const [page, show] = useState<Page>();
  const [intent, preview] = useState<Intent>();
  const [notice, report] = useState<number>();
  const [receipt, remember] = useState<FileReceipt>();
  const [actionOffset, actionPage] = useState(0);
  const [pins, setPins] = useState<string[]>([]);
  function fileHistory(history: Filters) {
    remember(undefined);
    actionPage(0);
    show({ history });
  }
  const list = useRef<ScrollView>(null);
  const positions = useRef(new Map<string, number>());
  const active = !page && !intent;
  const query = useRead<StepPage>(
    scope,
    {
      op: "steps",
      ...initial,
      turnId,
      kind,
      status: failed ? "failed" : undefined,
      search,
      offset,
      limit: pageSize,
    },
    active,
    offset ? undefined : 5000,
  );
  const all = query.data?.steps ?? [];
  const events = ordered(children ? all : all.filter((e) => !e.parentKey), group);
  const current =
    events.find((s) => s.id === picked) ??
    all.find((s) => s.before && s.after && s.count > 0 && (children || !s.parentKey)) ??
    events.find((s) => s.kind === "tool") ??
    events[0];
  const info = useRead<StepDetail>(
    scope,
    { op: "step", id: current?.id },
    active && !!current,
    current?.status === "running" ? 2500 : undefined,
  );
  const wide = width >= 810;
  const total = query.data?.total ?? 0;
  const filtering = !!search || !!kind || failed || !children;
  function reset(n = 0) {
    paginate(n);
    pick("");
    list.current?.scrollTo({ y: 0, animated: false });
  }
  function submit(value: string) {
    find(value);
    type(value);
    reset();
  }
  function reveal(s: Step) {
    pick(s.id);
    list.current?.scrollTo({ y: positions.current.get(s.id) ?? 0, animated: true });
  }
  function back() {
    show(undefined);
    report(undefined);
  }
  function redo() {
    show({ redo: true });
    actionPage(0);
  }
  const navigate = (
    <Row spread>
      <Action quiet icon="ArrowLeft" onPress={back}>
        {t("steps.overview")}
      </Action>
      {!(page && "redo" in page) && (
        <Action icon="Redo2" quiet onPress={redo}>
          {t("steps.redo")}
        </Action>
      )}
    </Row>
  );
  const common = { scope, preview };
  return (
    <ScrollView
      key={intent ? "preview" : page ? JSON.stringify(page) : "list"}
      contentContainerStyle={{
        paddingHorizontal: width < 620 ? 10 : 16,
        paddingVertical: 10,
        gap: page || intent ? 12 : 8,
      }}
    >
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
            redo();
            report(n);
          }}
        />
      ) : page ? (
        <>
          {navigate}
          {notice !== undefined && (
            <Label tone="statusSuccess">{t("stats.processed", { count: notice })}</Label>
          )}
          {"diff" in page ? (
            <Review
              {...common}
              target={page.diff}
              initialPath={page.path}
              title={t("stepId" in page.diff ? "steps.stepChanges" : "review.turnHeading")}
              history={(path) => fileHistory({ path })}
            />
          ) : "snapshot" in page ? (
            <Snapshot {...common} checkpoint={page.snapshot} />
          ) : (
            <HistoryList
              {...common}
              receipt={receipt}
              section={"history" in page ? "history" : "operations"}
              filters={"history" in page ? page.history : {}}
              filter={fileHistory}
              offset={actionOffset}
              setOffset={actionPage}
              open={(target, path) => show({ diff: target, path })}
              snapshot={(snapshot) => show({ snapshot })}
              pins={"history" in page ? pins : []}
              setPins={setPins}
            />
          )}
        </>
      ) : (
        <>
          <Row spread>
            <Row>
              <Label title>{t("steps.overview")}</Label>
              {query.data && (
                <Label tone="foregroundMuted" small>
                  {t("steps.stepCount", { count: total })}
                </Label>
              )}
              {turnId && (
                <Action
                  icon="ArrowLeft"
                  quiet
                  onPress={() => {
                    focus(undefined);
                    reset();
                  }}
                >
                  {t("steps.anyTurn")}
                </Action>
              )}
            </Row>
            <Field
              value={draft}
              set={type}
              placeholder={t("steps.filterHint")}
              onSubmit={() => submit(draft.trim())}
            />
            <Row gap={3}>
              <Action icon="Search" onPress={() => submit(draft.trim())}>
                {t("steps.filter")}
              </Action>
              <Action
                quiet
                icon="RefreshCw"
                disabled={query.isFetching}
                onPress={() => {
                  void query.refetch();
                  if (current) void info.refetch();
                }}
              >
                {t("common.refresh")}
              </Action>
              <Action quiet icon="Redo2" onPress={redo}>
                {t("steps.redo")}
              </Action>
            </Row>
          </Row>
          <Row spread gap={5}>
            <Row gap={4}>
              {filtering && (
                <Action
                  quiet
                  icon="X"
                  onPress={() => {
                    submit("");
                    choose(undefined);
                    failures(false);
                    subcalls(true);
                  }}
                >
                  {t("steps.clear")}
                </Action>
              )}
              {(["user", "assistant", "tool", "subagent"] as const).map((value) => (
                <Action
                  key={value}
                  quiet
                  primary={kind === value}
                  selected={kind === value}
                  onPress={() => {
                    choose(value === kind ? undefined : value);
                    reset();
                  }}
                >
                  {t(`steps.${value}`)}
                </Action>
              ))}
              <Action
                quiet
                danger
                selected={failed}
                primary={failed}
                onPress={() => {
                  failures(!failed);
                  reset();
                }}
              >
                {t("steps.failedOnly")}
              </Action>
            </Row>
            <Row gap={2}>
              <Action quiet icon={time ? "Clock3" : "Clock"} selected={time} onPress={() => timeline(!time)}>
                {t("steps.duration")}
              </Action>
              <Action
                quiet
                icon={group ? "ListTree" : "List"}
                selected={group}
                onPress={() => groupByTurn(!group)}
              >
                {t("steps.group")}
              </Action>
              <Action
                quiet
                icon={children ? "CheckSquare" : "Square"}
                selected={children}
                onPress={() => subcalls(!children)}
              >
                {t("steps.toggleChildren")}
              </Action>
            </Row>
          </Row>
          {query.isPending && <Label>{t("steps.loading")}</Label>}
          {query.error && <Alert danger>{query.error.message}</Alert>}
          <Warnings items={query.data?.warnings} />
          {query.data && !events.length && (
            <Card>
              <Label tone="foregroundMuted">{t(filtering ? "steps.noMatches" : "steps.noSteps")}</Label>
            </Card>
          )}
          {time && !!events.length && <StepTime steps={events} selected={current?.id} select={reveal} />}
          {!!events.length && (
            <View
              style={{
                borderWidth: 1,
                borderRadius: 9,
                borderColor: colors.border,
                overflow: "hidden",
                flexDirection: wide ? "row" : "column",
              }}
            >
              <View
                style={{
                  width: wide ? Math.min(480, Math.round(width * 0.4)) : undefined,
                  backgroundColor: colors.surface1,
                  borderColor: colors.border,
                  borderRightWidth: wide ? 1 : 0,
                  borderBottomWidth: wide ? 0 : 1,
                }}
              >
                <ScrollView
                  ref={list}
                  nestedScrollEnabled
                  style={{ maxHeight: wide ? Math.max(360, height - (time ? 286 : 170)) : 212 }}
                >
                  {events.map((s, i) => (
                    <View key={s.id} onLayout={(e) => positions.current.set(s.id, e.nativeEvent.layout.y)}>
                      {group && events[i - 1]?.turnId !== s.turnId && (
                        <View
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            backgroundColor: colors.surface2,
                          }}
                        >
                          <Row spread gap={3}>
                            <Row gap={6}>
                              <ProviderIcon provider={s.backend} size={15} color={colors.foreground} />
                              <Label small bold>
                                {t.local(s.backend)}
                              </Label>
                              <Label small tone="foregroundMuted">
                                {t("steps.scope", { id: shortId(s.turn) })}
                              </Label>
                            </Row>
                            {!turnId && (
                              <Action
                                quiet
                                onPress={() => {
                                  focus(s.turnId);
                                  reset();
                                }}
                              >
                                {t("steps.viewTurn")}
                              </Action>
                            )}
                          </Row>
                        </View>
                      )}
                      <EventRow step={s} selected={current?.id === s.id} onPress={() => pick(s.id)} />
                    </View>
                  ))}
                </ScrollView>
              </View>
              <View style={{ flex: wide ? 1 : undefined, minWidth: 0 }}>
                {info.isPending && <Label style={{ padding: 15 }}>{t("steps.loading")}</Label>}
                {info.error && <Alert danger>{info.error.message}</Alert>}
                {info.data && current && info.data.id === current.id && (
                  <Inspector
                    key={current.id}
                    scope={scope}
                    step={info.data}
                    parent={all.find((s) => s.turnId === current.turnId && s.key === current.parentKey)}
                    openDiff={(path) => show({ diff: { stepId: current.id }, path })}
                    preview={() => preview({ action: "revert", target: { stepId: current.id } })}
                    checkpoint={(snapshot) => show({ snapshot })}
                    openTurn={() => show({ diff: { turnId: current.turnId } })}
                  />
                )}
              </View>
            </View>
          )}
          {(total > pageSize || offset > 0) && (
            <Row spread>
              <Action disabled={!offset} onPress={() => reset(offset - pageSize)}>
                {t("common.prevPage")}
              </Action>
              <Label small tone="foregroundMuted">
                {t("steps.page", { first: offset + 1, last: Math.min(offset + pageSize, total), total })}
              </Label>
              <Action disabled={offset + pageSize >= total} onPress={() => reset(offset + pageSize)}>
                {t("common.nextPage")}
              </Action>
            </Row>
          )}
        </>
      )}
    </ScrollView>
  );
}
