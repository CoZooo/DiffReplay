import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordingMode } from "../shared/settings";
import { copy, type Lang } from "./text";

type Props = { host: string; lang: Lang };

export function RecordingPreference({ host, lang }: Props) {
  const t = copy[lang];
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
  const error = write.error?.message ?? state.error?.message;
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
