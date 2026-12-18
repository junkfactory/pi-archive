import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	BUNDLED_CONFIG_PATH,
	DEFAULTS,
	readConfig,
	readRawConfig,
	resolveConfig,
	userConfigPath,
} from "../src/config.js";

interface Row {
	name: string;
	present: boolean;
	value?: unknown;
	days: number;
	disabled: boolean;
	warnings: number;
}

const ROWS: Row[] = [
	{ name: "absent", present: false, days: 7, disabled: false, warnings: 0 },
	{
		name: "null",
		present: true,
		value: null,
		days: 7,
		disabled: false,
		warnings: 0,
	},
	{ name: "7", present: true, value: 7, days: 7, disabled: false, warnings: 0 },
	{
		name: '"7"',
		present: true,
		value: "7",
		days: 7,
		disabled: false,
		warnings: 0,
	},
	{ name: "0", present: true, value: 0, days: 0, disabled: true, warnings: 0 },
	{
		name: "-3",
		present: true,
		value: -3,
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: "NaN",
		present: true,
		value: Number.NaN,
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: "Infinity",
		present: true,
		value: Number.POSITIVE_INFINITY,
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: '"x"',
		present: true,
		value: "x",
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: '"  "',
		present: true,
		value: "  ",
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: "object",
		present: true,
		value: { days: 7 },
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: "array",
		present: true,
		value: [7],
		days: 0,
		disabled: true,
		warnings: 1,
	},
	{
		name: "boolean",
		present: true,
		value: true,
		days: 0,
		disabled: true,
		warnings: 1,
	},
];

describe("trashCommand", () => {
	it("absent, null, and blank stay automatic", () => {
		expect(resolveConfig({}).trashCommand).toBeUndefined();
		expect(resolveConfig({ trashCommand: null }).trashCommand).toBeUndefined();
		expect(resolveConfig({ trashCommand: "   " }).trashCommand).toBeUndefined();
		expect(resolveConfig({ trashCommand: "   " }).warnings).toEqual([]);
	});

	it("keeps a trimmed non-empty string", () => {
		expect(resolveConfig({ trashCommand: "gio trash" }).trashCommand).toBe(
			"gio trash",
		);
		expect(resolveConfig({ trashCommand: " trash " }).trashCommand).toBe(
			"trash",
		);
	});

	it.each([42, true, [], {}])("ignores invalid %s with a warning", (value) => {
		const config = resolveConfig({ trashCommand: value });
		expect(config.trashCommand).toBeUndefined();
		expect(config.warnings).toHaveLength(1);
		expect(config.warnings[0]).toContain("trashCommand");
	});
});

function rawWith(key: string, row: Row): Record<string, unknown> {
	return row.present ? { [key]: row.value } : {};
}

describe("resolveConfig", () => {
	it("defaults when raw is absent or not a settings object", () => {
		for (const raw of [undefined, null, [], "x", 42, true]) {
			expect(resolveConfig(raw)).toEqual({
				archiveDays: DEFAULTS.archiveDays,
				purgeDays: DEFAULTS.purgeDays,
				searchRootsOnly: true,
				nameOnTurn: DEFAULTS.nameOnTurn,
				disabled: { archive: false, purge: false },
				warnings: [],
			});
		}
	});

	it.each(ROWS)("archiveDays: $name", (row) => {
		const config = resolveConfig(rawWith("archiveDays", row));
		expect(config.archiveDays).toBe(row.days);
		expect(config.disabled.archive).toBe(row.disabled);
		expect(config.warnings).toHaveLength(row.warnings);
		// The untouched key keeps its default.
		expect(config.purgeDays).toBe(DEFAULTS.purgeDays);
		expect(config.disabled.purge).toBe(false);
	});

	it.each(ROWS)("purgeDays: $name", (row) => {
		const config = resolveConfig(rawWith("purgeDays", row));
		// Absent/null keep the purge default (90), not the archive default in `row.days`.
		const expected =
			row.value === undefined || row.value === null
				? DEFAULTS.purgeDays
				: row.days;
		expect(config.purgeDays).toBe(expected);
		expect(config.disabled.purge).toBe(row.disabled);
		expect(config.warnings).toHaveLength(row.warnings);
		expect(config.archiveDays).toBe(DEFAULTS.archiveDays);
		expect(config.disabled.archive).toBe(false);
	});

	it("names the offending key in the warning", () => {
		const config = resolveConfig({
			archiveDays: -1,
			purgeDays: "x",
		});
		expect(config.warnings).toHaveLength(2);
		expect(config.warnings[0]).toContain("archiveDays");
		expect(config.warnings[1]).toContain("purgeDays");
		expect(config.disabled).toEqual({ archive: true, purge: true });
	});

	it.each([
		{ name: "absent", raw: {}, expected: true },
		{ name: "null", raw: { searchRootsOnly: null }, expected: true },
		{ name: "true", raw: { searchRootsOnly: true }, expected: true },
		{ name: "false", raw: { searchRootsOnly: false }, expected: false },
	])("searchRootsOnly: $name", ({ raw, expected }) => {
		const config = resolveConfig(raw);
		expect(config.searchRootsOnly).toBe(expected);
		expect(config.warnings).toEqual([]);
	});

	it.each(["false", 1, {}])(
		"searchRootsOnly: invalid %j warns and stays true",
		(value) => {
			const config = resolveConfig({ searchRootsOnly: value });
			expect(config.searchRootsOnly).toBe(true);
			expect(config.warnings).toEqual([
				`pi-archive: ignoring invalid searchRootsOnly=${JSON.stringify(value)} (expected a boolean); root-session search stays the default`,
			]);
		},
	);

	it("accepts both keys together", () => {
		expect(resolveConfig({ archiveDays: 3, purgeDays: 10 })).toEqual({
			archiveDays: 3,
			purgeDays: 10,
			searchRootsOnly: true,
			nameOnTurn: DEFAULTS.nameOnTurn,
			disabled: { archive: false, purge: false },
			warnings: [],
		});
	});
});

describe("resolveConfig().nameModel", () => {
	it.each(["google/gemini-2.5-flash", "openrouter/anthropic/claude-x"])(
		"keeps a valid reference verbatim: %s",
		(value) => {
			expect(resolveConfig({ nameModel: value }).nameModel).toBe(value);
			expect(resolveConfig({ nameModel: value }).warnings).toEqual([]);
		},
	);

	it("trims surrounding whitespace", () => {
		const config = resolveConfig({ nameModel: "  openai/gpt-5-mini  " });
		expect(config.nameModel).toBe("openai/gpt-5-mini");
		expect(config.warnings).toEqual([]);
	});

	it.each([undefined, null])(
		"absent or %j yields no model and no warning",
		(value) => {
			const config = resolveConfig({ nameModel: value });
			expect(config.nameModel).toBeUndefined();
			expect(config.warnings).toEqual([]);
		},
	);

	it.each(["", "gemini", "/gemini", "openai/", "openai /gpt", 7, {}])(
		"invalid %j yields no model and exactly one warning",
		(value) => {
			const config = resolveConfig({ nameModel: value });
			expect(config.nameModel).toBeUndefined();
			expect(config.warnings).toHaveLength(1);
			expect(config.warnings[0]).toContain("nameModel");
		},
	);

	it("an invalid nameModel leaves the other fields unaffected", () => {
		const settings = {
			archiveDays: 3,
			purgeDays: 10,
			searchRootsOnly: false,
		};
		const clean = resolveConfig(settings);
		const bad = resolveConfig({ ...settings, nameModel: "gemini" });
		expect(bad.archiveDays).toBe(clean.archiveDays);
		expect(bad.purgeDays).toBe(clean.purgeDays);
		expect(bad.searchRootsOnly).toBe(clean.searchRootsOnly);
		expect(bad.disabled).toEqual(clean.disabled);
	});
});

describe("resolveConfig().nameOnTurn", () => {
	it("absent yields the default turn with no warning", () => {
		const config = resolveConfig({});
		expect(config.nameOnTurn).toBe(3);
		expect(config.warnings).toEqual([]);
	});

	it.each([
		[3, 3],
		["7", 7],
		[0, 0],
	])("valid %j yields %i", (value, expected) => {
		const config = resolveConfig({ nameOnTurn: value });
		expect(config.nameOnTurn).toBe(expected);
		expect(config.warnings).toEqual([]);
	});

	it.each([-1, "x", {}])(
		"invalid %j yields 0 and exactly one warning",
		(value) => {
			const config = resolveConfig({ nameOnTurn: value });
			expect(config.nameOnTurn).toBe(0);
			expect(config.warnings).toHaveLength(1);
			expect(config.warnings[0]).toContain("nameOnTurn");
		},
	);

	it("an invalid turn leaves nameModel, archiveDays and purgeDays unaffected", () => {
		const settings = {
			nameModel: "openai/gpt-5-mini",
			archiveDays: 3,
			purgeDays: 10,
		};
		const clean = resolveConfig(settings);
		const bad = resolveConfig({ ...settings, nameOnTurn: -1 });
		expect(bad.nameModel).toBe(clean.nameModel);
		expect(bad.archiveDays).toBe(clean.archiveDays);
		expect(bad.purgeDays).toBe(clean.purgeDays);
	});
});

describe("resolveConfig().userPrompt", () => {
	it.each([undefined, null, "", "   "])(
		"absent, %j, or blank yields no prompt and no warning",
		(value) => {
			const config = resolveConfig({ userPrompt: value });
			expect(config.userPrompt).toBeUndefined();
			expect(config.warnings).toEqual([]);
		},
	);

	it("keeps the trimmed instruction", () => {
		const config = resolveConfig({ userPrompt: "  Use lowercase titles  " });
		expect(config.userPrompt).toBe("Use lowercase titles");
		expect(config.warnings).toEqual([]);
	});

	it.each([7, true, {}, []])(
		"invalid %j yields no prompt and exactly one warning",
		(value) => {
			const config = resolveConfig({ userPrompt: value });
			expect(config.userPrompt).toBeUndefined();
			expect(config.warnings).toHaveLength(1);
			expect(config.warnings[0]).toContain("userPrompt");
		},
	);

	it("an invalid userPrompt leaves the other fields unaffected", () => {
		const settings = {
			nameModel: "openai/gpt-5-mini",
			archiveDays: 3,
			purgeDays: 10,
		};
		const clean = resolveConfig(settings);
		const bad = resolveConfig({ ...settings, userPrompt: 7 });
		expect(bad.nameModel).toBe(clean.nameModel);
		expect(bad.archiveDays).toBe(clean.archiveDays);
		expect(bad.purgeDays).toBe(clean.purgeDays);
	});
});

describe("readConfig", () => {
	const tempDirs: string[] = [];

	function makeTempDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "pi-archive-config-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});

	const BUNDLED = {
		archiveDays: 7,
		purgeDays: 90,
		searchRootsOnly: true,
		nameModel: null,
		nameOnTurn: 3,
	};

	/** In-memory `readFile` seam: anything not listed throws ENOENT. */
	function reader(files: Record<string, string>) {
		return vi.fn((path: string) => {
			const text = files[path];
			if (text === undefined) {
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			}
			return text;
		});
	}

	it("reads the bundled file plus the user override, in that order", () => {
		const bundledPath = "/pkg/pi-archive.json";
		const userPath = "/agent/extensions/pi-archive.json";
		const readFile = reader({
			[bundledPath]: JSON.stringify(BUNDLED),
			[userPath]: JSON.stringify({ archiveDays: 30 }),
		});

		const config = readConfig({ readFile, bundledPath, userPath });

		expect(readFile.mock.calls.map(([path]) => path)).toEqual([
			bundledPath,
			userPath,
		]);
		expect(config.archiveDays).toBe(30);
		expect(config.purgeDays).toBe(90);
		expect(config.warnings).toEqual([]);
	});

	it("keeps every bundled default when the override sets only nameModel", () => {
		const config = readConfig({
			readFile: reader({
				"/pkg/pi-archive.json": JSON.stringify(BUNDLED),
				"/agent/extensions/pi-archive.json": JSON.stringify({
					nameModel: "openai/gpt-5-mini",
				}),
			}),
			bundledPath: "/pkg/pi-archive.json",
			userPath: "/agent/extensions/pi-archive.json",
		});

		expect(config).toEqual({
			archiveDays: 7,
			purgeDays: 90,
			searchRootsOnly: true,
			nameModel: "openai/gpt-5-mini",
			nameOnTurn: 3,
			disabled: { archive: false, purge: false },
			warnings: [],
		});
	});

	it("uses the bundled file when no user file exists", () => {
		const config = readConfig({
			readFile: reader({
				"/pkg/pi-archive.json": JSON.stringify({ archiveDays: 3 }),
			}),
			bundledPath: "/pkg/pi-archive.json",
			userPath: "/agent/extensions/pi-archive.json",
		});
		expect(config.archiveDays).toBe(3);
		expect(config.purgeDays).toBe(DEFAULTS.purgeDays);
		expect(config.warnings).toEqual([]);
	});

	it("falls back to DEFAULTS when the bundled file is missing", () => {
		const config = readConfig({
			readFile: reader({}),
			bundledPath: "/pkg/pi-archive.json",
			userPath: "/agent/extensions/pi-archive.json",
		});
		expect(config).toEqual({
			archiveDays: DEFAULTS.archiveDays,
			purgeDays: DEFAULTS.purgeDays,
			searchRootsOnly: true,
			nameOnTurn: DEFAULTS.nameOnTurn,
			disabled: { archive: false, purge: false },
			warnings: [],
		});
	});

	it("falls back to DEFAULTS when the bundled file is unparseable", () => {
		const config = readConfig({
			readFile: reader({ "/pkg/pi-archive.json": "{not json" }),
			bundledPath: "/pkg/pi-archive.json",
			userPath: "/agent/extensions/pi-archive.json",
		});
		expect(config.archiveDays).toBe(DEFAULTS.archiveDays);
		expect(config.purgeDays).toBe(DEFAULTS.purgeDays);
		expect(config.warnings).toEqual([]);
	});

	it.each(["{not json", "[1,2]", '"text"'])(
		"ignores an unusable override (%s) with one warning first",
		(text) => {
			const config = readConfig({
				readFile: reader({
					"/pkg/pi-archive.json": JSON.stringify({ archiveDays: 5 }),
					"/agent/extensions/pi-archive.json": text,
				}),
				bundledPath: "/pkg/pi-archive.json",
				userPath: "/agent/extensions/pi-archive.json",
			});
			expect(config.archiveDays).toBe(5);
			expect(config.warnings).toHaveLength(1);
			expect(config.warnings[0]).toContain("/agent/extensions/pi-archive.json");
			expect(config.warnings[0]).toContain("bundled defaults are in effect");
		},
	);

	it("disables and warns on an invalid key in the override", () => {
		const config = readConfig({
			readFile: reader({
				"/pkg/pi-archive.json": JSON.stringify(BUNDLED),
				"/agent/extensions/pi-archive.json": JSON.stringify({
					purgeDays: "x",
				}),
			}),
			bundledPath: "/pkg/pi-archive.json",
			userPath: "/agent/extensions/pi-archive.json",
		});
		expect(config.purgeDays).toBe(0);
		expect(config.disabled.purge).toBe(true);
		expect(config.warnings).toHaveLength(1);
		expect(config.warnings[0]).toContain("purgeDays");
		expect(config.archiveDays).toBe(BUNDLED.archiveDays);
	});

	it("never reads a repo-local file", () => {
		const cwd = makeTempDir();
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			join(cwd, ".pi", "settings.json"),
			JSON.stringify({ archiveDays: 1 }),
		);
		writeFileSync(
			join(cwd, ".pi", "pi-archive.json"),
			JSON.stringify({ archiveDays: 1 }),
		);

		const bundledPath = join(tmpdir(), "no-such-pkg", "pi-archive.json");
		const userPath = join(tmpdir(), "no-such-agent", "pi-archive.json");
		const readFile = reader({});

		const originalCwd = process.cwd();
		process.chdir(cwd);
		try {
			readConfig({ readFile, bundledPath, userPath });
			expect(readFile.mock.calls.map(([path]) => path)).toEqual([
				bundledPath,
				userPath,
			]);
		} finally {
			process.chdir(originalCwd);
		}
	});

	it("resolves the production paths from the package root and the agent dir", () => {
		expect(BUNDLED_CONFIG_PATH).toBe(
			join(dirname(fileURLToPath(import.meta.url)), "..", "pi-archive.json"),
		);
		expect(userConfigPath()).toBe(
			join(getAgentDir(), "extensions", "pi-archive.json"),
		);
	});

	it("ships a bundled file whose values match DEFAULTS", () => {
		const shipped: unknown = JSON.parse(
			readFileSync(BUNDLED_CONFIG_PATH, "utf8"),
		);
		expect(shipped).toEqual({
			archiveDays: DEFAULTS.archiveDays,
			purgeDays: DEFAULTS.purgeDays,
			searchRootsOnly: DEFAULTS.searchRootsOnly,
			nameModel: null,
			nameOnTurn: DEFAULTS.nameOnTurn,
			userPrompt: null,
			trashCommand: null,
		});
	});
});

describe("readRawConfig", () => {
	const bundledPath = "/pkg/pi-archive.json";
	const userPath = "/agent/extensions/pi-archive.json";
	const BUNDLED = { archiveDays: 7, nameOnTurn: 3 };

	it("returns base, parsed override, and the shallow merge", () => {
		const raw = readRawConfig({
			readFile: (path) => {
				if (path === bundledPath) return JSON.stringify(BUNDLED);
				if (path === userPath) return JSON.stringify({ archiveDays: 30 });
				throw new Error("ENOENT");
			},
			bundledPath,
			userPath,
		});
		expect(raw.base).toEqual(BUNDLED);
		expect(raw.override).toEqual({ archiveDays: 30 });
		expect(raw.overridePath).toBe(userPath);
		expect(raw.merged).toEqual({ archiveDays: 30, nameOnTurn: 3 });
		expect(raw.warning).toBeUndefined();
	});

	it("reads a missing override as {} with no warning", () => {
		const raw = readRawConfig({
			readFile: (path) => {
				if (path === bundledPath) return JSON.stringify(BUNDLED);
				throw new Error("ENOENT");
			},
			bundledPath,
			userPath,
		});
		expect(raw.override).toEqual({});
		expect(raw.merged).toEqual(BUNDLED);
		expect(raw.warning).toBeUndefined();
	});

	it("ignores a non-object override with a warning", () => {
		const raw = readRawConfig({
			readFile: (path) =>
				path === bundledPath ? JSON.stringify(BUNDLED) : "[1, 2]",
			bundledPath,
			userPath,
		});
		expect(raw.override).toEqual({});
		expect(raw.merged).toEqual(BUNDLED);
		expect(raw.warning).toContain(userPath);
	});
});
