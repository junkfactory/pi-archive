import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type ConfigDeps, readRawConfig, resolveConfig } from "./config.js";

export type SettingKey =
	| "archiveDays"
	| "purgeDays"
	| "searchRootsOnly"
	| "nameModel"
	| "nameOnTurn"
	| "userPrompt"
	| "trashCommand";

export interface SettingSpec {
	id: SettingKey;
	label: string;
	kind: "cycle" | "model" | "prompt";
	/** Cycle values for `cycle` rows; the dialog adds the current value when it is outside these. */
	presets?: string[];
	description: string;
}

export interface SettingsDeps extends ConfigDeps {
	writeFile?: (path: string, text: string) => void;
	mkdir?: (path: string) => void;
}

export type SettingResult =
	| { ok: true; notice?: string }
	| { ok: false; error: string };

/** One row per key; descriptions name the bundled default from `base`. */
export function settingSpecs(base: Record<string, unknown>): SettingSpec[] {
	const dflt = (id: SettingKey) =>
		`bundled default ${JSON.stringify(base[id] ?? null)}`;
	return [
		{
			id: "archiveDays",
			label: "Archive after (days)",
			kind: "cycle",
			presets: ["1", "3", "7", "14", "30", "90"],
			description: `Idle days before auto-archive; 0 disables; ${dflt("archiveDays")}`,
		},
		{
			id: "purgeDays",
			label: "Purge after (days)",
			kind: "cycle",
			presets: ["7", "30", "90", "180", "365"],
			description: `Days before archived sessions are purged; 0 disables; ${dflt("purgeDays")}`,
		},
		{
			id: "searchRootsOnly",
			label: "Search root sessions only",
			kind: "cycle",
			presets: ["true", "false"],
			description: `Browser search skips forked sessions; ${dflt("searchRootsOnly")}`,
		},
		{
			id: "nameOnTurn",
			label: "Auto-name on turn",
			kind: "cycle",
			presets: ["0", "1", "2", "3", "5", "10"],
			description: `Turn that triggers auto-naming; 0 disables; ${dflt("nameOnTurn")}`,
		},
		{
			id: "nameModel",
			label: "Naming model",
			kind: "model",
			description: `provider/id for auto-naming; off disables; ${dflt("nameModel")}`,
		},
		{
			id: "userPrompt",
			label: "Naming prompt extra",
			kind: "prompt",
			description: `Extra instruction for the naming prompt; empty clears; ${dflt("userPrompt")}`,
		},
		{
			id: "trashCommand",
			label: "Trash command",
			kind: "prompt",
			description: `Command that trashes purged files; empty = auto (trash, then gio trash); ${dflt("trashCommand")}`,
		},
	];
}

function parseValue(
	key: SettingKey,
	text: string,
): { value?: unknown; error?: string } {
	switch (key) {
		case "archiveDays":
		case "purgeDays":
		case "nameOnTurn": {
			const days = Number(text);
			if (text === "" || !Number.isFinite(days)) {
				return {
					error: `pi-archive: ${key} expects a number, got ${JSON.stringify(text)}`,
				};
			}
			return { value: days };
		}
		case "searchRootsOnly":
			if (text === "true" || text === "false")
				return { value: text === "true" };
			return {
				error: `pi-archive: searchRootsOnly expects true or false, got ${JSON.stringify(text)}`,
			};
		case "nameModel":
			// "off" clears the key; provider/id shape is checked by resolveConfig.
			return { value: text === "off" ? undefined : text };
		case "userPrompt":
			return { value: text === "" ? undefined : text };
		case "trashCommand":
			// "" clears the key; shape is checked by resolveConfig.
			return { value: text === "" ? undefined : text };
	}
}

/**
 * Validates `value` against the merged config and writes the override. A value
 * equal to the bundled default (or `undefined`) removes the key instead of
 * pinning it, so the override keeps only what the user changed.
 */
function save(
	key: SettingKey,
	value: unknown,
	deps: SettingsDeps,
): SettingResult {
	const raw = readRawConfig(deps);
	const bundled = raw.base[key] ?? undefined;
	const next: Record<string, unknown> = { ...raw.override };
	if (value === undefined || value === bundled) delete next[key];
	else next[key] = value;

	const { warnings } = resolveConfig({ ...raw.base, ...next });
	if (warnings.length > 0) return { ok: false, error: warnings.join(" ") };

	const path = raw.overridePath;
	(deps.mkdir ?? ((p: string) => mkdirSync(p, { recursive: true })))(
		dirname(path),
	);
	(deps.writeFile ?? ((p: string, t: string) => writeFileSync(p, t, "utf8")))(
		path,
		`${JSON.stringify(next, null, "\t")}\n`,
	);
	const notice = raw.warning
		? `pi-archive: replaced unusable ${path} with a new override`
		: undefined;
	return { ok: true, notice };
}

/** Parses user text for `key`, then validates and writes it. */
export function applySetting(
	key: SettingKey,
	valueText: string,
	deps: SettingsDeps = {},
): SettingResult {
	const parsed = parseValue(key, valueText.trim());
	if (parsed.error !== undefined) return { ok: false, error: parsed.error };
	return save(key, parsed.value, deps);
}

/** Removes `key` from the override so the bundled default applies again. */
export function clearSetting(
	key: SettingKey,
	deps: SettingsDeps = {},
): SettingResult {
	return save(key, undefined, deps);
}
