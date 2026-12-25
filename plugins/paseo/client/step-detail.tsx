import { useState } from "react";
import { ScrollView, View } from "react-native";
import { type Scope, useRead } from "./rpc";
import { copyText, Icon, Markdown } from "@getpaseo/plugin/client/ui";
import type { Step, StepDetail } from "../shared/steps";
import type { Translator } from "../shared/locales/translate";
import { useCopy } from "./text";
import { FullText } from "./code";
import { Action, Label, Pill, Row, Summary, mono, shortId, tone, useTheme, bytes, Alert } from "./view";

export function timestamp(value: number | null) {
  if (value == null) return "—";
  return new Date(value).toTimeString().slice(0, 8);
}

export function duration(t: Translator, value: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return t("steps.missing");
  if (value < 1000) return t("steps.ms", { n: Math.round(value) });
  if (value < 60000) return t("steps.seconds", { n: Number((value / 1000).toFixed(2)) });
  return t("steps.minutes", { m: Math.floor(value / 60000), s: Math.floor(value / 1000) % 60 });
}

export function stepKind(t: Translator, s: Step) {
  return t(s.parentKey ? "steps.subcall" : `steps.${s.kind}`);
}
export function stepName(t: Translator, s: Step) {
  return s.kind === "tool" || s.kind === "subagent" ? s.name || stepKind(t, s) : stepKind(t, s);
}

export function stepStatus(t: Translator, s: Step) {
  return s.status === "unknown" ? t("steps.unknownStatus") : t(`steps.${s.status}`);
}

function serialized(value: unknown, pretty: boolean) {
  return typeof value === "string" ? value : JSON.stringify(value, null, pretty ? 2 : undefined);
}

// Native text renders command results literally. Only plain, link-free prose
// goes to host Markdown; do not resolve local file links or load images.
function Rendered({ value, prose }: { value: unknown; prose: boolean }) {
  const t = useCopy();
  const { colors } = useTheme();
  let parsed = value;
  if (typeof value === "string") {
    const cleaned = value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
    if (!cleaned) return <Label tone="foregroundMuted">{t("steps.empty")}</Label>;
    if (prose && cleaned.length < 16000 && !/[<>\[\]!:\/]/.test(cleaned)) {
      return <Markdown>{cleaned}</Markdown>;
    }
    parsed = cleaned;
    if (/^\s*[\[{]/.test(cleaned))
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        /* Keep plain text. */
      }
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    Object.keys(parsed).length <= 30 &&
    Object.keys(parsed).length > 0
  ) {
    return (
      <View style={{ gap: 10 }}>
        {Object.entries(parsed).map(([key, v]) => (
          <View key={key} style={{ gap: 4 }}>
            <Label small bold tone="foregroundMuted" style={{ fontFamily: mono }}>
              {key}
            </Label>
            <View style={{ borderLeftWidth: 2, borderColor: colors.border, paddingLeft: 9 }}>
              {v == null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length < 1000) ? (
                <Label style={{ fontFamily: mono }}>{v === "" ? t("steps.empty") : String(v)}</Label>
              ) : (
                <FullText text={serialized(v, true)} />
              )}
            </View>
          </View>
        ))}
      </View>
    );
  }
  return <FullText text={serialized(parsed, true)} />;
}

function Payload({
  value,
  title,
  raw,
  prose = false,
}: {
  value: unknown;
  title: string;
  raw: boolean;
  prose?: boolean;
}) {
  const { colors } = useTheme();
  const t = useCopy();
  const [copy, setCopy] = useState<"steps.copy" | "steps.copied" | "steps.copyFailed">("steps.copy");
  const content = value == null ? undefined : serialized(value, false);
  return (
    <View style={{ gap: 5 }}>
      <Row spread>
        <Label bold>{title}</Label>
        {content && (
          <Action
            quiet
            icon="Copy"
            onPress={() =>
              void copyText(content).then(
                () => setCopy("steps.copied"),
                () => setCopy("steps.copyFailed"),
              )
            }
          >
            {t(copy)}
          </Action>
        )}
      </Row>
      {content == null ? (
        <Label tone="foregroundMuted">{t("steps.notAvailable")}</Label>
      ) : (
        <View
          style={{
            backgroundColor: colors.surface0,
            padding: 9,
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: 7,
          }}
        >
          <ScrollView nestedScrollEnabled style={{ maxHeight: 250 }}>
            {raw ? (
              <Label style={{ fontFamily: mono }}>{content || t("steps.empty")}</Label>
            ) : (
              <Rendered value={value} prose={prose} />
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

type ArtifactState = {
  hasIndex: boolean;
  files: { path: string; size: number; hash: string; text?: string; binary: boolean; available: boolean }[];
};

function Artifacts({
  step,
  scope,
  openDiff,
  raw,
}: {
  step: StepDetail;
  scope: Scope;
  openDiff: (path: string) => void;
  raw: boolean;
}) {
  const t = useCopy();
  const { colors } = useTheme();
  // Tool output and the saved file are different things. If a writer did
  // not report stdout, show its resulting artifact under its own label.
  const [opened, choose] = useState(
    step.result == null && step.after && !step.redacted ? step.artifacts[0] : undefined,
  );
  const [version, chooseVersion] = useState(step.after ?? step.before);
  const [layer, chooseLayer] = useState<"worktree" | "staged">("worktree");
  const query = useRead<ArtifactState>(
    scope,
    { op: "state", checkpoint: version, path: opened, layer },
    !!opened && !!version,
  );
  const file = query.data?.files.find((f) => f.path === opened);
  return (
    <View style={{ gap: 5 }}>
      <Label small bold tone="foregroundMuted">
        {t("steps.artifacts", { count: step.artifacts.length })}
      </Label>
      {step.artifacts.map((path) => (
        <View
          key={path}
          style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 7, padding: 8, gap: 5 }}
        >
          <Row spread>
            <Row gap={6}>
              <Icon name="FileCode" color={colors.foregroundMuted} size={15} />
              <Label bold small style={{ fontFamily: mono }}>
                {path}
              </Label>
            </Row>
            <Row gap={3}>
              {version && (
                <Action
                  quiet
                  icon={opened === path ? "ChevronUp" : "ChevronDown"}
                  onPress={() => choose(opened === path ? undefined : path)}
                >
                  {t(opened === path ? "steps.hideBody" : "steps.fileBody")}
                </Action>
              )}
              {step.before && step.after && step.count > 0 && (
                <Action icon="FileDiff" onPress={() => openDiff(path)}>
                  {t("steps.fileDiff")}
                </Action>
              )}
            </Row>
          </Row>
          {opened === path && (
            <>
              <Row spread>
                <Row gap={3}>
                  {step.before && (
                    <Action
                      quiet
                      selected={version === step.before}
                      onPress={() => chooseVersion(step.before)}
                    >
                      {t("code.old")}
                    </Action>
                  )}
                  {step.after && (
                    <Action quiet selected={version === step.after} onPress={() => chooseVersion(step.after)}>
                      {t("code.new")}
                    </Action>
                  )}
                  {(query.data?.hasIndex || layer === "staged") &&
                    step.stagedCount > 0 &&
                    (["worktree", "staged"] as const).map((k) => (
                      <Action key={k} quiet selected={layer === k} onPress={() => chooseLayer(k)}>
                        {t.local(k)}
                      </Action>
                    ))}
                </Row>
                {file && (
                  <Label small tone="foregroundMuted">
                    {bytes(file.size, t)}
                  </Label>
                )}
              </Row>
              {query.isPending ? (
                <Label>{t("common.loading")}</Label>
              ) : query.error ? (
                <Alert danger>{query.error.message}</Alert>
              ) : !file ? (
                <Label tone="foregroundMuted">{t("code.absent")}</Label>
              ) : file.text == null ? (
                <Label small>
                  {t(file.binary ? "code.binary" : "code.metadataOnly")} · {file.hash}
                </Label>
              ) : (
                <ScrollView nestedScrollEnabled style={{ maxHeight: 218 }}>
                  {raw ? (
                    <Label style={{ fontFamily: mono }}>{file.text || t("code.empty")}</Label>
                  ) : (
                    <FullText key={version + layer} text={file.text} />
                  )}
                </ScrollView>
              )}
            </>
          )}
        </View>
      ))}
    </View>
  );
}

export function Inspector({
  scope,
  step,
  openDiff,
  preview,
  checkpoint,
  openTurn,
  parent,
}: {
  step: StepDetail;
  scope: Scope;
  openDiff: (path?: string) => void;
  preview: () => void;
  checkpoint: (id: string) => void;
  openTurn: () => void;
  parent?: Step;
}) {
  const t = useCopy();
  const { colors } = useTheme();
  const [raw, setRaw] = useState(false);
  const [identifiers, showIds] = useState(false);
  const tool = step.kind === "tool" || step.kind === "subagent";
  const paired = !!(step.before && step.after);
  const fullTime = (v: number | null) => (v == null ? t("steps.unknown") : t.date(v) + " · " + timestamp(v));
  return (
    <View style={{ gap: 9, padding: 14 }}>
      <Row spread>
        <Row>
          <Label title>{stepName(t, step)}</Label>
          <Pill tone={tone(step.status)}>{stepStatus(t, step)}</Pill>
        </Row>
        <View style={{ flexDirection: "row", padding: 3, borderRadius: 7, backgroundColor: colors.surface2 }}>
          <Action quiet selected={!raw} onPress={() => setRaw(false)}>
            {t("steps.rendered")}
          </Action>
          <Action quiet selected={raw} onPress={() => setRaw(true)}>
            {t("steps.raw")}
          </Action>
        </View>
      </Row>
      <Row gap={12}>
        <Row gap={5}>
          <Icon name="Clock3" size={14} color={colors.foregroundMuted} />
          <Label small tone="foregroundMuted">
            {t("steps.startEnd", { from: timestamp(step.started), to: timestamp(step.ended) })}
          </Label>
        </Row>
        <Label small>
          {t("steps.duration")} · {duration(t, step.duration)}
        </Label>
        {step.exitCode != null && (
          <Label small tone={step.exitCode ? "statusDanger" : "statusSuccess"}>
            {t("steps.exit", { code: step.exitCode })}
          </Label>
        )}
      </Row>
      {step.parentKey && (
        <Label tone="foregroundMuted" small>
          {t("steps.childOf", { name: parent ? stepName(t, parent) : shortId(step.parentKey) })}
        </Label>
      )}
      {step.redacted || step.truncated ? (
        <Row>
          {step.redacted && <Pill tone="statusWarning">{t("steps.limited")}</Pill>}
          {step.truncated && <Pill tone="statusWarning">{t("steps.truncated")}</Pill>}
        </Row>
      ) : null}
      {step.command != null && <Payload title={t("steps.command")} value={step.command} raw />}
      {(!tool || step.text != null) && (
        <Payload title={t("steps.message")} value={step.text} raw={raw} prose />
      )}
      {tool && step.result != null && <Payload title={t("steps.result")} value={step.result} raw={raw} />}
      <View style={{ paddingTop: 10, borderTopWidth: 1, borderColor: colors.border, gap: 6 }}>
        {tool && !paired && (
          <Label small tone="foregroundMuted">
            {t("steps.noImage")}
          </Label>
        )}
        <Row spread gap={6}>
          {paired && (step.count > 0 ? <Summary stats={step} /> : <Label small tone="foregroundMuted">{t("steps.noChanges")}</Label>)}
          <Row gap={4}>
            {paired && step.count > 0 && (
              <Action primary icon="FileDiff" onPress={() => openDiff(step.artifacts[0])}>
                {t("steps.stepChanges")}
              </Action>
            )}
            {paired && step.count > 0 && (
              <Action icon="Undo2" onPress={preview}>
                {t("steps.undo")}
              </Action>
            )}
            <Action quiet onPress={openTurn}>
              {t("steps.turnChanges")}
            </Action>

            {step.before && (
              <Action icon="Files" quiet onPress={() => checkpoint(step.before!)}>
                {t("steps.fromBefore")}
              </Action>
            )}
            {step.after && (
              <Action icon="Files" quiet onPress={() => checkpoint(step.after!)}>
                {t("steps.toAfter")}
              </Action>
            )}
            {!!step.stagedCount && (
              <Pill tone="statusWarning">{t("stats.staged", { count: step.stagedCount })}</Pill>
            )}
          </Row>
        </Row>
      </View>
      {step.artifacts.length > 0 && <Artifacts scope={scope} step={step} openDiff={openDiff} raw={raw} />}
      {tool && step.result == null && (
        <Label small tone="foregroundMuted">
          {t("steps.result")} · {t("steps.notAvailable")}
        </Label>
      )}
      {tool && <Payload title={t("steps.arguments")} value={step.args} raw={raw} />}
      <Row>
        <Action quiet icon={identifiers ? "ChevronUp" : "ChevronDown"} onPress={() => showIds(!identifiers)}>
          {t("history.details")}
        </Action>
      </Row>
      {identifiers && (
        <>
          <Label small>
            {t("steps.start")} · {fullTime(step.started)}
          </Label>
          <Label small>
            {t("steps.end")} · {fullTime(step.ended)}
          </Label>
          <Label small>{t("history.agent", { id: step.agent })}</Label>
          <Label small>{t("history.session", { id: step.session })}</Label>
          <Label small>{t("history.turn", { id: step.turn })}</Label>
          <Label small>{t("history.identifier", { id: step.key })}</Label>
        </>
      )}
    </View>
  );
}
