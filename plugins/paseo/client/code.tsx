import { useCopy } from "./text";
import { useContext, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  Action,
  Label,
  Row,
  useTheme,
  Alert,
  Pill,
  tone,
  bytes,
  mono,
  blend,
  Viewport,
  type Stats,
} from "./view";

export type FileChange = Stats & {
  path: string;
  oldPath?: string;
  layer?: string;
  source: string;
  status: string;
  beforeMode: string | null;
  afterMode: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  beforeSize: number;
  afterSize: number;
  binary: boolean;
  warning?: string;
  large?: boolean;
};
type Hunk = { index: number; header: string; lines: string[] };
export type Detail = FileChange & { before: string | null; after: string | null; hunks: Hunk[] };
export type Diff<T = FileChange> = Stats & { files: T[]; warnings: string[] };

type Line = { text: string; num?: number; mark: string };
type Pair = [Line | undefined, Line | undefined];

// Preserve context, align contiguous replacements as a single block in split view.
function pairs(h: Hunk, split: boolean): Pair[] {
  const span = /^@@ -(\d+),\d+ \+(\d+),\d+/.exec(h.header);
  let a = Number(span?.[1]),
    b = Number(span?.[2]);
  const result: Pair[] = [];
  let removed: Line[] = [],
    added: Line[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) result.push([removed[i], added[i]]);
    removed = [];
    added = [];
  }
  for (const raw of h.lines) {
    const mark = raw[0],
      text = raw.slice(1);
    if (mark === "\\") {
      flush();
      result.push([{ text, mark }, undefined]);
      continue;
    }
    const l = mark === "+" ? undefined : { text, mark, num: a++ };
    const r = mark === "-" ? undefined : { text, mark, num: b++ };
    if (!split) result.push([l, r]);
    else if (mark === "-" && l) removed.push(l);
    else if (mark === "+" && r) added.push(r);
    else {
      flush();
      result.push([l, r]);
    }
  }
  flush();
  return result;
}

const codeToken =
  /(\/\/.*|#.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:class|def|fn|package|func|function|import|export|from|as|if|else|case|while|for|in|type|let|var|const|public|private|new|return|await|async|throw|try|catch|finally|true|false|null|None|self|this|void|int|static|interface|struct|enum|\d+)\b)/g;

function fileLines(input: string | null) {
  if (!input) return [];
  const lines = input.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

// Fill unchanged spans from the stored preimage. Changes still come from
// the same canonical hunks, so the expanded view cannot drift with disk.
function expanded(file: Detail, split: boolean) {
  const before = fileLines(file.before);
  const rows: Pair[] = [];
  let old = 0,
    next = 0;
  function context(until: number) {
    while (old < Math.min(until, before.length)) {
      const text = before[old];
      rows.push([
        { text, num: ++old, mark: " " },
        { text, num: ++next, mark: " " },
      ]);
    }
  }
  for (const h of file.hunks) {
    const match = /^@@ -(\d+),(\d+) \+(\d+),(\d+)/.exec(h.header);
    if (!match) continue;
    context(Number(match[1]) - (Number(match[2]) ? 1 : 0));
    for (const row of pairs(h, split)) rows.push(row);
    old += Number(match[2]);
    next += Number(match[4]);
  }
  context(before.length);
  return rows;
}

function Code({
  left,
  right,
  split,
  full,
  gutter,
}: {
  left?: Line;
  right?: Line;
  split: boolean;
  full?: boolean;
  gutter: number;
}) {
  const { colors, fontSize } = useTheme();
  const line = left ?? right;
  const t = useCopy();
  const changed = line?.mark === "+" || line?.mark === "-";
  const signal = line?.mark === "+" ? colors.statusSuccess : colors.statusDanger;
  const size = Math.max(14, fontSize?.code ?? 14);
  const type = { fontFamily: mono, fontSize: size, lineHeight: Math.round(size * 1.72) };
  const gutterInk = blend(colors.foregroundMuted, colors.foreground, 0.22);
  const backgroundColor = !line
    ? colors.surface1
    : changed
      ? blend(colors.surface0, signal, 0.16)
      : colors.surface0;
  const numbers = split || full ? [line?.num] : [left?.num, right?.num];
  return (
    <View style={{ flex: 1, flexDirection: "row", minWidth: 0, backgroundColor }}>
      <View
        style={{
          flexDirection: "row",
          paddingRight: 6,
          borderRightWidth: 1,
          borderColor: colors.border,
          backgroundColor: changed ? blend(colors.surface0, signal, 0.25) : colors.surface1,
        }}
      >
        {numbers.map((num, i) => (
          <Text
            key={i}
            style={{ ...type, width: gutter, textAlign: "right", fontSize: size - 1, color: gutterInk }}
          >
            {num ?? ""}
          </Text>
        ))}
      </View>
      <Text
        style={{
          ...type,
          width: full ? 10 : 20,
          textAlign: "center",
          fontWeight: "700",
          color: changed ? signal : gutterInk,
        }}
      >
        {line?.mark}
      </Text>
      {line && (
        <Text selectable style={{ ...type, flex: 1, paddingRight: 8, color: colors.foreground }}>
          {line.mark === "\\"
            ? t("code.noNewline")
            : line.text.length > 1800
              ? line.text
              : line.text.split(codeToken).map((token, i) => {
                  if (i % 2 === 0) return token;
                  const ink = /^(\/\/|#)/.test(token)
                    ? gutterInk
                    : blend(
                        /^["']/.test(token) ? colors.statusSuccess : colors.statusWarning,
                        colors.foreground,
                        0.22,
                      );
                  return (
                    <Text key={i} style={{ color: ink }}>
                      {token}
                    </Text>
                  );
                })}
        </Text>
      )}
    </View>
  );
}

const pageSize = 100;
function Lines({ rows, split, full = false }: { rows: Pair[]; split: boolean; full?: boolean }) {
  const { colors, fontSize } = useTheme();
  const t = useCopy();
  const [offset, set] = useState(0);
  const start = offset < rows.length ? offset : 0;
  const visible = rows.slice(start, start + pageSize);
  const maxNum = Math.max(...visible.flatMap(([l, r]) => [l?.num ?? 0, r?.num ?? 0]));
  const gutter =
    Math.round(Math.max(2, String(maxNum).length) * Math.max(fontSize?.code ?? 14, 14) * 0.64) + 9;
  const nav = rows.length > pageSize && (
    <Row>
      <Action quiet disabled={!start} onPress={() => set(start - pageSize)}>
        {t("code.prev")}
      </Action>
      <Label tone="foregroundMuted">
        {start + 1}–{Math.min(start + pageSize, rows.length)} / {rows.length}
      </Label>
      <Action quiet disabled={start + pageSize >= rows.length} onPress={() => set(start + pageSize)}>
        {t("code.next")}
      </Action>
    </Row>
  );
  return (
    <View>
      {nav}
      {split && (
        <View
          style={{
            flexDirection: "row",
            backgroundColor: colors.surface1,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          {[t("code.old"), t("code.new")].map((label, i) => (
            <View
              key={label}
              style={{
                flex: 1,
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderLeftWidth: i,
                borderColor: colors.border,
              }}
            >
              <Label small bold tone={i ? "statusSuccess" : "statusDanger"}>
                {label}
              </Label>
            </View>
          ))}
        </View>
      )}
      {visible.map(([left, right], i) => (
        <View key={i} style={{ flexDirection: "row" }}>
          {split ? (
            <>
              <Code left={left} split gutter={gutter} />
              <View style={{ width: 1, backgroundColor: colors.border }} />
              <Code right={right} split gutter={gutter} />
            </>
          ) : (
            <Code left={left} right={right} split={false} full={full} gutter={gutter} />
          )}
        </View>
      ))}
      {nav}
    </View>
  );
}

export function FullText({ text }: { text: string | null }) {
  const t = useCopy();
  const rows = useMemo<Pair[]>(
    () => fileLines(text).map((s, i) => [{ text: s, mark: " ", num: i + 1 }, undefined]),
    [text],
  );
  if (text === null) return <Label tone="foregroundMuted">{t("code.absent")}</Label>;
  if (!rows.length) return <Label tone="foregroundMuted">{t("code.empty")}</Label>;
  return <Lines rows={rows} split={false} full />;
}

export function FileViewer({
  file,
  undo,
  history,
}: {
  file: Detail;
  undo?: (hunk?: number) => void;
  history?: () => void;
}) {
  const { colors } = useTheme();
  const { width } = useContext(Viewport);
  const t = useCopy();
  const [mode, setMode] = useState("unified");
  const [pos, setPos] = useState(0);
  const [context, showContext] = useState(false);
  const [details, more] = useState(false);
  const split = mode === "split";
  const hunk = file.hunks[pos] ?? file.hunks[0];
  const metadataOnly =
    file.binary || !!file.warning || file.large || (file.before === null && file.after === null);
  const rows = useMemo(
    () => (!hunk ? [] : context ? expanded(file, split) : pairs(hunk, split)),
    [file, hunk, context, split],
  );
  const toolbar = {
    backgroundColor: colors.surface1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderColor: colors.border,
  };
  const layer = t.local(file.layer ?? "worktree");
  return (
    <View style={{ backgroundColor: colors.surface0, gap: 0, flexGrow: 1 }}>
      <View style={{ ...toolbar, gap: 7 }}>
        <Row spread>
          <Row gap={7}>
            <Icon name="FileCode" color={colors.foregroundMuted} size={17} />
            <Label bold>
              {file.oldPath ? file.oldPath + " → " : ""}
              {file.path}
            </Label>
            <Pill tone={tone(file.status)}>{t.local(file.status)}</Pill>
          </Row>
          <Row gap={2}>
            {history && (
              <Action icon="History" quiet onPress={history}>
                {t("code.fileHistory")}
              </Action>
            )}
            {undo && (
              <Action icon="Undo2" quiet onPress={() => undo()}>
                {t("code.revertFile")}
              </Action>
            )}
          </Row>
        </Row>
        <Row spread>
          <Row>
            <Label tone={file.layer === "staged" ? "statusWarning" : "foregroundMuted"} small>
              {layer}
            </Label>
            <Label tone={tone(file.source)} small>
              {t.local(file.source)}
            </Label>
            <Label tone="foregroundMuted" small>
              {bytes(file.beforeSize, t)} → {bytes(file.afterSize, t)}
            </Label>
            {file.beforeMode !== file.afterMode && (
              <Label tone="foregroundMuted" small>
                {file.beforeMode ?? "∅"} → {file.afterMode ?? "∅"}
              </Label>
            )}
          </Row>
          {!metadataOnly && (
            <View
              style={{
                flexDirection: "row",
                gap: 1,
                borderRadius: 7,
                padding: 3,
                backgroundColor: colors.surface2,
              }}
            >
              {(["unified", "split", "original", "updated"] as const).map((m) => (
                <Action key={m} quiet selected={mode === m} onPress={() => setMode(m)}>
                  {t(`code.${m}`)}
                </Action>
              ))}
            </View>
          )}
        </Row>
      </View>
      {metadataOnly ? (
        <View style={{ padding: 16, gap: 12 }}>
          <Row>
            <Icon name="FileDigit" size={21} color={colors.foregroundMuted} />
            <Label title>
              {file.warning ? t("code.metadataOnly") : file.large ? t("code.largeFile") : t("code.binary")}
            </Label>
          </Row>
          {file.warning ? (
            <Alert>{file.warning}</Alert>
          ) : (
            <Label tone="foregroundMuted">{t("code.wholeOnly")}</Label>
          )}
          <Action onPress={() => more(!details)}>
            {details ? t("code.hideDigest") : t("code.showDigest")}
          </Action>
          {details && (
            <>
              <Label small>
                {t("code.old")} {file.beforeHash ?? "∅"}
              </Label>
              <Label small>
                {t("code.new")} {file.afterHash ?? "∅"}
              </Label>
            </>
          )}
        </View>
      ) : mode === "original" || mode === "updated" ? (
        <FullText key={mode} text={mode === "original" ? file.before : file.after} />
      ) : !hunk ? (
        <View style={{ padding: 16 }}>
          <Label tone="foregroundMuted">{t("code.noText")}</Label>
        </View>
      ) : (
        <>
          <View style={{ ...toolbar, paddingVertical: 5, backgroundColor: colors.surface0 }}>
            <Row spread>
              <Row gap={4}>
                {file.hunks.length > 1 && !context && (
                  <>
                    <Action quiet disabled={hunk.index === 0} onPress={() => setPos(hunk.index - 1)}>
                      {t("code.prevHunk")}
                    </Action>
                    <Label small>
                      {hunk.index + 1} / {file.hunks.length}
                    </Label>
                    <Action
                      quiet
                      disabled={hunk.index + 1 === file.hunks.length}
                      onPress={() => setPos(hunk.index + 1)}
                    >
                      {t("code.nextHunk")}
                    </Action>
                  </>
                )}
                {width > 710 && !context && (
                  <Label small tone="foregroundMuted" style={{ fontFamily: mono }}>
                    {hunk.header}
                  </Label>
                )}
                <Action
                  icon={context ? "FoldVertical" : "UnfoldVertical"}
                  quiet
                  onPress={() => showContext(!context)}
                >
                  {context ? t("code.foldContext") : t("code.expandContext")}
                </Action>
              </Row>
              {undo && !context && (
                <Action quiet icon="Undo2" onPress={() => undo(hunk.index)}>
                  {t("code.undoHunk")}
                </Action>
              )}
            </Row>
          </View>
          <Lines key={mode + hunk.index + context} rows={rows} split={split} />
        </>
      )}
    </View>
  );
}
