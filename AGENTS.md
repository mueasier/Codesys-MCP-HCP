# AGENTS.md - codesys-mcp-persistent

Repository guidance for coding agents working on this project. Read this file first.

## What this is

`codesys-mcp-persistent` is an MCP server that wraps the **CODESYS V3.5 IDE scripting API** (IronPython 2.7) as MCP tools. This fork is maintained at `mueasier/Codesys-MCP-HCP` and originates from Luke Harriman's `luke-harriman/Codesys-MCP`. It is a drop-in superset of `@codesys/mcp-toolkit`.

- **Target runtime:** Windows + HCP Works3 V1.4.0 + Scripting Addon 4.2.0.0 + Node 18+. Not portable.
- **Compatibility scope:** This fork is optimized and verified for HCP Works3 V1.4.0. Compatibility with upstream CODESYS service packs or other vendor derivatives is best-effort and is not a release target unless the user explicitly requests it.
- **Addon 4.2 persistent architecture:** `se.system.execute_on_primary_thread()` is unsupported in the HCP Addon 4.2 runtime. Watcher 0.5.2 installs a WPF `DispatcherTimer` on the UI thread, stores it in `AppDomain`, writes `ready.signal`, and returns from `--runscript`. Each timer tick handles at most one IPC command. See known pitfall #12.
- **Wire format:** stdio JSON-RPC (MCP) on the outside; file-based IPC on the inside.
- **Two execution modes:** `persistent` (HCP UI stays open; a dispatcher timer executes commands on its UI thread) and `headless` (`--noUI` spawn-per-command). Persistent is the point of the project; headless is the bootstrap + fallback.

Read `README.md` for tool surface, `ARCHITECTURE.md` for IPC details, `CHANGELOG.md` for the per-version journey.

## Hard architectural constraints (don't fight these)

1. **IronPython 2.7 inside CODESYS.** Scripts run there, not in CPython. No `f""` strings, no `print()` parens, no `nonlocal`, `unicode` is a separate type from `str`, ints can be `long`, `range()` returns a list. The default `json.dumps(..., ensure_ascii=True)` calls a defective decode path that crashes on cp1252 bytes - **always use `ensure_ascii=False` and emit utf-8 via `_text_utils.emit_result()`**.
2. **ASCII-only Python source** (no `# -*- coding -*-` header in current scripts). Em-dashes, smart quotes, `§` are forbidden in source. The static checker `dev/check-scripts.ps1` enforces this; run it before every commit.
3. **The HCP scripting API is single-threaded.** Watcher 0.5.2 uses `System.Windows.Threading.DispatcherTimer`, created on the UI thread, and returns from its startup script. Never reintroduce .NET worker threads, `execute_on_primary_thread()`, or a permanent primary-thread loop using `system.delay()`: the latter services messages but leaves HCP in its blocking "executing script" state, disabling normal project and online editing. A long-running individual command can still pause the IDE until that callback returns. See pitfall #12.
4. **`scriptengine.online` ops need an executor frame on real PLCs.** `create_online_application`, `oa.login`, `oa.start`, `oa.read_value`, `oa.set_prepared_value`, etc. raise `InvalidOperationException: Stack empty.` from a pure IPC-driven script — the IDE-internal `_executionStack` is only populated by the script executor's `Executing` event, which the IPC bridge bypasses. Fixed in 0.6.3 by `ensure_online_connection.py`: reflects into `scriptengine.online._executor` and routes every online call through its public `ExecuteSource(source)` method (see `with_executor`). **When writing a new online tool, wrap each `online_app.X(...)` call in `with_executor(online_app.X, ...args)`** — without it the call hits Stack empty on real PLCs.
5. **`set_pou_code` auto-saves to disk.** UI Ctrl+Z does NOT recover prior content. Read before overwriting; treat the project file as the source of truth, not the IDE buffer.
6. **Every new Codex/MCP session must validate the current project first.** Before any project read, compile, online operation, or mutation, call `get_current_project` and treat its returned path as the only authoritative primary-project identity. Never reuse a project path from a previous session or conversation context without this check. If no project is open, or the returned path differs from the intended target, stop and explicitly open or confirm the project before continuing. `get_codesys_status` may precede this call only when needed to diagnose transport or launcher readiness; it does not satisfy the project validation requirement.
7. **Distinguish Precompile errors from Compile/Build errors.** HCP may report Precompile-category errors from code blocks that are not assigned to or executed by the actual active task. These errors may be ignored when assessing actual task execution, but must still be retained and reported in diagnostics; an `isError=true` result caused only by Precompile errors does not by itself mean the MCP tool failed or the active task is blocked. Errors in the Compile/Build category must never be ignored and must be treated as blocking until resolved.
8. **Compilation defaults to incremental and clean modes require explicit user intent.** Call `compile_project` without `mode`, or with `mode='incremental'`, unless the user explicitly requests `clean` or `clean_all`. Never infer a clean mode from compile failures. Clean modes can invalidate the current online-change context. Do not use `connect_to_device` with `OnlineChangeOption.Try` to determine whether a download is required because it may perform an online update or full download; use a no-update `Keep` login when testing that distinction.
9. **Keep repository documentation free of local environment identifiers.** Never record real project names or paths, usernames, credentials, hostnames, device names, IP addresses, gateway node addresses, PIDs, session IDs, or local runtime/device GUIDs in guidance files, changelogs, compatibility reports, examples, committed logs, or recorded test evidence. Use semantic placeholders such as `<PROJECT_PATH>`, `<PROJECT_NAME>`, `<RUNTIME_NODE>`, `<NODE_ADDRESS>`, and `<RUNTIME_GUID>`. Public protocol constants may remain in source code, but documentation should prefer their semantic names.

## How scripts are delivered

Scripts in `src/scripts/*.py` are **templates with `{KEY}` placeholders**. They are NOT imported by Python; they are **concatenated at the TS layer** via `ScriptManager.prepareScriptWithHelpers(name, params, helpers)`:

1. Helper files (e.g. `_text_utils`, `ensure_project_open`, `find_object_by_path`) are loaded and concatenated first.
2. The main script is appended.
3. `interpolate()` runs `{KEY}` substitution with **automatic Python string escaping** (`pyEscape` in `script-manager.ts`). Use `{KEY:raw}` to bypass escaping (rare; only `set_pou_code` declaration/implementation use this).

**Consequence:** helpers and the main script share module scope. A function defined in `_text_utils.py` is callable from any script that includes it. Variables like `PROJECT_FILE_PATH = "{PROJECT_FILE_PATH}"` declared in a helper are visible to the main script. **If a tool script uses a name, either it or one of its declared helpers must define it.** (See "Known pitfall" #1.)

## Substrate primitives that earn their keep

These exist for real reasons. Don't simplify them away without reading their CHANGELOG entry first.

| Primitive | File | Why it exists |
|---|---|---|
| `ExecutorProxy` | `src/executor-proxy.ts` | Stable proxy reference + readiness-promise gate so persistent-mode auto-launch doesn't race with in-flight tool calls. The `swapVersion` counter handles the case where `launch_codesys` and the background auto-launch race; minor surface, leave it. |
| `### RESULT_JSON ###` markers | `src/scripts/_text_utils.py` (`emit_result`) + `src/result-parser.ts` (`parseResultJson`) | Standardised structured-payload channel that survives interleaved DEBUG/print noise. The parser scans from `lastIndexOf(START)` so a stray marker copy in debug output doesn't confuse it. |
| `_text_utils._to_unicode` | `src/scripts/_text_utils.py` | Coerce CODESYS-returned bytes (frequently cp1252) to unicode before json.dumps. Without this every script crashes on POU comments containing `§`. |
| `_text_utils._json_default` | same | Coerces .NET-backed `long` sentinels (e.g. message position 281474976710655L) into ints. Without it, `json.dumps` raises TypeError on real compile messages. |
| `_compile_messages` | `src/scripts/_compile_messages.py` | Merges HCP's incomplete dynamic message categories with known compile GUIDs and performs category-specific collection. HCP publishes Precompile messages only after the build callback returns, so `compile_project` triggers first and collects through a second IPC callback. |
| `ensure_project_open` (helper) | `src/scripts/ensure_project_open.py` | Mutator helper. Opens the project (with retry) if not currently primary, and switches to it if a different project is. Declares `PROJECT_FILE_PATH = "{PROJECT_FILE_PATH}"` so any script using it for free. |
| `require_project_open` (helper) | `src/scripts/require_project_open.py` | Read-only sibling. Raises if the requested project isn't currently primary; never opens or switches. Use this in resource handlers and read-only tools (inspect_device_node, create_project_archive). Also declares `PROJECT_FILE_PATH`. |
| `find_object_by_path_robust` | `src/scripts/find_object_by_path.py` | Walks a slash- or dot-separated path under a start node. Refuses ambiguous matches (returns `None` rather than picking a winner). Used by every CRUD script. |
| `with_executor` + `resolve_device_address` (helpers) | `src/scripts/ensure_online_connection.py` | `with_executor(fn, *args)` drives every `scriptengine.online` / `OnlineApplication` call inside an `ExecuteSource` frame so the IDE-internal `_executionStack` is populated; without it, online ops raise `Stack empty` from IPC scripts. `resolve_device_address` scans the gateway after `set_gateway_and_address(IP)` and re-sets the device to the scan node form (V3 login routes by node, not IP). Both fall back gracefully on SPs where the API differs. See known pitfall #5. |

## Substrate that was deliberately deleted (don't bring back as bandaid)

| Removed | Reason | If you're tempted to add it back |
|---|---|---|
| `MutationTracker` (0.6.1) | Lossy heuristic - tracked only TS-side mutator calls, missed IDE edits and watcher restarts; produced one warning string that a static note delivers identically. | Verify the new use-case isn't authoritative on the TS side either. The CODESYS compile cache is the truth, not us. |
| Script-template cache (0.6.1) | Solved an imaginary perf problem (~1ms vs ~100ms CODESYS calls); existed because it broke template iteration during dev. | Don't. Disk reads aren't the bottleneck. |
| `formatMutatorResponse` (0.6.1) | Just `markMutated` + `formatToolResponse`. Vestige of the removed tracker. | Use `formatToolResponse` directly. |
| Per-script `try/except: print SCRIPT_ERROR; sys.exit(1)` boilerplate | Audit flagged it; held back because `SCRIPT_SUCCESS` is load-bearing (server.ts checks `output.includes('SCRIPT_SUCCESS')`). The watcher already catches uncaught exceptions cleanly. | If you tackle this, it's its own release - touches every script. |
| `simpleTool()` registration helper | Audit recommended; held back because ~30% of tools have bespoke parsing (`compile_project`, `read_variable`, `monitor_variables`, `search_code`, `rename_symbol`). | Possible future cut, but verify the helper actually fits the bespoke shapes before generalizing. |

## Conventions

### Adding a new tool

1. Write `src/scripts/<name>.py`. Start with a placeholder block:
   ```python
   import sys, scriptengine as script_engine, traceback

   PARAM_A = "{PARAM_A}"  # always use placeholders for inputs

   try:
       primary_project = ensure_project_open(PROJECT_FILE_PATH)
       # ... do the work ...
       emit_result({u"key": value})  # if structured output needed
       print("SCRIPT_SUCCESS: <one-line summary>")
       sys.exit(0)
   except Exception as e:
       print("Error: %s\n%s" % (e, traceback.format_exc()))
       print("SCRIPT_ERROR: %s" % e)
       sys.exit(1)
   ```
2. Register in `src/server.ts`:
   - Use `s.tool(name, description, zodSchema, handler)`.
   - **Description: ~150 chars max.** It loads into every model turn.
   - For mutators: helpers `['_text_utils', 'ensure_project_open', 'find_object_by_path']`.
   - For read-only: helpers `['_text_utils', 'require_project_open', 'find_object_by_path']`.
   - For non-project-state (global like `list_device_repository`): just `['_text_utils']`.
   - Use `formatToolResponse(result, successMessage)` for plain-text response, or `parseResultJson<T>(result.output)` for structured returns.
3. Run `pwsh dev/check-scripts.ps1` (ASCII + template-reference check).
4. `npm run build && npm test`.
5. After Python script changes: no MCP restart needed (cache removed in 0.6.1; templates read from disk every call).
6. After TS changes: `/mcp` reconnect required.
7. Update `README.md` tool table and `CHANGELOG.md`.

### Choosing the right helpers

- **Read-only tool that needs the project loaded** → `require_project_open` (raises if wrong project is primary; never switches). Use in resource handlers.
- **Mutator** → `ensure_project_open` (opens or switches). Note the side effect: this can close the user's currently-open project.
- **Global state, no project** → no helper. Just `['_text_utils']` if you emit RESULT_JSON.

### When NOT to escape strings yourself

`pyEscape()` in `script-manager.ts:interpolate()` runs on every `{KEY}` substitution. Don't double-escape in the script. The one exception: `set_pou_code.py` does its own targeted escape inside triple-quoted code blocks (uses `{KEY:raw}` to opt out of central escaping for the code body). Don't add new uses of `{KEY:raw}` without thinking carefully about injection.

### When NOT to add multi-version API probes

The `add_device.py`, `set_device_parameter.py`, `list_device_repository.py`, `create_project_archive.py` scripts have multi-method probes (e.g. try `get_all_devices()` then `devices` then `iter(repo)`). Some are grounded in real SP-version differences; some are speculative defensive code. **Only add a fallback when you've actually hit the divergence.** A speculative `try X except Y try Z` chain hides bugs.

## Known pitfalls (the recurring ones)

1. **`PROJECT_FILE_PATH` not defined** if your script uses `ensure_project_open(PROJECT_FILE_PATH)` or `require_project_open(PROJECT_FILE_PATH)` but doesn't declare the placeholder. Fixed in 0.6.2 by having both helpers declare it themselves; if you write a NEW helper, declare it there too.
2. **Em-dashes / smart quotes / `§`** in `.py` source crash IronPython without a coding header. `dev/check-scripts.ps1` catches this. Run before commit.
3. **`json.dumps` default `ensure_ascii=True` crashes** on cp1252 bytes returned by CODESYS textual fields. Always `ensure_ascii=False` + emit utf-8 via `emit_result()`.
4. **Orphan CODESYS process holds the project file lock** across `/mcp` reconnects. Symptom: `StandardError: The selected project is currently in use by '<user>' on '<host>'`. Workaround: pass `--kill-existing-codesys` to the launcher (off by default to protect external IDE sessions), or kill the orphan via Task Manager.
5. **Online ops historically raised `Stack empty` from IPC scripts** (see hard constraint #4). Fixed in 0.6.3 — `ensure_online_connection.py` now exports `with_executor(fn, *args)` which reflects into `scriptengine.online._executor` and runs the call inside an `ExecuteSource(source)` frame. Every online tool (`connect_to_device`, `download_to_device`, `start_stop_application`, `get_application_state`, `read_variable`, `write_variable`, `monitor_variables`) routes through this. On SPs where the private `_executor` field is renamed, `with_executor` degrades to a direct call and the helper raises an actionable error pointing at the manual `Online -> Login` IDE workaround. Plus: `connect_to_device` now calls `resolve_device_address` after `set_gateway_and_address(IP)` to re-resolve the device address from `<IP_ENCODED_ADDRESS>` to the gateway-scan node form `<NODE_ADDRESS>` that V3 login actually routes by — without that step, login raises `Network error: No route to host` even when IP-level routing is fine.
6. **`set_pou_code` empty-string semantics**: passing `""` for `declarationCode` or `implementationCode` is **a no-op**, not a clear. To explicitly clear a section, pass a single-line placeholder like `// cleared`. Hardened in 0.5.2 with explicit `UPDATE_DECL/UPDATE_IMPL` flags.
7. **`add_library` placeholder format**: bare names like `"Util"` fail with "placeholder library X could not be resolved". Pass the fully-qualified Library Manager string: `"Standard, * (System)"`.
8. **`set_default_credentials` rejects empty username** with `ValueError`. The Zod schema enforces `username.min(1)`. For no-auth runtimes, **do not call set_credentials at all**.
9. **DUT names with `.`** are rejected by CODESYS. Don't use dots in identifier names (they're parsed as namespace separators).
10. **`set_pou_code` content not formatted for diff inspection.** Every successful call hits disk and the project file's XML changes. There's no staging. Always read before overwriting; keep prior content in conversation context.
11. **`is_simulation_mode` getter can return `None`** on vendor-specific device descriptors. The setter works; verification has to come from compile + Online -> Login working.
12. **HCP Scripting Addon 4.2 rejects `se.system.execute_on_primary_thread()`.** The method remains as a throwing compatibility stub. A watcher 0.4.2 experiment moved the infinite loop onto the primary thread with `se.system.delay(50)`; tools worked, but HCP remained in "executing script" mode and users could not open projects, edit code, or change online values. The accepted watcher 0.5.2 model creates a WPF `DispatcherTimer`, roots it with `AppDomain.CurrentDomain.SetData`, then returns from `--runscript`. Tick callbacks run on UI thread 1 and include a reentrancy guard. `OutputCapture` restores utf-8 byte segments before watcher result serialization. If a session returns `Marshal error` or stays in "executing script", it is stale and must be replaced; `ready.signal` carries the watcher version.

13. **`write_variable` force release is also two-step.** `set_unforce_value(name)` only stages the release; call `force_prepared_values()` afterwards to apply it. Calling only `set_unforce_value` leaves a pending `<Unf.>` entry in the IDE and the variable remains forced.

14. **A live PID does not prove an old persistent session is live.** Windows can reuse a closed HCPWorks3 PID for an unrelated process. Session adoption must complete the IPC identity probe before accepting `ready.signal`; otherwise a stale session can report `ready` forever and suppress a fresh launch.

15. **HCP's compile category discovery is incomplete and compile publication is deferred.** `get_message_categories()` can return only Script and Precompile while omitting Build and Additional checks, and category-less `get_message_objects()` returns no data. Always use `_compile_messages`, which merges the known GUIDs and queries each category. Do not collect in the same dispatcher callback that triggers `build()`; HCP publishes part of the result only after that callback returns.

## Development workflow

```powershell
# Static checks (ASCII, template-reference resolution, orphan scripts)
pwsh dev/check-scripts.ps1

# Build (cleans dist/, runs tsc, copies scripts/)
npm run build

# All tests (63 currently)
npm test

# Type check only
npm run typecheck
```

After Python script edits: just rebuild; the in-process script-manager reads templates from disk every call (no cache; removed 0.6.1).

After TS edits: `/mcp` reconnect required (the host has the compiled JS in memory).

Smoke-test recipe for live verification: `dev/SMOKE_TEST.md`.

## Working preferences

- **Honest engineering review** over papering over rough edges. The user actively wants to know about regressions, capability gaps, and over-engineering.
- **Production target = HCP Works3 V1.4.0 with Scripting Addon 4.2.0.0 on Windows.** Validate behavior against the visible HCP persistent client and the user's current test project. Do not spend scope on upstream CODESYS service-pack compatibility unless explicitly requested.
- **Audit-then-implement, not implement-then-discover.** When something needs major change, multi-agent paper audit first. The audits in 0.6.0 / 0.6.1 / 0.6.2 caught real bugs; the agents ARE the right tool for design review.
- **Live tests catch what static analysis can't.** The 0.6.2 `PROJECT_FILE_PATH` NameError and later HCP API divergences only surfaced in live `/mcp` calls. Always smoke-test after big changes.
- **Tool descriptions are model-facing, not user-facing.** Keep them tight (~150 chars). Detail belongs in parameter `.describe()` or the README.
- **Don't trust the CODESYS scripting API to be uniform.** Probe attributes before reading; coerce values defensively (use `_to_unicode`, `_json_default`); RESULT_JSON wraps the structured channel so DEBUG noise doesn't break parsing.

## Deferred work (capability backlog)

From the v0.6.2 deep-test audit and subsequent live testing. None are "in progress"; flag if you start one.
- **`force_variable` / `release_force`** - bench commissioning needs forcing; `write_variable` is transient against a running app.
- **`write_variables_batch`** - atomic recipe write (currently 12 IPC round-trips per scenario change).
- **Array-slice `read_variable`** - returns first-line repr only; can't read `aROI[3..7]`.
- **`set_active_application`** - multi-application projects all silently target "first" app.
- **`generate_boot_application`** - currently only a fallback inside `download_to_device`, not standalone (already on README roadmap).
- **`configure_task`** - cycle-time / priority / POU-attachment for tasks (already on README roadmap; needed for hard-real-time task latency).
- **Value-change subscription** - polling at 10ms floor misses fast events.
- **Debugger primitives** - breakpoints, single-cycle step, force values, call-stack readback. Significant scripting-API surface, non-trivial to wire across the file-IPC channel.
- **`list_device_repository` field enrichment** - structural call works; descriptor metadata fields (`name`, `vendor`, etc.) may still be null on HCP because the right `DeviceDescription` attribute names haven't been mapped. Needs live introspection.
- **`formatToolResponse(result, '')` silent-success** on `parseResultJson` failure in ~7 tools. The `parsed.error` diagnostic is dropped. Tighten to surface the parse error.
- **Result-file accumulation on timeout** - the watcher leaves orphan `.result.json` files when the TS side has already given up. Add a janitor.

## Pointer files in this repo

- `README.md` - public-facing, tool tables, troubleshooting.
- `ARCHITECTURE.md` - IPC protocol, atomic-write strategy, watcher internals.
- `CHANGELOG.md` - per-version detail; 0.6.0 substrate justification, 0.6.1 simplification cuts, 0.6.2 deep-test bug fixes.
- `dev/SMOKE_TEST.md` - manual sequence after substantive changes.
- `dev/check-scripts.ps1` - static checker (ASCII, template refs, orphans).
