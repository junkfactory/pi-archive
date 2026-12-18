# pi-archive

Pi extension that moves stale session files into a per-project `archive/` directory, purges
archives past a retention window, and browses active plus archived sessions from one `/pi-archive`
picker.

It never edits a session file. Archiving is a rename into a subdirectory that pi's session
discovery does not read, so archived sessions disappear from the built-in picker and come back
untouched when you restore them.

## Install

```bash
pi install git:github.com/junkfactory/pi-archive
```

Try it without installing:

```bash
pi --extension /path/to/pi-archive/extensions/index.ts
```

## Configuration

Defaults ship in [`pi-archive.json`](./pi-archive.json). To change a value, create
`~/.pi/agent/extensions/pi-archive.json` with only the keys you want:

```json
{ "nameModel": "google/gemini-2.5-flash" }
```

The override is a shallow merge over the bundled file: a key you set wins wholesale, and every key
you omit keeps its bundled default. An empty `{}` means "all defaults".

| Key               | Default  | Meaning                                                                                      |
|-------------------|----------|----------------------------------------------------------------------------------------------|
| `archiveDays`     | `7`      | Archive a family when every session in it is older than this many days                       |
| `purgeDays`       | `90`     | Delete archived sessions older than this many days                                           |
| `searchRootsOnly` | `true`   | Picker search matches root sessions only (`false` includes fork children)                    |
| `nameModel`       | `null`   | Model reference (`<provider>/<model>`) that names sessions; `null` means no automatic naming |
| `nameOnTurn`      | `3`      | Agent turn at which an unnamed session is auto-named; `0` disables it                        |
| `userPrompt`      | `null`   | Extra instruction for the naming prompt; it joins the opening paragraph                      |

- `0` disables that behavior (no archiving / no purging).
- A negative or non-numeric value also disables the behavior and reports a warning instead of
  silently falling back to the default.
- Only the bundled `pi-archive.json` and `~/.pi/agent/extensions/pi-archive.json` are read — never a
  repo-local file, so a project cannot change retention for the whole machine.
- A malformed override file is ignored with a warning; the bundled defaults stay in effect.
- `searchRootsOnly: false` makes picker queries match all sessions (parents and fork children). An
  invalid value warns and falls back to `true`.

### Session naming

`nameModel` takes a model reference, e.g. `"google/gemini-2.5-flash"`. A value that is not
`<provider>/<model>` is ignored with a warning, and automatic naming stays off. The key is
opt-in: with it unset, pi-archive never calls a model on its own, and `/pi-archive name` uses the
session's own model. Automatic naming waits for the configured turn (`nameOnTurn`, default
3) of an unnamed session, tries once, and never replaces an existing name. `nameOnTurn`
counts completed turns; an aborted run does not count. The attempt is spent at that turn, so a
name cleared afterwards is not generated again. A session whose name was cleared counts as
unnamed.

Changes to `nameModel`, `nameOnTurn`, or `userPrompt` made in the settings dialog apply to automatic
naming from the next session start; a session already open keeps the values it loaded.

`userPrompt` adds your own instruction to the prompt that names a session, for example
`{ "userPrompt": "Use lowercase titles and keep the ticket id." }`. The text joins the prompt's
opening paragraph; the rules that treat the conversation as untrusted data start a new paragraph
below it, so they stay in effect and stay last. No punctuation is added, so a missing trailing
period does not run into those rules. It applies to both automatic naming and `/pi-archive name`. A
non-string value is ignored with a warning; an absent, `null`, or blank value leaves the default
prompt unchanged.

Naming sends a conversation excerpt (user and assistant text, never tool output) to that model's
provider, which may differ from the provider of the session's chat model.

## Layout

Archives live next to the sessions they came from:

```text
~/.pi/agent/sessions/
├── <project>/
│   ├── <timestamp>_<id>.jsonl          # active sessions
│   └── archive/
│       └── <timestamp>_<id>.jsonl      # archived sessions
└── <other-project>/
    └── archive/
```

A forked child stays in its own project's `archive/`, so a family can span several `archive/`
directories. Restoring puts each file back in the directory it came from.

## Usage

```text
/pi-archive          # open the picker
/pi-archive sweep    # sweep now
/pi-archive name     # ask a model for a short session name and apply it
/pi-archive settings # edit the six settings in a dialog
```

`/pi-archive settings` opens a dialog listing the six settings with their current values; a row
marked `(override)` differs from the bundled default. Enter on a row cycles its preset values (or
opens a fuzzy-searchable model list for `nameModel` — opened pre-selected on the current model —
or a text box for `userPrompt`). Each change is validated and
written to `~/.pi/agent/extensions/pi-archive.json` at once; a rejected value reverts the row and
shows a warning. Setting a value back to its bundled default removes the key from the override file.
Esc closes the dialog. The dialog needs interactive mode; headless runs get a notice instead.

`/pi-archive` is its own command — the built-in `/session` and `/resume` commands are untouched and
unchanged. There is no keyboard shortcut.

A bare `/pi-archive` opens at once, including while a response is streaming; it does not wait for
the turn to finish. Picking another session then switches the way the built-in `/resume` does: the
active turn is aborted and persisted before the session is replaced.

A sweep also runs on session start (`reason: "startup"`, interactive runs only). It is silent on
success; warnings and failures surface as notifications. `/pi-archive sweep` always reports a
count, e.g. `archived 3 from 2 families, purged 0`.

`/pi-archive name` waits for the stream to finish, overwrites an existing name, and reports what it
set or one warning on failure. The notice names the model that wrote the title, e.g.
`pi-archive (opencode-go/hy4-flash): named this session "Refactor the picker"`. With
`nameModel` set, an unnamed session is named once automatically, at the
`nameOnTurn` turn (default 3), with the same notice; failures stay silent. `/name` is
untouched, and pi-archive adds no notice of its own for it because the built-in command already
prints one.

### Picker keys

| Key             | Action                                                                                      |
|-----------------|---------------------------------------------------------------------------------------------|
| `letters`       | Type to search                                                                              |
| `Tab`           | Cycle scope: `Current` → `All` → `Archived` (`All` is skipped when it duplicates `Current`) |
| `↑` / `↓`       | Move (or `pgup` / `pgdn` for a page)                                                        |
| `Enter`         | Open the selected session                                                                   |
| `ctrl+a`        | Archive the selected family (Current/All only)                                              |
| `ctrl+u`        | Restore the selected family (Archived only)                                                 |
| `ctrl+d`        | Delete (then `Enter` to confirm, `Esc` to cancel)                                           |
| `ctrl+r`        | Search scope: roots only (`ctrl+r` toggles to all sessions)                                 |
| `Esc`           | Clear the query, or close the picker when it is empty                                       |

Typing while the picker is open starts a search. A query matches each session's id, name, first
message, user/assistant message text, and cwd; tool output and thinking blocks are not searched.
While a query is active, results are shown flat (no fork tree) and ordered by relevance.
In `search:all`, fork children in those results carry a `↪` prefix; root rows are plain.
By default a query matches root sessions only; fork children are hidden from results. `ctrl+r`
toggles between roots only (`search:roots`) and all sessions (`search:all`), and the mode is
remembered while pi runs.
The search-scope toggle is a named keybinding, `pi.archive.searchModeKey` (default `ctrl+r`). To
remap it, add the id to `~/.pi/agent/keybindings.json`:

```json
{ "pi.archive.searchModeKey": "alt+s" }
```

Inside the search box `ctrl+a` and `ctrl+u` mean archive and restore — they do **not** move to line
start or delete the line.

- `Current` is the sessions of the working directory, `All` is every project, `Archived` is every
  `archive/` directory.
- When no other working directory has active sessions, `All` would list exactly the `Current`
  sessions, so the picker hides that tab; `Tab` then cycles `Current` ↔ `Archived`.
- Selecting the already-open session shows `Session already active` and keeps the picker open.
- `ctrl+d` deletes the selected row **and its forks** — the whole subtree below it. A fork never
  drags its parent or siblings along, so deleting a child deletes only that child. The confirmation
  states how many sessions die before `Enter` is accepted; `Esc` cancels.
- Selecting an archived session restores it to its project directory first, then resumes it; `/new`
  afterwards lands next to the restored file, not inside `archive/`.
- `ctrl+a` is refused for the open session, for a family that contains the open session, and for a
  family another running pi window has open.

## Families

Sessions and their forks are treated as one unit:

- A family archives **only** when every member is stale and none is the active session. A recent
  child keeps an old parent active, and a stale child never moves on its own.
- Archiving a session archives its whole family (same as the sweep), so a manual `ctrl+a` cannot
  leave children behind in another project directory.
- Restoring (`ctrl+u`, or `Enter` on an archived row) restores the whole family together, so
  restoring a parent never leaves children archived.
- A **split** family (some members in `archive/`, some still in a project directory) is never
  purged, no matter how old the archived copies are. The sweep report lists it as `split`.

## Purge

Archived files older than `purgeDays` are deleted by a trash command, resolved best-effort for
the OS: `trash` first (macOS `/usr/bin/trash`, `trash-cli` on Linux), then `gio trash` (glib,
present on most Linux desktops). Set `trashCommand` in `pi-archive.json` to pin one — the value
is split on whitespace, so `"gio trash"` works without a wrapper script. A configured command is
used exclusively: when its binary is missing, purge is skipped with one warning naming the value
instead of silently falling back. Unattended purge **never** falls back to `unlink`: when no
trash command can be spawned, the whole purge phase is skipped with one warning and every file is
left in place.
Manual deletion in the picker (`ctrl+d`) is interactive and may fall back to `unlink` — but only
through the automatic chain: a pinned `trashCommand` that cannot spawn refuses the deletion with
an error naming the value. It deletes
one subtree at a time (the row plus its forks), and refuses outright when that subtree contains the
session you have open.

## What it does not change

- **`/usage` still counts archived sessions.** `@tmustier/pi-usage-extension` walks the whole
  sessions tree, including `archive/`, so totals stay historically accurate. Archiving is not
  usage-neutral by accident — it is intentionally not exempted.
- **The built-in `/resume` never shows the archive**, before or after this extension is installed.
  `/resume` and `/session` work exactly as they did; the archive is only reachable through
  `/pi-archive`.
- Archive files are ordinary session files. `pi` will still refuse to open one in place; use
  `/pi-archive` so it is restored first.

## Custom `--session-dir` limitation

The age-based sweep scans only `~/.pi/agent/sessions`. If you start pi with a custom
`--session-dir`:

- the sweep ignores those sessions (they are never auto-archived or auto-purged);
- a manual `ctrl+a` in the picker still works, and the result is visible under `Archived`, because
  the picker also reads `<sessionDir>/archive`.

## Uninstall / rollback

Stop using the extension by removing its entry from `packages` in `~/.pi/agent/settings.json` (or
by dropping `--extension`); no other package and no pi core code is modified. Deleting
`~/.pi/agent/extensions/pi-archive.json` restores the bundled defaults.

Nothing is destroyed by uninstalling: archived sessions stay where they are and can be moved back
with a plain `mv`:

```bash
mv ~/.pi/agent/sessions/<project>/archive/*.jsonl ~/.pi/agent/sessions/<project>/
```

Only purge is irreversible, and it goes to the trash, so `trash` restore covers it. The liveness
registry in `~/.pi/agent/pi-archive/live/` is disposable — stale entries self-prune.

## Development

See [TESTING.md](./TESTING.md) for the local gates and the disposable-agent-dir rehearsal.
