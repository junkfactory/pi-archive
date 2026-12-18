import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_CONFIG_PATH } from "../src/config.js";
import { applySetting } from "../src/settings.js";

// Temp dir only: the real agent dir is never touched.
let dir: string;
let deps: { userPath: string; bundledPath: string };

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pa-settings-"));
	// The extensions/ subdirectory does not exist yet: exercises mkdir.
	deps = {
		userPath: join(dir, "extensions", "pi-archive.json"),
		bundledPath: BUNDLED_CONFIG_PATH,
	};
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const readOverride = () => JSON.parse(readFileSync(deps.userPath, "utf8"));

describe("applySetting", () => {
	it("writes the key, creating the directory, tab-indented with a newline", () => {
		expect(applySetting("archiveDays", "30", deps)).toEqual({
			ok: true,
			notice: undefined,
		});
		expect(readFileSync(deps.userPath, "utf8")).toBe(
			'{\n\t"archiveDays": 30\n}\n',
		);
	});

	it("merges into the existing override and removes a key set to its bundled default", () => {
		applySetting("archiveDays", "30", deps);
		applySetting("nameOnTurn", "5", deps);
		applySetting("archiveDays", "7", deps);
		expect(readOverride()).toEqual({ nameOnTurn: 5 });
	});

	it("rejects an invalid value with the resolveConfig warning and writes nothing", () => {
		const result = applySetting("archiveDays", "x", deps);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("archiveDays");
		expect(existsSync(deps.userPath)).toBe(false);
	});

	it("replaces a malformed override from {} and reports a notice", () => {
		mkdirSync(join(dir, "extensions"));
		writeFileSync(deps.userPath, "{ not json");
		const result = applySetting("searchRootsOnly", "false", deps);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.notice).toContain("replaced unusable");
		expect(readOverride()).toEqual({ searchRootsOnly: false });
	});

	it("maps nameModel off to a cleared key and rejects a non-model reference", () => {
		applySetting("nameModel", "anthropic/claude-x", deps);
		expect(readOverride()).toEqual({ nameModel: "anthropic/claude-x" });
		expect(applySetting("nameModel", "off", deps).ok).toBe(true);
		expect(readOverride()).toEqual({});
		expect(applySetting("nameModel", "bogus", deps).ok).toBe(false);
	});

	it("writes trashCommand and clears it back to automatic with an empty value", () => {
		expect(applySetting("trashCommand", "gio trash", deps).ok).toBe(true);
		expect(readOverride()).toEqual({ trashCommand: "gio trash" });
		expect(applySetting("trashCommand", "", deps).ok).toBe(true);
		expect(readOverride()).toEqual({});
	});
});
