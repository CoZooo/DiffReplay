import { useCopy } from "./text";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type Detail, type FileChange, type Diff, FileViewer } from "./code";
import {
  Action,
  Alert,
  Card,
  Field,
  Label,
  Row,
  Summary,
  Warnings,
  Viewport,
  blend,
  useTheme,
  tone,
} from "./view";
import { type Intent, type Scope, type Target, useCommand, useRead } from "./rpc";

type ReviewProps = { scope: Scope; preview: (action: Intent) => void };
type Preview = Diff<Detail> & {
  token: string;
  resolvedPath?: string;
  versionPath?: string | null;
  conflicts: { path: string; reason: string }[];
  untrackedDeletes: string[];
  indexWrites?: string[];
};
const keyOf = (f: FileChange) => JSON.stringify([f.layer, f.path]);
const icons: Record<string, string> = {
  added: "FilePlus2",
  modified: "FilePenLine",
  deleted: "FileMinus2",
  renamed: "FileSymlink",
  conflict: "FileWarning",
  mode: "FileCog",
};

function FileRow({
  file,
  selected,
  onSelect,
}: {
  file: FileChange;
  selected: boolean;
  onSelect: () => void;
}) {
  const { colors } = useTheme();
  const [hover, setHover] = useState(false);
  const t = useCopy();
  const cut = file.path.lastIndexOf("/");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={file.path}
      accessibilityState={{ selected }}
      onPress={onSelect}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        paddingHorizontal: 11,
        paddingVertical: 10,
        flexDirection: "row",
        gap: 8,
        alignItems: "flex-start",
        backgroundColor: selected
          ? blend(colors.surface1, colors.accent, 0.22)
          : hover
            ? colors.surface2
            : colors.surface1,
        borderLeftWidth: 3,
        borderLeftColor: selected ? colors.statusSuccess : colors.surface1,
      }}
    >
      <View style={{ paddingTop: 3 }}>
        <Icon name={icons[file.status] ?? "File"} size={15} color={colors[tone(file.status)]} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Label bold={selected} lines={1}>
          {file.path.slice(cut + 1)}
        </Label>
        {cut > 0 && (
          <Label small lines={1} tone="foregroundMuted">
            {file.path.slice(0, cut)}
          </Label>
        )}
        <Row spread gap={3}>
          <Row gap={5}>
            <Label small tone={tone(file.status)}>
              {t.local(file.status)}
            </Label>
            {file.layer && (
              <Label small tone={file.layer === "staged" ? "statusWarning" : "foregroundMuted"}>
                {t.local(file.layer)}
              </Label>
            )}
          </Row>
          {file.binary ? (
            <Label small tone="foregroundMuted">
              {t("review.changedBinary")}
            </Label>
          ) : (
            <Summary short stats={file} />
          )}
        </Row>
      </View>
    </Pressable>
  );
}

function FileBrowser({
  files,
  selected,
  onSelect,
  children,
}: {
  files: FileChange[];
  selected?: FileChange;
  onSelect: (file: FileChange) => void;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const { width, height } = useContext(Viewport);
  const t = useCopy();
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(40);
  const [toggle, change] = useState(false);
  const rows = files.filter((f) => f.path.includes(filter) || f.oldPath?.includes(filter));
  const wide = width >= 790;
  const list = (
    <>
      <View
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Row spread>
          <Label bold>{t("review.changedFiles", { count: files.length })}</Label>
          <Action
            quiet
            icon={toggle ? "PanelLeftOpen" : wide ? "PanelLeftClose" : "ChevronUp"}
            onPress={() => change(!toggle)}
          >
            {toggle ? t("common.expand") : t("common.collapse")}
          </Action>
        </Row>
      </View>
      {!toggle && (
        <>
          {files.length > 7 && (
            <View style={{ padding: 9 }}>
              <Field value={filter} set={setFilter} placeholder={t("common.findFile")} />
            </View>
          )}
          <ScrollView nestedScrollEnabled style={{ maxHeight: wide ? Math.max(300, height - 260) : 225 }}>
            {rows.slice(0, limit).map((f) => (
              <FileRow key={keyOf(f)} file={f} selected={selected === f} onSelect={() => onSelect(f)} />
            ))}
            {!rows.length && (
              <Label tone="foregroundMuted" style={{ padding: 10 }}>
                {t("review.noFiles")}
              </Label>
            )}
            {rows.length > limit && (
              <Action onPress={() => setLimit(limit + 40)}>
                {t("review.showMore", { count: rows.length - limit })}
              </Action>
            )}
          </ScrollView>
        </>
      )}
    </>
  );
  return (
    <View
      style={{
        borderWidth: 1,
        borderRadius: 9,
        overflow: "hidden",
        borderColor: colors.border,
        backgroundColor: colors.surface0,
      }}
    >
      {wide && toggle && (
        <Row>
          <Action icon="PanelLeftOpen" quiet onPress={() => change(false)}>
            {t("review.showFiles")}
          </Action>
        </Row>
      )}
      <View
        style={{
          flexDirection: wide ? "row" : "column",
          minHeight: wide ? Math.min(510, Math.max(310, height - 260)) : undefined,
        }}
      >
        {(!toggle || !wide) && (
          <View
            style={{
              width: wide ? Math.min(270, Math.round(width * 0.225)) : undefined,
              backgroundColor: colors.surface1,
              borderRightWidth: wide ? 1 : 0,
              borderBottomWidth: wide ? 0 : 1,
              borderColor: colors.border,
            }}
          >
            {list}
          </View>
        )}
        <View style={{ minWidth: 0, flex: wide ? 1 : undefined }}>{children}</View>
      </View>
    </View>
  );
}

export function Review({
  scope,
  target,
  preview,
  history,
  title,
  initialPath,
  back,
}: ReviewProps & {
  target: Target;
  history: (path: string) => void;
  title: string;
  initialPath?: string;
  back?: () => void;
}) {
  const t = useCopy();
  const [fileKey, setFile] = useState("");
  const fileOnly = !!(initialPath && "turnId" in target && target.layer);
  const result = useRead<Diff>(scope, {
    op: "diff",
    target,
    ...(fileOnly ? { path: initialPath, layer: target.layer } : {}),
  });
  const data = result.data;
  const selected =
    data?.files.find((f) => keyOf(f) === fileKey) ??
    data?.files.find((f) => initialPath && (f.path === initialPath || f.oldPath === initialPath)) ??
    (initialPath ? undefined : data?.files[0]);
  const workspace = "workspace" in target;
  // The same path can appear both as an index change and a disk change.
  const layer = selected?.layer ?? "worktree";
  const file = useRead<Diff<Detail>>(scope, { op: "diff", target, path: selected?.path, layer }, !!selected);
  const detail = file.data?.files[0];
  const anyStaged = data?.files.some((f) => f.layer === "staged");
  const anyDisk = data?.files.some((f) => f.layer !== "staged");
  return (
    <>
      <Row spread>
        <Row gap={12}>
          {back && (
            <Action quiet icon="ArrowLeft" onPress={back}>
              {t("common.back")}
            </Action>
          )}
          <Label title>{title}</Label>
          {data && <Summary stats={data} />}
        </Row>
        <Row gap={6}>
          <Action
            quiet
            icon="RefreshCw"
            disabled={result.isFetching}
            onPress={() => {
              void result.refetch();
              if (selected) void file.refetch();
            }}
          >
            {t("common.refresh")}
          </Action>
          {workspace && anyStaged && (
            <Action
              icon="Undo2"
              onPress={() => preview({ action: "revert", target: { ...target, layer: "staged" } })}
            >
              {t("review.unstage")}
            </Action>
          )}
          {!fileOnly && (anyDisk || (!workspace && anyStaged)) && (
            <Action icon="Undo2" onPress={() => preview({ action: "revert", target })}>
              {workspace
                ? t("review.revertDisk")
                : "stepId" in target
                  ? t("steps.undo")
                  : "turnId" in target
                    ? t("review.revertTurn")
                    : t("review.revertRange")}
            </Action>
          )}
        </Row>
      </Row>
      {result.isPending && <Label>{t("review.calculating")}</Label>}
      {result.error && <Alert danger>{result.error.message}</Alert>}
      {data && (
        <>
          <Warnings items={data.warnings} />
          {data.files.length === 0 ? (
            <Card>
              <Label tone="foregroundMuted">{t("review.noChanges")}</Label>
            </Card>
          ) : (
            <FileBrowser files={data.files} selected={selected} onSelect={(f) => setFile(keyOf(f))}>
              {!selected && initialPath && <Alert>{t("steps.noArtifactDiff", { path: initialPath })}</Alert>}
              {selected && file.isPending && <Label style={{ padding: 16 }}>{t("review.loadingFile")}</Label>}
              {file.error && <Alert danger>{file.error.message}</Alert>}
              {file.isSuccess && !detail && <Label style={{ padding: 16 }}>{t("review.changed")}</Label>}
              {selected && detail && (
                <FileViewer
                  key={keyOf(detail)}
                  file={detail}
                  history={() => history(selected.path)}
                  undo={(hunk) =>
                    preview({ action: "revert", target: { ...target, layer }, path: selected.path, hunk })
                  }
                />
              )}
            </FileBrowser>
          )}
        </>
      )}
    </>
  );
}

export function Confirm({
  scope,
  intent,
  close,
  applied,
}: {
  scope: Scope;
  intent: Intent;
  close: () => void;
  applied: (n: number, operation: string) => void;
}) {
  const t = useCopy();
  const [file, setFile] = useState("");
  const [skip, setSkip] = useState<string[]>([]);
  const [second, setSecond] = useState(false);
  const [plan, setPlan] = useState<Preview>();
  const request =
    intent.action === "restoreFile"
      ? {
          action: intent.action,
          turnId: intent.turnId,
          side: intent.side,
          path: intent.path,
          layer: intent.layer,
        }
      : intent.action === "restore"
        ? { action: intent.action, checkpoint: intent.checkpoint, path: intent.path, layer: intent.layer }
        : intent.action === "redo"
          ? { action: intent.action, operation: intent.operation }
          : intent;
  const pending = intent.action === "redo" && intent.pending;
  const prepare = useCommand<Preview>(scope, setPlan);
  const write = useCommand<{ count: number; operation: string }>(
    scope,
    (result) => applied(result.count, result.operation),
    true,
  );
  function refresh(paths: string[]) {
    setPlan(undefined);
    setSkip(paths);
    setSecond(false);
    write.reset();
    prepare.mutate({ op: "preview", ...request, skip: paths });
  }
  const { mutate } = prepare;
  useEffect(() => {
    mutate({ op: "preview", ...request });
  }, [mutate, intent]);
  const current = plan?.files.find((f) => keyOf(f) === file) ?? plan?.files[0];
  const writesIndex = !!plan?.indexWrites?.length;
  function accept(p: Preview) {
    if (p.untrackedDeletes.length && !second) {
      setSecond(true);
      return;
    }
    write.mutate({
      op: "apply",
      token: p.token,
      confirm: true,
      confirmUntracked: second || undefined,
      confirmIndex: writesIndex || undefined,
    });
  }
  return (
    <>
      <Row spread>
        <Row>
          <Action quiet icon="ArrowLeft" disabled={write.isPending} onPress={close}>
            {t("common.cancel")}
          </Action>
          <Label title>
            {intent.action === "restoreFile"
              ? t("snapshots.restoreFile")
              : intent.action === "restore"
                ? t("preview.restore")
                : intent.action === "redo"
                  ? t("preview.redo")
                  : t("preview.undo")}
          </Label>
        </Row>
        <Action
          icon="RefreshCw"
          disabled={write.isPending || prepare.isPending}
          onPress={() => refresh(skip)}
        >
          {t("preview.refresh")}
        </Action>
      </Row>
      <Label tone="foregroundMuted">{t("preview.hint")}</Label>
      {intent.action === "restoreFile" && (
        <>
          <Label bold>
            {t("versions.filePreview", {
              position: t.local(intent.side),
              layer: t.local(intent.layer),
              path: plan?.resolvedPath ?? intent.path,
            })}
          </Label>
          <Label small tone="foregroundMuted">
            {t("history.turn", { id: intent.turn })}
          </Label>
          {plan?.versionPath && plan.resolvedPath && plan.versionPath !== plan.resolvedPath && (
            <Label small tone="foregroundMuted">
              {t("versions.change", { before: plan.versionPath, after: plan.resolvedPath })}
            </Label>
          )}
          {(plan?.versionPath === null || (plan?.versionPath === undefined && intent.missing)) && (
            <Alert danger>{t("versions.delete")}</Alert>
          )}
        </>
      )}
      {intent.action === "restore" && intent.origin && (
        <>
          <Label bold>
            {t("versions.fullPreview", { position: t.local(intent.origin.side), id: intent.origin.turn })}
          </Label>
          <Alert>{t("versions.warning")}</Alert>
        </>
      )}
      {skip.length > 0 && <Label tone="statusWarning">{t("preview.skipped", { paths: t.join(skip) })}</Label>}
      {prepare.isPending && <Label>{t("preview.preparing")}</Label>}
      {prepare.error && <Alert danger>{prepare.error.message}</Alert>}
      {plan && (
        <>
          <Summary stats={plan} />
          <Warnings items={plan.warnings} />
          {plan.conflicts.length > 0 && (
            <Card>
              <Alert danger>{t("preview.blocked")}</Alert>
              {plan.conflicts.map((c, i) => (
                <Label key={i}>
                  {c.path} · {c.reason}
                </Label>
              ))}
              {!pending && (
                <Row>
                  <Action onPress={() => refresh([...skip, ...plan.conflicts.map((c) => c.path)])}>
                    {t("preview.skip")}
                  </Action>
                </Row>
              )}
            </Card>
          )}
          {writesIndex && (
            <Alert>{t("preview.indexWarning", { paths: t.join(plan.indexWrites ?? []) })}</Alert>
          )}
          {!!current && (
            <FileBrowser files={plan.files} selected={current} onSelect={(f) => setFile(keyOf(f))}>
              <FileViewer key={keyOf(current)} file={current} />
            </FileBrowser>
          )}
          {plan.untrackedDeletes.length > 0 && (
            <Alert danger>
              {t(second ? "preview.deleteAgain" : "preview.deleteWarning", {
                paths: t.join(plan.untrackedDeletes),
              })}
            </Alert>
          )}
          {write.error && <Alert danger>{write.error.message}</Alert>}
          {!pending && !plan.files.length && !plan.conflicts.length && (
            <Label>{t("versions.noChanges")}</Label>
          )}
          {pending && !plan.files.length && !plan.conflicts.length && (
            <Label>{t("preview.alreadyRecovered")}</Label>
          )}
          {(plan.files.length > 0 || pending) && !plan.conflicts.length && (
            <Row spread>
              <Label tone="foregroundMuted">{t("stats.affected", { count: plan.count })}</Label>
              <Action
                primary={!second}
                danger={second}
                disabled={write.isPending || write.isError}
                onPress={() => accept(plan)}
              >
                {write.isPending
                  ? t("preview.applying")
                  : second
                    ? writesIndex
                      ? t("preview.confirmDeleteAndIndex")
                      : t("preview.confirmDelete")
                    : writesIndex
                      ? t("preview.confirmIndex")
                      : t("preview.confirmApply")}
              </Action>
            </Row>
          )}
        </>
      )}
    </>
  );
}
