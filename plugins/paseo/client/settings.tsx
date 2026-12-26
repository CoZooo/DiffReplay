import { copy, useHostLanguage, type Lang } from "./text";
import { RecordingPreference } from "./recording";
import {
  useRpc,
  useSettings,
  type PluginSurfaceProps,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { backendIds, captureSettings, cliBackends, cliSetup } from "../shared/settings";

type Ready = Extract<SettingsState<typeof captureSettings.schema>, { status: "ready" }>;
type Backend = (typeof cliBackends)[number];

function Controls({ settings, host }: { settings: Ready; host: string }) {
  const { values, revision, saving } = settings;
  const [draft, setDraft] = useState(values.backends);
  const ids = backendIds(values.backends);
  const cache = useQueryClient();
  const lang = useHostLanguage(),
    t = copy[lang];
  const call = useRpc(cliSetup);
  const keys = (backend: Backend, locale = lang) => ["diffreplay-setup", host, backend, locale];
  function saveRoute(backend: Backend, enable: boolean) {
    const next = backendIds(values.backends);
    if (enable) next.add(backend);
    else next.delete(backend);
    return settings.save({ ...values, backends: [...next].join(",") }, revision);
  }
  const configure = useMutation({
    mutationFn: (input: { backend: Backend; action: "enable" | "disable"; lang: Lang }) =>
      call(input),
    async onSuccess(status, { backend, action, lang: requested }) {
      cache.setQueryData(keys(backend, requested), status);
      // The host may have changed languages while the installer was running.
      void cache.invalidateQueries({ queryKey: keys(backend, requested === "zh" ? "en" : "zh") });
      // Codex requires its own user trust step. Until it has been explicitly
      // acknowledged keep the ADE tracker on, even if the file is installed.
      if (backend === "codex" && action === "enable") return;
      if (status.active !== ids.has(backend)) await saveRoute(backend, status.active);
    },
    retry: false,
  });
  const disabled = saving || configure.isPending;
  const edited = draft !== values.backends;
  return (
    <>
      <SettingsSection title={t("settings.mcp")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.historyAccess")}
            hint={t("settings.historyHint")}
            value={values.mcp}
            disabled={disabled || edited}
            onValueChange={(mcp) =>
              void settings.save({ ...values, mcp, mcpWrite: false }, revision)
            }
          />
          {values.mcp && (
            <SettingsSwitch
              label={t("settings.mcpWrite")}
              hint={t("settings.mcpWriteHint")}
              value={values.mcpWrite}
              disabled={disabled || edited}
              onValueChange={(mcpWrite) =>
                void settings.save({ ...values, mcpWrite }, revision)
              }
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("provider.antigravity")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.beforeSend")}
            disabled={disabled || edited}
            value={values.antigravity}
            onValueChange={(antigravity) =>
              void settings.save({ ...values, antigravity }, revision)
            }
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("settings.cliTracking")}>
        <SettingsCard>
          {cliBackends.map((backend) => (
            <CliRow
              key={backend}
              backend={backend}
              keys={keys(backend)}
              enabled={ids.has(backend)}
              disabled={disabled || edited}
              change={(action) => configure.mutate({ backend, action, lang })}
              error={
                configure.variables?.backend === backend && configure.variables.lang === lang
                  ? configure.error?.message
                  : undefined
              }
              activate={() => void saveRoute(backend, true)}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("settings.installedTrackers")}>
        <SettingsCard>
          <SettingsInput
            label={t("settings.delegatedIds")}
            hint={t("settings.delegatedHint")}
            initialValue={draft}
            disabled={disabled}
            onChangeText={setDraft}
            placeholder={t("settings.exampleIds")}
          />
          <SettingsAction
            label={t("settings.afterReopen")}
            actionLabel={t("common.save")}
            disabled={!edited || disabled}
            onPress={() =>
              void settings.save(
                { ...values, backends: [...backendIds(draft)].join(",") },
                revision,
              )
            }
          />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

function CliRow({
  backend,
  keys,
  enabled,
  disabled,
  change,
  error,
  activate,
}: {
  backend: Backend;
  keys: string[];
  enabled: boolean;
  disabled: boolean;
  change: (action: "enable" | "disable") => void;
  error?: string;
  activate: () => void;
}) {
  const lang = useHostLanguage(),
    t = copy[lang];
  const call = useRpc(cliSetup);
  const status = useQuery({
    queryKey: keys,
    queryFn: () => call({ backend, action: "status", lang }),
    retry: false,
  });
  const installed = status.data?.active === true;
  const shared = backend === "codex" && status.data?.nativeShared;
  const shareable = backend === "codex" && status.data?.canShare;
  const awaitingTrust = shared && shareable && !status.data?.trusted;
  const checkOnly = !installed && !shareable && status.data?.blocked;
  return (
    <>
      <SettingsAction
        label={t.local(backend)}
        hint={status.data?.message}
        actionLabel={
          status.isError
            ? t("common.retry")
            : checkOnly
              ? t("common.refresh")
              : installed
                ? t(shared ? "settings.stopSharing" : "settings.disableHooks")
                : shareable
                  ? t("settings.usePlugin")
                  : t(status.data?.managed ? "settings.enableHere" : "settings.installHooks")
        }
        error={error || status.error?.message}
        disabled={disabled || status.isPending}
        onPress={() =>
          status.isError || checkOnly
            ? void status.refetch()
            : change(installed ? "disable" : "enable")
        }
      />
      {installed && awaitingTrust && (
        <SettingsAction
          label={t("settings.codexTrust")}
          actionLabel={t("common.refresh")}
          disabled={disabled || status.isFetching}
          onPress={() => void status.refetch()}
        />
      )}
      {installed && !enabled && (!shared || (shareable && status.data?.trusted)) && (
        <SettingsAction
          label={
            backend === "codex"
              ? t("settings.codexTrust")
              : t("settings.delegateMissing", { backend: t.local(backend) })
          }
          actionLabel={backend === "codex" ? t("settings.trustedEnable") : t("settings.delegate")}
          disabled={disabled}
          onPress={activate}
        />
      )}
    </>
  );
}

export function CaptureSettings({ host }: PluginSurfaceProps) {
  const lang = useHostLanguage();
  const t = copy[lang];
  const settings = useSettings(captureSettings);
  if (settings.status === "loading") return null;
  if (settings.status !== "ready" || settings.saveError)
    return (
      <SettingsSection title={t("settings.title")}>
        <SettingsAction
          label={t("settings.reloadSettings")}
          error={settings.saveError ?? (settings.status !== "ready" ? settings.error : null)}
          actionLabel={t("common.refresh")}
          onPress={() => void settings.reload()}
        />
        {settings.status === "invalid" && (
          <SettingsAction
            label={t("settings.restoreDefaults")}
            actionLabel={t("common.reset")}
            onPress={() => void settings.reset()}
          />
        )}
      </SettingsSection>
    );
  return (
    <>
      <RecordingPreference host={host.id} lang={lang} />
      <Controls settings={settings} key={settings.revision} host={host.id} />
    </>
  );
}
