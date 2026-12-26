import { StepMode, useCopy } from "./text";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View, type ViewStyle } from "react-native";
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
  shortId,
  useFileSelection,
  useTheme,
  tone,
} from "./view";
import { type Intent, type Scope, type Target, useCommand, useRead } from "./rpc";

type ReviewProps = { scope: Scope; preview: (action: Intent) => void };
type Preview = Diff<Detail> & {
  token?: string;
  selectedPaths?: string[];
  resolvedPath?: string;
  versionPath?: string | null;
  conflicts: { path: string; reason: string }[];
  untrackedDeletes: string[];
};

// 旧服务可能忽略文件列表，必须核对预览范围。
function matchesSelection(intent: Intent, plan: Preview) {
  if (intent.action === "redo") return true;
  const batch = "paths" in intent;
  const requested = batch
    ? intent.paths
    : [intent.action === "restoreFile" ? plan.resolvedPath ?? intent.path : intent.path];
  const paths = new Set(requested);
  if (
    batch &&
    (!plan.selectedPaths ||
      plan.selectedPaths.length !== paths.size ||
      !plan.selectedPaths.every((path) => paths.has(path)))
  ) return false;
  if (plan.count > paths.size || plan.files.length > paths.size) return false;
  return plan.files.every((file) =>
    paths.has(file.path) || (file.oldPath && paths.has(file.oldPath)),
  );
}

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
        flex: 1,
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
          <Label small tone={tone(file.status)}>
            {t.local(file.status)}
          </Label>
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
  checkbox,
  listFilter,
  children,
}: {
  files: FileChange[];
  selected?: FileChange;
  onSelect: (file: FileChange) => void;
  checkbox?: (path: string) => ReactNode;
  listFilter?: [string, (value: string) => void];
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const { width, height } = useContext(Viewport);
  const t = useCopy();
  const localFilter = useState("");
  const [filter, setFilter] = listFilter ?? localFilter;
  const [limit, setLimit] = useState(40);
  const [toggle, change] = useState(false);
  const rows = files.length <= 7
    ? files
    : files.filter((f) => f.path.includes(filter) || f.oldPath?.includes(filter));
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
              <View key={f.path} style={{ flexDirection: "row" }}>
                {checkbox?.(f.path)}
                <FileRow file={f} selected={selected === f} onSelect={() => onSelect(f)} />
              </View>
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

function canUndo(file: FileChange) {
  return !file.warning && file.status !== "conflict" &&
    !["other", "external", "user", "conflict"].includes(file.source);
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
  const [filePath, setFile] = useState("");
  const listFilter = useState("");
  const fileOnly = !!initialPath && "turnId" in target;
  const result = useRead<Diff>(scope, {
    op: "diff",
    target,
    ...(fileOnly ? { path: initialPath } : {}),
  });
  const data = result.data;
  const selection = useFileSelection(data?.files ?? [], canUndo);
  const files = selection.files;
  const stats = selection.reading
    ? files.reduce((sum, f) => ({
        count: sum.count + 1, additions: sum.additions + f.additions, deletions: sum.deletions + f.deletions,
      }), { count: 0, additions: 0, deletions: 0 })
    : data;
  const selected =
    files.find((f) => f.path === filePath) ??
    files.find((f) => initialPath && (f.path === initialPath || f.oldPath === initialPath)) ??
    (initialPath && !selection.reading ? undefined : files[0]);
  const file = useRead<Diff<Detail>>(scope, { op: "diff", target, path: selected?.path }, !!selected);
  const detail = file.data?.files.find((f) => f.path === selected?.path);
  return (
    <>
      <Row spread>
        <Row gap={12}>
          {back && !selection.reading && (
            <Action quiet icon="ArrowLeft" onPress={back}>
              {t("common.back")}
            </Action>
          )}
          <Label title>{title}</Label>
          {stats && <Summary stats={stats} />}
        </Row>
        <Action
          quiet
          icon="RefreshCw"
          disabled={result.isFetching}
          onPress={() => {
            void result.refetch();
            if (selected && !fileOnly) void file.refetch();
          }}
        >
          {t("common.refresh")}
        </Action>
      </Row>
      {result.isPending && <Label>{t("review.calculating")}</Label>}
      {result.error && <Alert danger>{result.error.message}</Alert>}
      {data && (
        <>
          <Warnings items={data.warnings} />
          {selection.actions("undo")}
          {files.length === 0 ? (
            <Card>
              <Label tone="foregroundMuted">{t("review.noChanges")}</Label>
            </Card>
          ) : (
            <FileBrowser
              key={selection.reading ? "preview" : "list"}
              listFilter={selection.reading ? undefined : listFilter}
              files={files}
              selected={selected}
              onSelect={(f) => setFile(f.path)}
              checkbox={!selection.reading && files.length > 1 ? selection.checkbox : undefined}
            >
              {!selected && initialPath && <Alert>{t("steps.noArtifactDiff", { path: initialPath })}</Alert>}
              {selected && file.isPending && <Label style={{ padding: 16 }}>{t("review.loadingFile")}</Label>}
              {file.error && <Alert danger>{file.error.message}</Alert>}
              {file.isSuccess && !detail && <Label style={{ padding: 16 }}>{t("review.changed")}</Label>}
              {selected && detail && (
                <FileViewer
                  key={detail.path}
                  file={detail}
                  history={selection.reading ? undefined : () => history(selected.path)}
                  undo={
                    selection.active || !canUndo(detail) || !canUndo(selected)
                      ? undefined
                      : (hunk) => preview({ action: "revert", target, path: selected.path, hunk })
                  }
                />
              )}
            </FileBrowser>
          )}
          {selection.writePreview(
            "undo",
            (paths) => preview({ action: "revert", target, paths }),
            !!detail && canUndo(detail) && !result.error && !file.error,
          )}
        </>
      )}
    </>
  );
}

export function ReviewStack({
  scope,
  intent,
  close,
  applied,
  content,
  children,
}: {
  scope: Scope;
  intent?: Intent;
  close: () => void;
  applied: (intent: Intent, n: number, operation: string) => void;
  content: ViewStyle;
  children: ReactNode;
}) {
  const inactive = useContext(StepMode);
  return (
    <>
      {intent && (
        <ScrollView contentContainerStyle={content}>
          <Confirm
            scope={scope}
            intent={intent}
            close={close}
            applied={(n, operation) => {
              close();
              applied(intent, n, operation);
            }}
          />
        </ScrollView>
      )}
      <StepMode.Provider value={inactive || !!intent}>
        <ScrollView
          style={{ display: intent ? "none" : "flex" }}
          accessibilityElementsHidden={!!intent}
          importantForAccessibility={intent ? "no-hide-descendants" : "auto"}
          contentContainerStyle={content}
        >
          {children}
        </ScrollView>
      </StepMode.Provider>
    </>
  );
}

function Confirm({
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
  const [second, setSecond] = useState(false);
  const [filePath, setFile] = useState("");
  const [plan, setPlan] = useState<Preview>();
  const request =
    intent.action === "restoreFile"
      ? {
          action: intent.action,
          turnId: intent.turnId,
          side: intent.side,
          path: intent.path,
        }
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
  function refresh() {
    setPlan(undefined);
    setSecond(false);
    write.reset();
    prepare.mutate({ op: "preview", ...request });
  }
  const { mutate } = prepare;
  useEffect(() => {
    mutate({ op: "preview", ...request });
  }, [mutate, intent]);
  const current = plan?.files.find((file) => file.path === filePath) ?? plan?.files[0];
  const matches = !!plan && matchesSelection(intent, plan);
  function accept(p: Preview) {
    if (!matches || !p.token || p.conflicts.length || (!current && !pending)) return;
    if (p.untrackedDeletes.length && !second) {
      setSecond(true);
      return;
    }
    write.mutate({
      op: "apply",
      token: p.token,
      confirm: true,
      confirmUntracked: second || undefined,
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
            {intent.action === "restoreFile" || intent.action === "restore" || pending
                ? t("preview.restore")
                : intent.action === "redo"
                  ? t("preview.redo")
                  : t("preview.undo")}
          </Label>
        </Row>
        <Action icon="RefreshCw" disabled={write.isPending || prepare.isPending} onPress={refresh}>
          {t("preview.refresh")}
        </Action>
      </Row>
      {intent.action === "restoreFile" && (
        <>
          <Label bold>
            {t("versions.filePreview", {
              position: t.local(intent.side),
              path: plan?.resolvedPath ?? intent.path,
            })}
          </Label>
          <Label small tone="foregroundMuted">
            {t("history.turn", { id: shortId(intent.turn) })}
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
      {prepare.isPending && <Label>{t("preview.preparing")}</Label>}
      {prepare.error && <Alert danger>{prepare.error.message}</Alert>}
      {plan && !matches && <Alert danger>{t("selection.mismatch")}</Alert>}
      {plan && matches && (
        <>
          <Summary stats={plan} />
          {current && <Label small tone="foregroundMuted">{t("preview.direction")}</Label>}
          <Warnings items={plan.warnings} />
          {plan.conflicts.length > 0 && (
            <Card>
              <Alert danger>{t("preview.blocked")}</Alert>
              {plan.conflicts.map((c, i) => (
                <Label key={i}>
                  {c.path} · {c.reason}
                </Label>
              ))}
            </Card>
          )}
          {current && (
            <FileBrowser files={plan.files} selected={current} onSelect={(f) => setFile(f.path)}>
              <FileViewer key={current.path} file={current} />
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
          {plan.token && (current || pending) && !plan.conflicts.length && (
            <Row spread>
              <Action
                primary={!second}
                danger={second}
                disabled={write.isPending || write.isError}
                onPress={() => accept(plan)}
              >
                {write.isPending
                  ? t("preview.applying")
                  : second
                    ? t("preview.confirmDelete")
                    : intent.action === "revert"
                      ? t("preview.confirmUndo")
                      : intent.action === "redo" && !pending
                        ? t("preview.confirmRedo")
                        : t("preview.confirmRestore")}
              </Action>
            </Row>
          )}
        </>
      )}
    </>
  );
}
