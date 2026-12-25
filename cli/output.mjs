// Keep captured tool data, labels and filenames from issuing terminal commands.
// Machine-readable output uses JSON.stringify separately and preserves raw values.
export function safe(text, multiline = false) {
  return String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (x) =>
    multiline && (x === "\n" || x === "\t")
      ? x
      : "\\u" + x.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

export function print(command, data, t, lang, root) {
  const clock = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "medium",
    hourCycle: "h23",
  });
  const when = (ms) => (ms == null || isNaN(new Date(ms)) ? "—" : clock.format(ms));
  const line = (...values) =>
    console.log(
      values
        .filter((x) => x != null && x !== "")
        .map((x) => safe(x))
        .join("  "),
    );
  const block = (text) => console.log(safe(text, true));
  const field = (key, value) => line("  " + t(key) + ":", value);
  const tag = (value) => t("tag." + value, value);
  const stats = (r) =>
    r.count == null ? "" : t("files") + ": " + r.count + "  +" + r.additions + " −" + r.deletions;
  const list = (rows, show) => (rows.length ? rows.forEach(show) : line(t("empty")));
  const warnings = (result) => result.warnings?.forEach((w) => field("warning", w));
  const checks = (r) =>
    (r.before || r.after) &&
    line("  " + t("before") + ":", r.before || "—", "→", t("after") + ":", r.after || "—");
  const turn = (row) => {
    line(row.id, when(row.started), row.platform + "/" + row.backend, tag(row.status), stats(row));
    line("  " + t("agent") + ":", row.agent, t("session") + ":", row.session);
  };
  const step = (row) =>
    line(
      row.id,
      when(row.started),
      tag(row.status),
      row.duration != null ? row.duration + " ms" : "—",
      row.name,
      stats(row),
    );
  const checkpoint = (row) => line(row.id, when(row.time), tag(row.kind), row.label, row.turnId);
  const files = (result) => {
    if (!result.count && !result.conflicts?.length) line(t("clean"));
    for (const f of result.files) {
      line(
        "[" + t(f.layer || "worktree") + "]",
        tag(f.status),
        tag(f.source),
        f.oldPath && f.oldPath + " →",
        f.path,
        stats(f),
      );
      if (f.binary || f.beforeMode !== f.afterMode) {
        line(
          " ",
          f.binary ? t("binary") : "",
          f.beforeMode || "—",
          "→",
          f.afterMode || "—",
          f.beforeSize + " → " + f.afterSize + " B",
        );
      }
      // Render filenames above separately so newlines in paths cannot forge diff rows.
      f.hunks?.forEach((h, i) => {
        line("#" + (i + 1), h.header);
        for (const text of h.lines) line(text);
      });
      if (f.warning) field("warning", f.warning);
    }
    if (result.count) line(stats(result));
  };
  warnings(data);
  switch (command) {
    case "help":
      return block(data.help);
    case "version":
      return line(data.version);
    case "overview":
      if (!data.projects.length) return line(t("emptyOverview"));
      line(
        t("projects") + ": " + new Set(data.projects.map((p) => p.project)).size,
        t("worktrees") + ": " + data.projects.length,
        t("turns") + ": " + data.projects.reduce((sum, p) => sum + p.turns, 0),
        t("stepCount") + ": " + data.projects.reduce((sum, p) => sum + p.steps, 0),
      );
      return list(data.projects, (row) => {
        line(row.name, row.root, row.available ? when(row.latest) : t("unavailable"));
        line(
          "  " + t("turns") + ": " + row.turns,
          t("stepCount") + ": " + row.steps,
          t("sessions") + ": " + row.sessions,
          t("agents") + ": " + row.agents,
        );
        for (const latest of row.recent)
          line("  " + latest.id, latest.backend, tag(latest.status), stats(latest));
      });
    case "add":
      return line(t("project") + ":", data.name, data.root);
    case "turn-only":
      return line(data.turnOnly ? t("only") : t("both"));
    case "compact": {
      const bytes = (n) => n.toLocaleString(lang) + " B";
      line(t("project") + ":", data.root);
      field(
        "database",
        bytes(data.beforeBytes) + (data.confirmed ? " → " + bytes(data.afterBytes) : ""),
      );
      field("unused", bytes(data.unusedBytes));
      return data.confirmed ? field("repacked", data.repackedSteps) : line(t("compactHint"));
    }
    case "history":
      line(t("project") + ":", data.root);
      if (!data.turns.length) return line(t("emptyHistory"));
      return list(data.turns, (r) => {
        turn(r);
        checks(r);
        for (const f of r.fileVersions || [])
          line("  " + t(f.layer), f.beforePath || "—", "→", f.afterPath || "—");
      });
    case "steps":
      return list(data.steps, (r) => {
        step(r);
        if (r.command || r.summary) line(" ", r.command || r.summary);
      });
    case "step":
      step(data);
      line("  " + t("turnId") + ":", data.turnId);
      checks(data);
      for (const key of ["exitCode", "command", "args", "text", "result", "artifacts"]) {
        const value = data[key];
        if (value == null || (key === "artifacts" && !value.length)) continue;
        field(key);
        block(typeof value === "string" ? value : JSON.stringify(value, null, 2));
      }
      for (const key of ["redacted", "truncated"]) if (data[key]) line(t(key));
      if (data.diff) {
        warnings(data.diff);
        files(data.diff);
      } else line(t("snapshotMissing"));
      return;
    case "turn":
    case "compare":
    case "diff":
      return files(data);
    case "checkpoint":
      return checkpoint(data);
    case "checkpoints":
      return list(data.checkpoints, checkpoint);
    case "state":
      return list(data.files, (f) => {
        line(
          f.path,
          f.mode,
          f.size + " B",
          f.binary ? t("binary") : "",
          f.available ? "" : t("unavailable"),
        );
        if (f.text !== undefined) block(f.text);
      });
    case "operations":
      return list(data.operations, (r) => line(r.id, when(r.time), tag(r.action), tag(r.state)));
    case "apply":
      return line(t("applied") + ":", data.operation, t("files") + ":", data.count);
    case "revert":
    case "restore":
    case "restore-file":
    case "redo":
      line(t("preview"));
      files(data);
      for (const c of data.conflicts) field("conflict", c.path + ": " + c.reason);
      for (const name of ["indexWrites", "untrackedDeletes"])
        for (const path of data[name]) field(name, path);
      if (!data.conflicts.length && (data.count || command === "redo")) {
        line(t("confirm"));
        const project =
          root === process.cwd() ? "" : "--project '" + root.replaceAll("'", "'\\''") + "'";
        line("diffreplay", project, "apply", data.token, "--confirm");
        if (data.indexWrites.length) field("indexWrites", "--confirm-index");
        if (data.untrackedDeletes.length) field("untrackedDeletes", "--confirm-untracked");
      }
      return;
    default:
      return block(data.message);
  }
}
