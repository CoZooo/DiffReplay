import { useCopy } from "./text";
import { useState, useContext, type ReactNode } from "react";
import { View } from "react-native";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { FullText } from "./code";
import { type Intent, type Scope, type Target, useRead, useCommand } from "./rpc";
import {
  type Stats,
  Action,
  Card,
  Field,
  Label,
  Row,
  Summary,
  Warnings,
  Alert,
  Pill,
  Viewport,
  bytes,
  mono,
  shortId,
  tone,
  useTheme,
} from "./view";

type Turn = Stats & {
  id: string;
  agent: string;
  parent: string | null;
  session: string;
  platform: string;
  turn: string;
  backend: string;
  status: string;
  started: number;
  ended?: number;
  stagedCount?: number;
  turnOnly?: boolean;
  fileVersions?: { layer: "worktree" | "staged"; beforePath: string | null; afterPath: string | null }[];
  before: string;
  after: string | null;
};
type History = {
  warnings: string[];
  root: string;
  turns: Turn[];
  checkpoints: { id: string; time: number; label: string; kind: string }[];
  operations: { id: string; time: number; action: string; state: string }[];
};
type State = {
  hasIndex?: boolean;
  warnings: string[];
  files: {
    path: string;
    mode: string;
    size: number;
    binary: boolean;
    available: boolean;
    hash: string;
    text?: string;
  }[];
};
export type Filters = {
  agent?: string;
  session?: string;
  path?: string;
  platform?: string;
  backend?: string;
};
export type List = "history" | "checkpoints" | "operations";
type Open = (target: Target, initialPath?: string) => void;
type Props = { scope: Scope; preview: (request: Intent) => void };
function clock(time: number) {
  const d = new Date(time);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function Snapshot({ scope, checkpoint, preview }: Props & { checkpoint: string }) {
  const t = useCopy();
  const [filter, set] = useState("");
  const [limit, more] = useState(50);
  const [path, choose] = useState("");
  const [layer, select] = useState<"staged" | "worktree">("worktree");
  const list = useRead<State>(scope, { op: "state", checkpoint, layer });
  const file = useRead<State>(scope, { op: "state", checkpoint, path, layer }, !!path);
  const rows = list.data?.files.filter((f) => f.path.includes(filter)) ?? [];
  const selected = file.data?.files[0];
  return (
    <>
      <Row spread>
        <Row>
          <Label title>{t("snapshots.checkpoint")}</Label>
          <Label tone="foregroundMuted">{shortId(checkpoint)}</Label>
        </Row>
        <Action icon="RotateCcw" onPress={() => preview({ action: "restore", checkpoint })}>
          {t("snapshots.restoreAll")}
        </Action>
      </Row>
      <Warnings items={list.data?.warnings} />
      {list.error && <Alert danger>{list.error.message}</Alert>}
      {(list.data?.hasIndex || layer === "staged") && (
        <Row spread>
          <Row>
            {(["worktree", "staged"] as const).map((v) => (
              <Action
                key={v}
                primary={v === layer}
                onPress={() => {
                  select(v);
                  choose("");
                }}
              >
                {t.local(v)}
              </Action>
            ))}
          </Row>
          <Action quiet icon="RotateCcw" onPress={() => preview({ action: "restore", checkpoint, layer })}>
            {t(layer === "staged" ? "snapshots.restoreStaged" : "snapshots.restoreDisk")}
          </Action>
        </Row>
      )}
      <Row>
        <Field value={filter} set={set} placeholder={t("common.findFile")} />
        <Label tone="foregroundMuted">
          {list.isPending ? t("common.loading") : t("stats.files", { count: rows.length })}
        </Label>
      </Row>
      {path && (
        <Card>
          <Row spread>
            <Label bold>{path}</Label>
            <Row>
              <Action
                icon="RotateCcw"
                onPress={() => preview({ action: "restore", checkpoint, path, layer })}
              >
                {t("snapshots.restoreFile")}
              </Action>
              <Action quiet onPress={() => choose("")}>
                {t("common.close")}
              </Action>
            </Row>
          </Row>
          {file.error && <Alert danger>{file.error.message}</Alert>}
          {selected &&
            (selected.text != null ? (
              <FullText key={path} text={selected.text} />
            ) : (
              <Label>
                {selected.available === false
                  ? t("code.metadataOnly")
                  : selected.binary
                    ? t("code.binary")
                    : t("common.contentHash")}{" "}
                · {selected.hash}
              </Label>
            ))}
        </Card>
      )}
      {rows.slice(0, limit).map((f) => (
        <Row key={f.path} spread>
          <Action
            icon={f.binary ? "FileDigit" : "FileCode"}
            primary={path === f.path}
            onPress={() => choose(f.path)}
          >
            {f.path}
          </Action>
          <Label tone="foregroundMuted" small>
            {f.mode} · {bytes(f.size, t)}
          </Label>
        </Row>
      ))}
      {rows.length > limit && <Action onPress={() => more(limit + 50)}>{t("common.more")}</Action>}
    </>
  );
}

function FileVersion({
  turn,
  path,
  preview,
  open,
}: {
  turn: Turn;
  path: string;
  preview: Props["preview"];
  open: Open;
}) {
  const t = useCopy();
  const [layer, select] = useState<"worktree" | "staged">("worktree");
  const versions = turn.fileVersions ?? [];
  const version = versions.find((v) => v.layer === layer) ?? versions[0];
  if (!version) return null;
  const file = version.afterPath ?? version.beforePath;
  const restore = (side: "before" | "after") =>
    preview({
      action: "restoreFile",
      turnId: turn.id,
      side,
      path,
      layer: version.layer,
      turn: turn.turn,
      missing: (side === "before" ? version.beforePath : version.afterPath) === null,
    });
  return (
    <Card>
      <Row spread>
        <Label style={{ fontFamily: mono }}>
          {version.beforePath === version.afterPath
            ? file
            : t("versions.change", {
                before: version.beforePath ?? t("versions.absent"),
                after: version.afterPath ?? t("versions.absent"),
              })}
        </Label>
        <Row gap={4}>
          {versions.length === 1 ? (
            <Pill tone={version.layer === "staged" ? "statusWarning" : "foregroundMuted"}>
              {t.local(version.layer)}
            </Pill>
          ) : (
            versions.map((v) => (
              <Action
                key={v.layer}
                selected={v.layer === version.layer}
                primary={v.layer === version.layer}
                onPress={() => select(v.layer)}
              >
                {t.local(v.layer)}
              </Action>
            ))
          )}
        </Row>
      </Row>
      <Row>
        <Action icon="RotateCcw" onPress={() => restore("before")}>
          {t("versions.before")}
        </Action>
        <Action icon="RotateCw" disabled={!turn.after} onPress={() => restore("after")}>
          {t("versions.after")}
        </Action>
        {file && (
          <Action quiet icon="FileDiff" onPress={() => open({ turnId: turn.id, layer: version.layer }, file)}>
            {t("steps.fileDiff")}
          </Action>
        )}
      </Row>
    </Card>
  );
}

function TimelineRow({
  turn,
  path,
  preview,
  openSteps,
  open,
  filter,
  snapshot,
  points,
}: {
  turn: Turn;
  path?: string;
  preview: Props["preview"];
  openSteps?: (id: string) => void;
  open: Open;
  filter: (f: Filters) => void;
  snapshot: (id: string) => void;
  points: (id: string) => ReactNode;
}) {
  const t = useCopy();
  const { width } = useContext(Viewport);
  const { colors } = useTheme();
  const [expanded, toggle] = useState(false);
  const agent = { platform: turn.platform, backend: turn.backend, agent: turn.agent };
  const session = { platform: turn.platform, backend: turn.backend, session: turn.session };
  const compact = width < 650;
  const time = (
    <Label small style={{ fontFamily: mono }} tone="foregroundMuted">
      {clock(turn.started)}
    </Label>
  );
  const shortSession = shortId(turn.session);
  return (
    <View style={{ flexDirection: "row", gap: compact ? 9 : 15 }}>
      {!compact && <View style={{ paddingTop: 16 }}>{time}</View>}
      <View style={{ alignItems: "center" }}>
        <View style={{ width: 1, height: 20, backgroundColor: colors.border }} />
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: 6,
            borderWidth: 2,
            borderColor: colors[tone(turn.status)],
            backgroundColor: colors.surface0,
          }}
        />
        <View style={{ width: 1, flex: 1, backgroundColor: colors.border }} />
      </View>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          gap: 9,
          paddingVertical: 14,
          borderBottomColor: colors.border,
          borderBottomWidth: 1,
        }}
      >
        <Row spread>
          <Row>
            <ProviderIcon provider={turn.backend} size={18} color={colors.foreground} />
            <Label bold>{t.local(turn.backend)}</Label>
            <Pill tone={tone(turn.status)}>{t.local(turn.status)}</Pill>
            {turn.turnOnly && <Pill>{t("recording.savedTurnOnly")}</Pill>}
            {compact && time}
            {!!turn.stagedCount && (
              <Pill tone="statusWarning">{t("stats.staged", { count: turn.stagedCount })}</Pill>
            )}
          </Row>
          {!path && <Summary stats={turn} />}
        </Row>
        <Row spread>
          <Label small tone="foregroundMuted">
            {t.local(turn.platform)} · {t("history.session", { id: shortSession })} ·{" "}
            {t("history.turn", { id: shortId(turn.turn) })}
          </Label>
          <Row gap={4}>
            <Action primary icon="Scan" onPress={() => open({ turnId: turn.id })}>
              {t("history.turnOpen")}
            </Action>
            {openSteps && (
              <Action icon="ListTree" quiet onPress={() => openSteps(turn.id)}>
                {t("steps.view")}
              </Action>
            )}
            <Action quiet onPress={() => open(session)}>
              {t("history.sessionDiff")}
            </Action>
            <Action quiet icon={expanded ? "ChevronUp" : "ChevronDown"} onPress={() => toggle(!expanded)}>
              {expanded ? t("common.collapse") : t("history.details")}
            </Action>
          </Row>
        </Row>
        {path && <FileVersion {...{ turn, path, preview, open }} />}
        {expanded && (
          <Card>
            <Label bold>{t("history.attribution")}</Label>
            <Label small>
              {t("history.agent", { id: turn.agent })}
              {turn.parent ? " · " + t("history.parent", { id: turn.parent }) : ""}
            </Label>
            <Label small>{t("history.session", { id: turn.session })}</Label>
            <Label small>{t("history.turn", { id: turn.turn })}</Label>
            <Row>
              <Action onPress={() => open({ ...session, until: turn.id })}>{t("history.through")}</Action>
              <Action onPress={() => open(agent)}>{t("history.agentDiff")}</Action>
              <Action quiet onPress={() => filter(session)}>
                {t("history.sameSession")}
              </Action>
              <Action quiet onPress={() => filter(agent)}>
                {t("history.sameAgent")}
              </Action>
              <Action quiet onPress={() => filter({ backend: turn.backend })}>
                {t("history.sameProvider")}
              </Action>
            </Row>
            <Row>
              <Action onPress={() => snapshot(turn.before)}>{t("snapshots.beforeState")}</Action>
              {turn.after && points(turn.after)}
            </Row>
            {!path && (
              <View style={{ gap: 7, borderTopWidth: 1, borderColor: colors.border, paddingTop: 10 }}>
                <Label bold>{t("versions.entire")}</Label>
                <Label small tone="statusWarning">
                  {t("versions.warning")}
                </Label>
                <Row>
                  <Action
                    danger
                    onPress={() =>
                      preview({
                        action: "restore",
                        checkpoint: turn.before,
                        origin: { turn: turn.turn, side: "before" },
                      })
                    }
                  >
                    {t("versions.wholeBefore")}
                  </Action>
                  {turn.after && (
                    <Action
                      danger
                      onPress={() =>
                        preview({
                          action: "restore",
                          checkpoint: turn.after!,
                          origin: { turn: turn.turn, side: "after" },
                        })
                      }
                    >
                      {t("versions.wholeAfter")}
                    </Action>
                  )}
                </Row>
              </View>
            )}
          </Card>
        )}
      </View>
    </View>
  );
}

const pageSize = 25;
export type FileReceipt = Extract<Intent, { action: "restoreFile" }> & { operation: string };

function ContinueHistory({
  receipt,
  turns,
  preview,
}: {
  receipt: FileReceipt;
  turns: Turn[];
  preview: Props["preview"];
}) {
  const t = useCopy();
  const index = turns.findIndex((row) => row.id === receipt.turnId);
  const next =
    index < 0
      ? undefined
      : turns.slice(index + 1).find((row) => row.fileVersions?.some((v) => v.layer === receipt.layer));
  const endpoint = next?.fileVersions?.find((v) => v.layer === receipt.layer);
  return (
    <Card>
      <Label tone="statusSuccess">
        {t("versions.restored", {
          turn: shortId(receipt.turn),
          side: t.local(receipt.side),
          layer: t.local(receipt.layer),
        })}
      </Label>
      <Row>
        {next && endpoint && (
          <Action
            icon="History"
            onPress={() =>
              preview({
                action: "restoreFile",
                path: receipt.path,
                turnId: next.id,
                turn: next.turn,
                side: receipt.side,
                layer: receipt.layer,
                missing: (receipt.side === "before" ? endpoint.beforePath : endpoint.afterPath) === null,
              })
            }
          >
            {t("versions.older", { turn: shortId(next.turn), side: t.local(receipt.side) })}
          </Action>
        )}
        <Action icon="Redo2" onPress={() => preview({ action: "redo", operation: receipt.operation })}>
          {t("history.redo")}
        </Action>
      </Row>
    </Card>
  );
}

type HistoryProps = Props & {
  receipt?: FileReceipt;
  openSteps?: (id: string) => void;
  section: List;
  filters: Filters;
  filter: (f: Filters) => void;
  offset: number;
  setOffset: (v: number) => void;
  open: Open;
  snapshot: (id: string) => void;
  pins: string[];
  setPins: (next: string[]) => void;
};
export function HistoryList({
  receipt,
  scope,
  openSteps,
  section,
  filters,
  filter,
  offset,
  setOffset,
  preview,
  open,
  snapshot,
  pins,
  setPins,
}: HistoryProps) {
  const { colors } = useTheme();
  const t = useCopy();
  const stamp = (time: number) => t.date(time) + " · " + clock(time);
  const [label, setLabel] = useState("");
  const [search, setSearch] = useState(filters.path ?? "");
  const [backend, setBackend] = useState(filters.backend ?? "");
  const [searching, toggle] = useState(false);
  const save = useCommand<{ id: string }>(
    scope,
    () => {
      setLabel("");
      setOffset(0);
    },
    true,
  );
  const data = useRead<History>(
    scope,
    {
      op: "history",
      limit: pageSize,
      offset,
      ...(section === "history" ? filters : {}),
      ...(section === "history" && filters.path ? { followRenames: true } : {}),
    },
    true,
    offset ? undefined : 10000,
  );
  const rows = data.data;
  const count =
    section === "history"
      ? rows?.turns.length
      : section === "checkpoints"
        ? rows?.checkpoints.length
        : rows?.operations.length;
  const pages = !!offset || count === pageSize;
  const criteria = [
    filters.platform && t.local(filters.platform),
    filters.backend && t.local(filters.backend),
    filters.agent && t("history.agent", { id: shortId(filters.agent) }),
    filters.session && t("history.session", { id: shortId(filters.session) }),
    filters.path,
  ]
    .filter(Boolean)
    .join(" · ");
  function applyFilter() {
    filter({ ...filters, path: search, backend: backend.trim() });
    toggle(false);
  }
  function points(id: string) {
    return (
      <>
        <Action icon="Files" onPress={() => snapshot(id)}>
          {t("snapshots.fileState")}
        </Action>
        <Action primary={pins[0] === id} onPress={() => setPins([id, pins[1] ?? ""])}>
          {t("snapshots.setA")}
        </Action>
        <Action primary={pins[1] === id} onPress={() => setPins([pins[0] ?? "", id])}>
          {t("snapshots.setB")}
        </Action>
      </>
    );
  }
  return (
    <>
      <Row spread>
        <Row>
          <Label title>
            {section === "history"
              ? t(filters.path ? "versions.title" : "history.changeHistory")
              : section === "checkpoints"
                ? t("tabs.checkpoints")
                : t("history.actionsHeading")}
          </Label>
          {section === "history" && !!criteria && <Pill>{criteria}</Pill>}
        </Row>
        <Row gap={4}>
          {section === "history" && (
            <>
              {!!criteria && (
                <Action
                  quiet
                  onPress={() => {
                    filter({});
                    setSearch("");
                    setBackend("");
                  }}
                >
                  {t("history.all")}
                </Action>
              )}
              <Action icon="ListFilter" selected={searching} onPress={() => toggle(!searching)}>
                {t("history.filter")}
              </Action>
            </>
          )}
          <Action quiet icon="RefreshCw" disabled={data.isFetching} onPress={() => void data.refetch()}>
            {t("common.refresh")}
          </Action>
        </Row>
      </Row>
      {section === "history" && filters.path && (
        <Label small tone="foregroundMuted">
          {t("versions.hint")}
        </Label>
      )}
      {section === "history" && receipt && receipt.path === filters.path && rows && (
        <ContinueHistory receipt={receipt} turns={rows.turns} preview={preview} />
      )}
      {section === "history" && searching && (
        <Row>
          <Field
            value={backend}
            set={setBackend}
            placeholder={t("history.backendId")}
            onSubmit={applyFilter}
          />
          <Field value={search} set={setSearch} placeholder={t("history.filePath")} onSubmit={applyFilter} />
          <Action primary onPress={applyFilter}>
            {t("history.filterApply")}
          </Action>
        </Row>
      )}
      {section === "checkpoints" && (
        <>
          <Row>
            <Field value={label} set={setLabel} placeholder={t("snapshots.checkpointName")} />
            <Action
              icon="Plus"
              primary
              disabled={save.isPending}
              onPress={() => save.mutate({ op: "checkpoint", label })}
            >
              {t("snapshots.saveCheckpoint")}
            </Action>
          </Row>
          {save.error && <Alert danger>{save.error.message}</Alert>}
          {save.data && (
            <Label tone="statusSuccess">{t("snapshots.saved", { id: shortId(save.data.id) })}</Label>
          )}
        </>
      )}
      {(pins[0] || pins[1]) && (
        <Card>
          <Row spread>
            <Row>
              <Icon name="GitCompareArrows" size={16} color={colors.foregroundMuted} />
              <Label>
                {t("snapshots.selection", {
                  a: pins[0] ? shortId(pins[0]) : t("common.select"),
                  b: pins[1] ? shortId(pins[1]) : t("common.select"),
                })}
              </Label>
            </Row>
            <Row>
              <Action
                primary
                disabled={!pins[0] || !pins[1]}
                onPress={() => open({ from: pins[0], to: pins[1] })}
              >
                {t("snapshots.compare")}
              </Action>
              <Action quiet onPress={() => setPins([])}>
                {t("common.clear")}
              </Action>
            </Row>
          </Row>
        </Card>
      )}
      {data.isPending && <Label>{t("history.loadingHistory")}</Label>}
      {data.error && <Alert danger>{data.error.message}</Alert>}
      <Warnings items={rows?.warnings} />
      {count === 0 && (
        <Card>
          <Label tone="foregroundMuted">
            {section === "operations"
              ? t("history.noActions")
              : criteria && section === "history"
                ? t("history.noResults")
                : section === "checkpoints"
                  ? t("history.noSnapshots")
                  : t("history.noHistory")}
          </Label>
        </Card>
      )}
      {section === "history" && rows && (
        <View>
          {rows.turns.map((turn, i) => (
            <View key={turn.id}>
              {(!i || t.date(rows.turns[i - 1].started) !== t.date(turn.started)) && (
                <Label small bold tone="foregroundMuted" style={{ paddingTop: 8, paddingBottom: 4 }}>
                  {t.date(turn.started)}
                </Label>
              )}
              <TimelineRow
                path={filters.path}
                {...{ turn, open, openSteps, filter, snapshot, points, preview }}
              />
            </View>
          ))}
        </View>
      )}
      {section === "checkpoints" &&
        rows?.checkpoints.map((c) => (
          <View
            key={c.id}
            style={{ paddingVertical: 10, borderColor: colors.border, borderBottomWidth: 1, gap: 7 }}
          >
            <Row spread>
              <Row>
                <Pill>{t.local(c.kind)}</Pill>
                <Label bold>{c.kind === "manual" && c.label ? c.label : shortId(c.id)}</Label>
                <Label small tone="foregroundMuted">
                  {stamp(c.time)}
                </Label>
              </Row>
              <Row gap={5}>
                {points(c.id)}
                <Action
                  quiet
                  icon="RotateCcw"
                  onPress={() => preview({ action: "restore", checkpoint: c.id })}
                >
                  {t("history.restore")}
                </Action>
              </Row>
            </Row>
          </View>
        ))}
      {section === "operations" &&
        rows?.operations.map((o) => (
          <Card key={o.id}>
            <Row spread>
              <Row>
                <Pill tone={tone(o.state)}>{t.local(o.state)}</Pill>
                <Label bold>{t.local(o.action)}</Label>
                <Label tone="foregroundMuted">{stamp(o.time)}</Label>
              </Row>
              <Action
                icon="Redo2"
                disabled={o.state === "recovered"}
                onPress={() => preview({ action: "redo", operation: o.id, pending: o.state === "pending" })}
              >
                {o.state === "pending" ? t("history.recover") : t("history.redo")}
              </Action>
            </Row>
            <Label small tone="foregroundMuted" style={{ fontFamily: mono }}>
              {t("history.identifier", { id: shortId(o.id) })}
            </Label>
          </Card>
        ))}
      {pages && (
        <Row>
          <Action disabled={!offset} onPress={() => setOffset(offset - pageSize)}>
            {t("common.prevPage")}
          </Action>
          <Label tone="foregroundMuted">{t("common.page", { count: 1 + offset / pageSize })}</Label>
          <Action disabled={count !== pageSize} onPress={() => setOffset(offset + pageSize)}>
            {t("common.nextPage")}
          </Action>
        </Row>
      )}
    </>
  );
}
