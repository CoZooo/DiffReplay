# Capture changes in Pi, OMP and Prime Agent

[简体中文](../pi.md) · **English**

For standalone capture, use `diffreplay install pi` or `diffreplay install omp` with [Web or CLI](cli.md). Restart the tool and skip manual extension setup.

Install Diff Replay for [Paseo](paseo.md) or [Orca](orca.md). For Pi and OMP, start a new agent. For Prime Agent, try an Orca terminal first. To compare files before and after a task, you can also [save checkpoints manually](review.md).

The following options are for standalone capture. Extract `diffreplay-pi.zip` and keep the entire `pi` directory. For a source build, run `npm run build` from the repository root and use `plugins/pi`. Replace `/path/to/pi` below with the directory’s absolute path.

## Pi and Oh My Pi (OMP)

To record tasks from an independent terminal or follow the tool’s own sessions, install the extension for the tool you use. If you already have an `extensions` list, append the new entry and keep your other settings.

**Pi:** Add this entry to `~/.pi/agent/settings.json`:

```json
{
  "extensions": ["/path/to/pi/index.ts"]
}
```

**OMP:** Add this entry to `~/.omp/agent/config.yml`:

```yaml
extensions:
  - "/path/to/pi/omp.ts"
```

If you use a separate profile or configuration directory, edit its settings instead. Restart the tool in a standalone terminal, make a small change and confirm that the turn appears in Diff Replay’s history for the same workspace.

### Avoid duplicate turns

Once the extension works, add its backend ID on each platform you use. Enter `pi` for Pi, `omp` for OMP, or `pi,omp` if you’ve installed both. Separate IDs with commas and keep any existing entries.

- **Paseo:** Open **Settings → Plugins → Diff Replay → Change tracking → Installed trackers**. Add the ID to **Delegated backend IDs** and save.
- **Orca:** Open **Diff Replay → Backends → External backends**. Add the ID to the list and save.

Restart the agent for the change to take effect. To disable the extension, remove its ID from the platform’s list, remove the path from the tool’s `extensions` list and restart the agent.

## Prime Agent: follow one local session

When running Prime Agent independently, you can follow one session from another terminal. Use this only if nothing else is recording that session. **Keep default capture enabled for your other Prime Agent sessions.**

1. Open a terminal in Prime Agent’s working directory. List the sessions there, replacing `/path/to/daemon.sock` with the local Prime Agent daemon socket:

   ```sh
   node "/path/to/pi/prime.mjs" --socket "/path/to/daemon.sock"
   ```

2. Replace `SESSION_ID` with the `activeSessionId` from the previous command:

   ```sh
   node "/path/to/pi/prime.mjs" --socket "/path/to/daemon.sock" --session "SESSION_ID"
   ```

3. Wait for `attached`, leave the terminal open and send your prompt in Prime Agent. Press Ctrl+C to stop capture.

If `PRIME_AGENT_DAEMON_SOCKET` is already set, omit `--socket` and its argument from both commands. Reconnect after a session switch or disconnect. Earlier actions can’t be captured retroactively, and very fast changes may be missed. If the connection is incompatible, use an Orca terminal or manual checkpoints.
