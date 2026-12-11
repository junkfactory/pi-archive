# Changelog

## [Unreleased]

## [0.6.0]

- `userPrompt` (an optional string) adds an instruction to the session-naming prompt. It joins the
  prompt's opening paragraph, and the untrusted-data rules now start their own paragraph below it, so
  those rules keep applying. Applies to automatic naming and `/pi-archive name`. Unset by default.
- The default naming prompt separates its opening sentence from the untrusted-data rules with a blank
  line, so the two instruction blocks read as separate paragraphs.

## [0.5.0]

- Deleting a session now confirms with `Enter` and cancels with `Esc` or `ctrl+c`, matching pi's
  built-in picker: the prompt shows the bound keys and how many sessions the subtree holds. A second
  `ctrl+d` no longer confirms.
- `/pi-archive` opens the picker immediately, including while a run is streaming; picking another
  session aborts and persists the active turn, like the built-in `/resume`.
- `/pi-archive name` asks a model for a short session name and applies it like `/name`; the notice
  names the model that produced the title.
- `nameModel` (a `<provider>/<model>` model reference) names an unnamed session once at
  `nameOnTurn` (default 3), automatically. Unset by default, so no model call happens unless asked.
- **Breaking:** configuration moved out of `~/.pi/agent/settings.json` into a bundled
  [`pi-archive.json`](./pi-archive.json) with an optional override at
  `~/.pi/agent/extensions/pi-archive.json`. Keys are now `archiveDays`, `purgeDays`,
  `searchRootsOnly`, `nameModel`, `nameOnTurn`; old `session*` keys are ignored.

## [0.4.1]

- Aligned dev dependencies with pi 1.9.0.

## [0.4.0]

- Flat search results mark fork children with a `↪` prefix; root rows stay plain.

## [0.3.0]

- Picker search matches root sessions only by default; `ctrl+r` toggles to all sessions. Startup
  default is set by `sessionSearchRootsOnly` in `~/.pi/agent/settings.json` (default `true`).
- The search-scope toggle is a named keybinding (`pi.archive.searchModeKey`), remappable in
  `~/.pi/agent/keybindings.json`.

## [0.2.0]

- Aligned dev dependencies with pi 1.5.0.
- Report pi as blocked on user input while the session browser waits.
