import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { Step } from "../shared/steps";
import { useCopy } from "./text";
import { duration, stepKind, stepName, stepStatus, timestamp } from "./step-detail";
import { blend, Label, Row, mono, useTheme, type Theme } from "./view";

const labels = ["user", "assistant", "tool", "subagent", "context"] as const;
function lane(step: Step) {
  return step.parentKey ? "subagent" : step.kind;
}
function ink(step: Step, colors: Theme["colors"]) {
  switch (lane(step)) {
    case "user":
      return colors.statusSuccess;
    case "assistant":
      return colors.foregroundMuted;
    case "subagent":
      return colors.accent;
    case "tool":
      return colors.statusWarning;
    default:
      return colors.foreground;
  }
}

export function Role({ step }: { step: Step }) {
  const { colors } = useTheme();
  const t = useCopy();
  const color = ink(step, colors);
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 5,
        backgroundColor: blend(colors.surface0, color, 0.16),
      }}
    >
      <Label small bold style={{ color: blend(color, colors.foreground, 0.33) }}>
        {stepKind(t, step)}
      </Label>
    </View>
  );
}

// Absolute timestamps, not ordinal positions, determine bar placement.
// Point events use fixed-width ticks. Overlapping calls get separate rows.
function tracks(steps: Step[], width: number) {
  const times = steps
    .flatMap((s) => [s.started, s.ended])
    .filter((v): v is number => v != null && Number.isFinite(v));
  if (!times.length) return;
  const min = Math.min(...times),
    max = Math.max(...times),
    span = max - min;
  const project = (v: number) => (span ? ((v - min) / span) * (width - 7) : 0);
  const lanes = labels
    .map((label) => {
      const occupied: number[] = [];
      const bars = steps
        .filter((s) => lane(s) === label && (s.started ?? s.ended) != null)
        .sort((a, b) => (a.started ?? a.ended!) - (b.started ?? b.ended!))
        .map((step) => {
          const left = project(step.started ?? step.ended!);
          const right = project(step.ended ?? step.started!);
          const length = Math.max(7, right - left);
          let row = occupied.findIndex((end) => end + 2 <= left);
          if (row < 0) row = occupied.length;
          occupied[row] = left + length;
          return { step, left, length, row };
        });
      return { label, bars, height: Math.max(20, occupied.length * 15 + 5) };
    })
    .filter((l) => l.bars.length);
  return { lanes, span, min, max };
}

export function StepTime({
  steps,
  selected,
  select,
}: {
  steps: Step[];
  selected?: string;
  select: (step: Step) => void;
}) {
  const { colors } = useTheme();
  const t = useCopy();
  const [width, setWidth] = useState(540);
  const timeline = useMemo(() => tracks(steps, width), [steps, width]);
  if (!timeline)
    return (
      <Label small tone="foregroundMuted">
        {t("steps.noTimeline")}
      </Label>
    );
  return (
    <View
      style={{
        gap: 4,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        backgroundColor: colors.surface1,
      }}
    >
      <ScrollView nestedScrollEnabled style={{ maxHeight: 148 }}>
        {timeline.lanes.map(({ label, height, bars }) => (
          <View key={label} style={{ flexDirection: "row", alignItems: "center", minHeight: height }}>
            <View style={{ width: 82 }}>
              <Label small tone="foregroundMuted">
                {t(`steps.${label}`)}
              </Label>
            </View>
            <View
              style={{ flex: 1, height }}
              onLayout={(e) => setWidth(Math.max(8, Math.round(e.nativeEvent.layout.width)))}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                <View
                  key={tick}
                  style={{
                    position: "absolute",
                    left: tick * width,
                    top: 0,
                    bottom: 0,
                    width: 1,
                    backgroundColor: colors.border,
                  }}
                />
              ))}
              {bars.map(({ step: s, left, length, row }) => {
                const on = s.id === selected;
                const c = s.status === "failed" ? colors.statusDanger : ink(s, colors);
                return (
                  <Pressable
                    key={s.id}
                    accessibilityRole="button"
                    accessibilityLabel={[stepName(t, s), stepStatus(t, s), duration(t, s.duration)].join(
                      " · ",
                    )}
                    accessibilityState={{ selected: on }}
                    onPress={() => select(s)}
                    style={({ pressed }) => ({
                      position: "absolute",
                      top: 3 + row * 15,
                      left,
                      width: length,
                      height: 13,
                      borderRadius: 3,
                      borderWidth: on ? 2 : 0,
                      borderColor: colors.foreground,
                      backgroundColor: c,
                      opacity: on ? 1 : pressed ? 0.5 : 0.85,
                    })}
                  />
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <View style={{ width: 82 }}>
          <Label small bold>
            {t("steps.timeline")}
          </Label>
        </View>
        <View style={{ flexDirection: "row", flex: 1, justifyContent: "space-between" }}>
          <Label small tone="foregroundMuted" style={{ fontFamily: mono }}>
            {timestamp(timeline.min)}
          </Label>
          {width > 360 && timeline.span > 0 && (
            <Label small tone="foregroundMuted">
              {t("steps.range", { duration: duration(t, timeline.span) })}
            </Label>
          )}
          {timeline.span > 0 && (
            <Label small tone="foregroundMuted" style={{ fontFamily: mono }}>
              {timestamp(timeline.max)}
            </Label>
          )}
        </View>
      </View>
    </View>
  );
}
