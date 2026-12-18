import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** Retention config resolved from the bundled config file plus the user override. */
export interface ArchiveConfig {
	archiveDays: number;
	purgeDays: number;
	searchRootsOnly: boolean;
	/** `nameModel` as a model reference; undefined when absent or invalid. */
	nameModel?: string;
	/** Turn at which automatic naming fires; 0 disables it. */
	nameOnTurn: number;
	/** Explicit trash command (e.g. `"gio trash"`); undefined = best-effort auto. */
	trashCommand?: string;
	/** Extra instruction joined to the naming prompt's opening paragraph; undefined when unset. */
	userPrompt?: string;
	disabled: { archive: boolean; purge: boolean };
	warnings: string[];
}

/** Fallbacks used only when a key is absent (or `null`); mirrors pi-archive.json. */
export const DEFAULTS = {
	archiveDays: 7,
	purgeDays: 90,
	searchRootsOnly: true,
	nameOnTurn: 3,
};

/** Shipped defaults: `<package root>/pi-archive.json`, next to package.json. */
export const BUNDLED_CONFIG_PATH = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"pi-archive.json",
);

/**
 * Per-machine override. A function, not a constant: tests and
 * `PI_CODING_AGENT_DIR` re-point `getAgentDir()` after this module loads.
 */
export function userConfigPath(): string {
	return join(getAgentDir(), "extensions", "pi-archive.json");
}

export interface ConfigDeps {
	/** Reads a UTF-8 text file. Injected in tests so no real config file is touched. */
	readFile?: (path: string) => string;
	/** Test seams; production uses the exported paths. */
	bundledPath?: string;
	userPath?: string;
}

interface ResolvedDays {
	days: number;
	disabled: boolean;
	warning?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeValue(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

function invalid(key: string, value: unknown, behavior: string): ResolvedDays {
	return {
		// 0 keeps the value inert even if a caller forgets to check `disabled`;
		// it is never a silent fallback to the default retention window.
		days: 0,
		disabled: true,
		warning: `pi-archive: ignoring invalid ${key}=${describeValue(value)} (expected a non-negative number); ${behavior} disabled`,
	};
}

/** One numeric key: absent → default, 0 → disabled, negative/NaN/string/object → disabled + warning. */
function resolveCount(
	key: string,
	value: unknown,
	fallback: number,
	behavior: string,
): ResolvedDays {
	if (value === undefined || value === null) {
		return { days: fallback, disabled: false };
	}

	let days: number;
	if (typeof value === "number") {
		days = value;
	} else if (typeof value === "string" && value.trim() !== "") {
		days = Number(value.trim());
	} else {
		return invalid(key, value, behavior);
	}

	if (!Number.isFinite(days) || days < 0) return invalid(key, value, behavior);
	if (days === 0) return { days: 0, disabled: true };
	return { days, disabled: false };
}

/** `<provider>/<model>`: both halves non-empty, no whitespace anywhere. */
function isModelReference(value: string): boolean {
	const slash = value.indexOf("/");
	return slash > 0 && slash < value.length - 1 && !/\s/.test(value);
}

/**
 * Pure resolver. `raw` is the merged config object; unknown or non-object input
 * yields defaults. Invalid values disable the behavior and record a warning
 * rather than silently falling back.
 */
export function resolveConfig(raw: unknown): ArchiveConfig {
	const settings = isPlainRecord(raw) ? raw : {};
	const archive = resolveCount(
		"archiveDays",
		settings.archiveDays,
		DEFAULTS.archiveDays,
		"auto-archive",
	);
	const purge = resolveCount(
		"purgeDays",
		settings.purgeDays,
		DEFAULTS.purgeDays,
		"purge",
	);

	const warnings: string[] = [];
	if (archive.warning) warnings.push(archive.warning);
	if (purge.warning) warnings.push(purge.warning);

	let searchRootsOnly = DEFAULTS.searchRootsOnly;
	const rootsOnly = settings.searchRootsOnly;
	if (typeof rootsOnly === "boolean") {
		searchRootsOnly = rootsOnly;
	} else if (rootsOnly !== undefined && rootsOnly !== null) {
		warnings.push(
			`pi-archive: ignoring invalid searchRootsOnly=${describeValue(rootsOnly)} (expected a boolean); root-session search stays the default`,
		);
		searchRootsOnly = true;
	}

	const nameTurn = resolveCount(
		"nameOnTurn",
		settings.nameOnTurn,
		DEFAULTS.nameOnTurn,
		"automatic session naming",
	);
	if (nameTurn.warning) warnings.push(nameTurn.warning);

	let nameModel: string | undefined;
	const modelRef = settings.nameModel;
	if (typeof modelRef === "string" && isModelReference(modelRef.trim())) {
		nameModel = modelRef.trim();
	} else if (modelRef !== undefined && modelRef !== null) {
		warnings.push(
			`pi-archive: ignoring invalid nameModel=${describeValue(modelRef)} (expected a model reference "<provider>/<model>"); automatic naming stays off`,
		);
	}

	let userPrompt: string | undefined;
	const extra = settings.userPrompt;
	if (typeof extra === "string") {
		const trimmed = extra.trim();
		if (trimmed !== "") userPrompt = trimmed;
	} else if (extra !== undefined && extra !== null) {
		warnings.push(
			`pi-archive: ignoring invalid userPrompt=${describeValue(extra)} (expected a string); the naming prompt stays unchanged`,
		);
	}

	let trashCommand: string | undefined;
	const cmd = settings.trashCommand;
	if (typeof cmd === "string") {
		const trimmed = cmd.trim();
		if (trimmed !== "") trashCommand = trimmed;
	} else if (cmd !== undefined && cmd !== null) {
		warnings.push(
			`pi-archive: ignoring invalid trashCommand=${describeValue(cmd)} (expected a string); trash resolution stays automatic`,
		);
	}

	return {
		archiveDays: archive.days,
		purgeDays: purge.days,
		searchRootsOnly,
		nameModel,
		userPrompt,
		trashCommand,
		nameOnTurn: nameTurn.days,
		disabled: { archive: archive.disabled, purge: purge.disabled },
		warnings,
	};
}

export interface OverrideResult {
	merged: Record<string, unknown>;
	/** Set when the override file exists but is unusable. */
	warning?: string;
}

/**
 * Shallow merge: a key present in the override wins wholesale, an absent key
 * keeps the bundled value. A malformed file is ignored with one warning, so a
 * broken override never breaks a session.
 */
export function applyUserOverride(
	base: Record<string, unknown>,
	overrideText: string | undefined,
	overridePath: string,
): OverrideResult {
	if (overrideText === undefined) return { merged: base };
	let overrides: unknown;
	try {
		overrides = JSON.parse(overrideText);
	} catch {
		return {
			merged: base,
			warning: `pi-archive: ignoring ${overridePath} (not valid JSON); bundled defaults are in effect`,
		};
	}
	if (!isPlainRecord(overrides)) {
		return {
			merged: base,
			warning: `pi-archive: ignoring ${overridePath} (expected a JSON object); bundled defaults are in effect`,
		};
	}
	return { merged: { ...base, ...overrides } };
}

/** One JSON object from JSON text; anything else reads as `{}`. */
function parseObject(text: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(text);
		return isPlainRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/** One JSON object from `path`; missing or unusable files read as `{}`. */
function readObject(
	read: (path: string) => string,
	path: string,
): Record<string, unknown> {
	try {
		return parseObject(read(path));
	} catch {
		return {};
	}
}

export interface RawConfig {
	base: Record<string, unknown>;
	override: Record<string, unknown>;
	overridePath: string;
	merged: Record<string, unknown>;
	/** Set when the override file exists but is unusable. */
	warning?: string;
}

/**
 * Bundled defaults and the parsed user override, before resolution. Shares the
 * read rules of `readConfig`, which is a thin wrapper over this.
 */
export function readRawConfig(deps: ConfigDeps = {}): RawConfig {
	const read = deps.readFile ?? ((path: string) => readFileSync(path, "utf8"));
	const userPath = deps.userPath ?? userConfigPath();
	const base = readObject(read, deps.bundledPath ?? BUNDLED_CONFIG_PATH);

	let overrideText: string | undefined;
	try {
		overrideText = read(userPath);
	} catch {
		// No override file: bundled defaults alone.
		overrideText = undefined;
	}

	const { merged, warning } = applyUserOverride(base, overrideText, userPath);
	const override = overrideText === undefined ? {} : parseObject(overrideText);
	return { base, override, overridePath: userPath, merged, warning };
}

/**
 * Reads the bundled defaults, shallow-merges the optional user override, then
 * resolves and validates. Never throws: a missing or broken file falls back to
 * `DEFAULTS`, and an unusable override becomes a warning. Only the bundled path
 * and `~/.pi/agent/extensions/pi-archive.json` are read — never a repo-local
 * file, so a project cannot change retention for the whole machine.
 */
export function readConfig(deps: ConfigDeps = {}): ArchiveConfig {
	const raw = readRawConfig(deps);
	const config = resolveConfig(raw.merged);
	if (raw.warning !== undefined) config.warnings.unshift(raw.warning);
	return config;
}
