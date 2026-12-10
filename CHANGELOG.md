# Changelog

## [Unreleased]

- `/pi-archive name` asks a model for a short session name and applies it like `/name`; the notice
  names the model that produced the title.
- `sessionNameModel` (a `<provider>/<model>` model reference) names an unnamed session once at
  `sessionNameOnTurn` (default 3), automatically. Unset by default, so no model call happens unless asked.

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
