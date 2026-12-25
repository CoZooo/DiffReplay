import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Switch } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordingMode } from "../shared/settings";
import { copy, type Lang } from "./text";
import { Action, Label, Row, useTheme } from "./view";

type Props = { host: string; lang: Lang };

// No workspace is required. The native settings and the panel operate on
// the same host preference, including changes made in another app.
function useRecording({ host, lang }: Props) {
  const queryKey = ["diffreplay-recording", host];
  const cache = useQueryClient();
  const call = useRpc(recordingMode);
  const state = useQuery({ queryKey, queryFn: () => call({ lang }), retry: false, refetchInterval: 10000 });
  const write = useMutation({
    mutationFn: (turnOnly: boolean) => call({ turnOnly, lang }),
    onMutate: () => cache.cancelQueries({ queryKey }),
    onSuccess: (value) => {
      cache.setQueryData(queryKey, value);
    },
    retry: false,
  });
  return { state, write, error: write.error?.message ?? state.error?.message };
}

export function RecordingControl({ host, lang, step }: Props & { step: boolean }) {
  const t = copy[lang];
  const { colors } = useTheme();
  const { state, write, error } = useRecording({ host, lang });
  if (state.isPending)
    return (
      <Label small tone="foregroundMuted">
        {t("recording.loading")}
      </Label>
    );
  return (
    <Row>
      {state.data && (
        <>
          <Label small>{t("recording.turnOnly")}</Label>
          <Switch
            accessibilityLabel={t("recording.turnOnly")}
            accessibilityHint={t("recording.hint")}
            value={state.data.turnOnly}
            disabled={write.isPending}
            trackColor={{ true: colors.accent, false: colors.border }}
            onValueChange={(value) => write.mutate(value)}
          />
          {step && state.data.turnOnly && (
            <Label small tone="statusWarning">
              {t("recording.paused")}
            </Label>
          )}
        </>
      )}
      {!!error && (
        <>
          <Label small tone="statusDanger">
            {error}
          </Label>
          <Action
            quiet
            onPress={() => {
              write.reset();
              void state.refetch();
            }}
          >
            {t("common.retry")}
          </Action>
        </>
      )}
    </Row>
  );
}

export function RecordingPreference({ host, lang }: Props) {
  const t = copy[lang];
  const { state, write, error } = useRecording({ host, lang });
  return (
    <SettingsSection title={t("recording.title")}>
      <SettingsCard>
        {state.data ? (
          <SettingsSwitch
            label={t("recording.turnOnly")}
            hint={t("recording.hint")}
            error={error}
            value={state.data.turnOnly}
            disabled={write.isPending}
            onValueChange={(value) => write.mutate(value)}
          />
        ) : (
          <SettingsAction
            label={t(state.isPending ? "recording.loading" : "recording.unavailable")}
            error={error}
            disabled={state.isPending}
            actionLabel={t("common.retry")}
            onPress={() => void state.refetch()}
          />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
