import { useCopy } from "./text";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, TextInput, View, type TextStyle } from "react-native";

export type Theme = PluginHostProps["theme"];
export const Palette = createContext<Theme | null>(null);
export const Viewport = createContext({ width: 1000, height: 760 });
export const mono =
  Platform.OS === "web"
    ? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    : Platform.OS === "ios"
      ? "Menlo"
      : "monospace";
export function useTheme() {
  const theme = useContext(Palette);
  const t = useCopy();
  if (!theme) throw new Error(t("error.theme"));
  return theme;
}

// Derive code tints from active host tokens, including custom light and dark themes.
export function blend(base: string, ink: string, amount: number) {
  if (!/^#[a-f0-9]{6}$/i.test(base) || !/^#[a-f0-9]{6}$/i.test(ink)) return base;
  const component = (c: string, p: number) => parseInt(c.slice(p, p + 2), 16);
  return (
    "#" +
    [1, 3, 5]
      .map((p) =>
        Math.round(component(base, p) * (1 - amount) + component(ink, p) * amount)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

export type Tone = keyof Theme["colors"];
export function Label({
  children,
  tone = "foreground",
  title = false,
  small = false,
  bold = false,
  lines,
  style,
}: {
  children: ReactNode;
  tone?: Tone;
  title?: boolean;
  small?: boolean;
  bold?: boolean;
  lines?: number;
  style?: TextStyle;
}) {
  const { colors, fontSize } = useTheme();
  const size = title
    ? Math.max(fontSize?.lg ?? 16, 17)
    : small
      ? Math.max(fontSize?.sm ?? 12, 12)
      : Math.max(fontSize?.base ?? 14, 14);
  return (
    <Text
      selectable
      numberOfLines={lines}
      style={{
        color: colors[tone],
        fontWeight: bold || title ? "600" : "400",
        fontSize: size,
        lineHeight: Math.round(size * 1.45),
        flexShrink: 1,
        ...style,
      }}
    >
      {children}
    </Text>
  );
}

export function Row({
  children,
  spread = false,
  gap = 8,
}: {
  children: ReactNode;
  spread?: boolean;
  gap?: number;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: spread ? "space-between" : "flex-start",
        gap,
      }}
    >
      {children}
    </View>
  );
}

export function Card({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 9,
        backgroundColor: colors.surface1,
        padding: 14,
        gap: 10,
      }}
    >
      {children}
    </View>
  );
}

export function Action({
  children,
  onPress,
  primary,
  danger,
  disabled,
  icon,
  quiet,
  selected,
}: {
  children: ReactNode;
  onPress: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  icon?: string;
  quiet?: boolean;
  selected?: boolean;
}) {
  const { colors, fontSize } = useTheme();
  const [hover, setHover] = useState(false);
  const ink = primary
    ? colors.accentForeground
    : danger
      ? colors.statusDanger
      : quiet && !hover && !selected
        ? colors.foregroundMuted
        : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled, selected }}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        maxWidth: "100%",
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "center",
        gap: 5,
        minHeight: 31,
        paddingHorizontal: quiet ? 7 : 10,
        paddingVertical: 5,
        borderRadius: 6,
        opacity: disabled ? 0.42 : pressed ? 0.75 : 1,
        backgroundColor: primary
          ? colors.accent
          : selected
            ? colors.surface0
            : hover
              ? blend(colors.surface2, colors.foreground, 0.08)
              : quiet
                ? undefined
                : danger
                  ? blend(colors.surface0, colors.statusDanger, 0.12)
                  : colors.surface2,
      })}
    >
      {icon && <Icon name={icon} size={15} color={ink} />}
      <Text
        style={{
          flexShrink: 1,
          fontSize: Math.max(fontSize?.sm ?? 13, 13),
          fontWeight: selected || primary ? "600" : "500",
          color: ink,
        }}
      >
        {children}
      </Text>
    </Pressable>
  );
}

export function Field({
  value,
  set,
  placeholder,
  onSubmit,
}: {
  value: string;
  set: (s: string) => void;
  placeholder: string;
  onSubmit?: () => void;
}) {
  const { colors, fontSize } = useTheme();
  return (
    <TextInput
      accessibilityLabel={placeholder}
      value={value}
      onChangeText={set}
      placeholder={placeholder}
      placeholderTextColor={colors.foregroundMuted}
      onSubmitEditing={onSubmit}
      autoCapitalize="none"
      autoCorrect={false}
      style={{
        flexGrow: 1,
        flexBasis: 150,
        minWidth: 0,
        padding: 8,
        paddingHorizontal: 10,
        fontSize: fontSize?.base ?? 14,
        color: colors.foreground,
        backgroundColor: colors.surface2,
        borderRadius: 6,
      }}
    />
  );
}

const selectionLimit = 100;

export function useFileSelection<T extends { path: string }>(
  files: T[],
  canWrite: (file: T) => boolean,
) {
  const [paths, set] = useState<string[]>([]);
  const [reading, read] = useState(false);
  const t = useCopy();
  const { colors } = useTheme();
  const full = paths.length >= selectionLimit;
  const checkedPaths = new Set(paths);
  const chosen = paths.length ? files.filter((file) => checkedPaths.has(file.path)) : [];
  const blocked = chosen.find((file) => !canWrite(file));
  const missing = chosen.length !== paths.length;
  function checkbox(path: string) {
    const checked = paths.includes(path);
    const disabled = !checked && full;
    return (
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={t("selection.file", { path })}
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        onPress={() =>
          set((prev) =>
            prev.includes(path)
              ? prev.filter((p) => p !== path)
              : prev.length < selectionLimit
                ? [...prev, path]
                : prev,
          )
        }
        style={{ justifyContent: "center", paddingHorizontal: 8, minHeight: 34, opacity: disabled ? 0.45 : 1 }}
      >
        <Icon
          name={checked ? "SquareCheck" : "Square"}
          size={17}
          color={checked ? colors.accent : colors.foregroundMuted}
        />
      </Pressable>
    );
  }
  function actions(action: "restore" | "undo") {
    if (!paths.length) return null;
    if (reading)
      return (
        <Row>
          <Action quiet icon="ArrowLeft" onPress={() => read(false)}>
            {t("selection.back")}
          </Action>
          <Label bold>{t(action === "undo" ? "selection.changesTitle" : "selection.filesTitle")}</Label>
        </Row>
      );
    return (
      <Row>
        <Label bold>{t("selection.count", { count: paths.length })}</Label>
        <Action primary icon="Eye" disabled={missing} onPress={() => read(true)}>
          {t(action === "undo" ? "selection.changes" : "selection.files")}
        </Action>
        <Action icon="X" quiet onPress={() => set([])}>
          {t("common.clear")}
        </Action>
        {missing && <Label tone="statusWarning">{t("selection.missing")}</Label>}
        {full && <Label tone="statusWarning">{t("selection.limit", { count: selectionLimit })}</Label>}
      </Row>
    );
  }
  function writePreview(action: "restore" | "undo", preview: (paths: string[]) => void, ready: boolean) {
    if (!reading) return null;
    return (
      <Row spread>
        <Label bold>{t("selection.count", { count: paths.length })}</Label>
        <Action
          icon={action === "restore" ? "RotateCcw" : "Undo2"}
          disabled={!ready || missing || !!blocked}
          onPress={() => preview(paths)}
        >
          {t(`selection.${action}`)}
        </Action>
        {missing ? (
          <Label tone="statusWarning">{t("selection.missing")}</Label>
        ) : blocked && (
          <Label tone="statusWarning">{t("selection.readOnly", { path: blocked.path })}</Label>
        )}
      </Row>
    );
  }
  return { checkbox, actions, writePreview, active: !!paths.length, reading, files: reading ? chosen : files };
}

export type Stats = { count: number; additions: number; deletions: number };
export function Summary({ stats, short = false }: { stats: Stats; short?: boolean }) {
  const t = useCopy();
  return (
    <Row gap={short ? 6 : 12}>
      {!short && <Label bold>{t("stats.files", { count: stats.count })}</Label>}
      <Label small={short} bold tone="statusSuccess">
        {short ? "+" + stats.additions : t("stats.added", { count: stats.additions })}
      </Label>
      <Label small={short} bold tone="statusDanger">
        {short ? "−" + stats.deletions : t("stats.deleted", { count: stats.deletions })}
      </Label>
    </Row>
  );
}

export function Pill({ children, tone = "foregroundMuted" }: { children: ReactNode; tone?: Tone }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        backgroundColor: blend(colors.surface0, colors[tone], 0.14),
        paddingVertical: 2,
        paddingHorizontal: 7,
        borderRadius: 5,
      }}
    >
      <Label small bold tone={tone}>
        {children}
      </Label>
    </View>
  );
}

export function tone(s: string): Tone {
  if (["added", "completed", "applied", "recovered"].includes(s)) return "statusSuccess";
  if (["deleted", "failed", "conflict", "pending"].includes(s)) return "statusDanger";
  if (["canceled", "interrupted", "unknown", "active", "mode"].includes(s)) return "statusWarning";
  return "foregroundMuted";
}
export function shortId(id: string) {
  let value = id;
  if (id.startsWith("plugin:")) {
    try {
      const { data } = JSON.parse(id.slice(7));
      const session = data?.sessionId ?? data?.conversationId;
      if (typeof session === "string") value = session;
    } catch {
      /* Keep opaque plugin IDs opaque. */
    }
  }
  value = value.replace(/^(acp:|anonymous-|hook-)/, "");
  return value.length > 16 ? value.slice(0, 8) + "…" + value.slice(-4) : value;
}
export function bytes(n: number, t: ReturnType<typeof useCopy>) {
  return n < 1024
    ? t("code.bytes", { size: n })
    : n < 1024 ** 2
      ? t("code.kib", { size: (n / 1024).toFixed(1) })
      : t("code.mib", { size: (n / 1024 ** 2).toFixed(1) });
}
export function Alert({ children, danger = false }: { children: ReactNode; danger?: boolean }) {
  const { colors } = useTheme();
  const accent = danger ? "statusDanger" : "statusWarning";
  return (
    <View
      style={{
        gap: 9,
        flexDirection: "row",
        alignItems: "flex-start",
        borderRadius: 7,
        padding: 11,
        backgroundColor: blend(colors.surface0, colors[accent], 0.12),
      }}
    >
      <Icon name="TriangleAlert" size={17} color={colors[accent]} />
      <Label tone={accent}>{children}</Label>
    </View>
  );
}
export function Warnings({ items = [] }: { items?: string[] }) {
  return (
    <>
      {items.map((s, i) => (
        <Alert key={i}>{s}</Alert>
      ))}
    </>
  );
}
