import { useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useWorkspace, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ProjectIcon } from "@getpaseo/plugin/client/ui";
import { ScrollView, View } from "react-native";
import { overviewRpc, type WorktreeSummary } from "../shared/contract";
import { Language, useCopy } from "./text";
import { Action, Alert, Card, Field, Label, Pill, Row, tone, useTheme } from "./view";

export type Selection = {
  tree: WorktreeSummary;
  page: "history" | "workspace" | "latest";
};

type Props = PluginHostProps & {
  search: string;
  setSearch: (text: string) => void;
  open: (selection: Selection) => void;
  close?: () => void;
  changeLanguage: () => void;
};

function ProjectHeading({ tree }: { tree: WorktreeSummary }) {
  const project = useWorkspace(tree.workspaceId, (w) => w.project);
  const { colors } = useTheme();
  return (
    <Row>
      {project ? (
        <ProjectIcon project={project} displayName={tree.projectName} size={20} />
      ) : (
        <Icon name="FolderGit2" size={20} color={colors.foregroundMuted} />
      )}
      <Label title>{tree.projectName}</Label>
    </Row>
  );
}

function Tree({ tree, open }: { tree: WorktreeSummary; open: Props["open"] }) {
  const t = useCopy();
  const { colors } = useTheme();
  const lang = useContext(Language);
  const last = tree.lastTurn;
  return (
    <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 10, gap: 8 }}>
      <Row spread>
        <Row gap={6}>
          <Icon name="GitBranch" size={15} color={colors.foregroundMuted} />
          <Label bold>{tree.name}</Label>
          {!!tree.branch && tree.branch !== tree.name && <Pill>{tree.branch}</Pill>}
        </Row>
        {tree.available ? (
          <Row gap={10}>
            {(["agents", "sessions", "turns", "steps"] as const).map((item) => (
              <Label key={item} small tone="foregroundMuted">
                {t(`overview.${item}`, { count: tree[item] })}
              </Label>
            ))}
          </Row>
        ) : (
          <Pill tone="statusWarning">{t("overview.unavailable")}</Pill>
        )}
      </Row>
      <Label small tone="foregroundMuted">
        {tree.worktree}
      </Label>
      {tree.available && (
        <Row spread>
          {last ? (
            <Row>
              <Action quiet icon="History" onPress={() => open({ tree, page: "latest" })}>
                {t("overview.latest")}
              </Action>
              <Label small>{t.local(last.backend)}</Label>
              <Label small tone={tone(last.status)}>
                {t.local(last.status)}
              </Label>
              <Label small tone="statusSuccess">
                +{last.additions}
              </Label>
              <Label small tone="statusDanger">
                −{last.deletions}
              </Label>
              {tree.latest !== null && (
                <Label small tone="foregroundMuted">
                  {new Date(tree.latest).toLocaleString(lang === "zh" ? "zh-CN" : "en-US")}
                </Label>
              )}
            </Row>
          ) : (
            <Label small tone="foregroundMuted">
              {t("overview.noTurns")}
            </Label>
          )}
          <Row>
            <Action onPress={() => open({ tree, page: "history" })}>{t("tabs.history")}</Action>
            <Action primary icon="FileDiff" onPress={() => open({ tree, page: "workspace" })}>
              {t("overview.workspace")}
            </Action>
          </Row>
        </Row>
      )}
    </View>
  );
}

export function Overview({ host, layout, theme, search, setSearch, open, close, changeLanguage }: Props) {
  const t = useCopy();
  const lang = useContext(Language);
  const call = useRpc(overviewRpc);
  const query = useQuery({
    queryKey: ["diffreplay-overview", host.id, lang],
    queryFn: () => call({ lang }),
    retry: false,
    gcTime: 0,
  });
  const needle = search.trim().toLowerCase();
  const groups = new Map<string, WorktreeSummary[]>();
  let turns = 0,
    steps = 0,
    trees = 0;
  for (const tree of query.data ?? []) {
    const fields = [tree.projectName, tree.name, tree.worktree, tree.branch];
    if (needle && !fields.some((text) => text?.toLowerCase().includes(needle))) continue;
    if (!groups.has(tree.project)) groups.set(tree.project, []);
    groups.get(tree.project)!.push(tree);
    turns += tree.turns;
    steps += tree.steps;
    trees++;
  }
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ padding: layout.compact ? 10 : 16, gap: 10 }}>
        <Row spread>
          <Row>
            <Label title>{t("overview.heading")}</Label>
            {close && <Pill>{host.label}</Pill>}
          </Row>
          <Row>
            {close && (
              <Action quiet icon="ArrowLeft" onPress={close}>
                {t("overview.back")}
              </Action>
            )}
            <Action quiet icon="Languages" onPress={changeLanguage}>
              {t("mode.language")}
            </Action>
          </Row>
        </Row>
        <Row>
          <Field value={search} set={setSearch} placeholder={t("overview.search")} />
          <Action icon="RefreshCw" disabled={query.isFetching} onPress={() => void query.refetch()}>
            {t("common.refresh")}
          </Action>
        </Row>
        {query.isPending ? (
          <Label>{t("common.loading")}</Label>
        ) : query.error ? (
          <Alert danger>{query.error.message}</Alert>
        ) : (
          <Row gap={14}>
            <Label bold>{t("overview.projects", { count: groups.size })}</Label>
            <Label>{t("overview.trees", { count: trees })}</Label>
            <Label>{t("overview.turns", { count: turns })}</Label>
            <Label>{t("overview.steps", { count: steps })}</Label>
          </Row>
        )}
      </View>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: layout.compact ? 10 : 16, paddingBottom: 16, gap: 12 }}
      >
        {!query.error &&
          Array.from(groups, ([project, rows]) => (
            <Card key={project}>
              <ProjectHeading tree={rows[0]} />
              {rows.map((tree) => (
                <Tree key={tree.workspaceId} tree={tree} open={open} />
              ))}
            </Card>
          ))}
        {!query.error && query.data && !groups.size && (
          <Label tone="foregroundMuted">{t(needle ? "overview.unmatched" : "overview.empty")}</Label>
        )}
      </ScrollView>
    </View>
  );
}
