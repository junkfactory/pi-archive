import { describe, expect, it } from "vitest";
import { settingSpecs } from "../src/settings.js";
import { modelOptions, settingItems } from "../src/settings-ui.js";

const base = {
	archiveDays: 7,
	purgeDays: 90,
	searchRootsOnly: true,
	nameOnTurn: 3,
	nameModel: "a/b",
};

describe("settingItems", () => {
	it("maps effective values, marks overrides, and appends a non-preset cycle value", () => {
		const specs = settingSpecs(base);
		const merged = { ...base, archiveDays: 5, nameModel: undefined };
		const items = settingItems(specs, merged, { archiveDays: 5 });
		const archive = items.find((i) => i.id === "archiveDays");
		expect(archive?.currentValue).toBe("5");
		expect(archive?.values).toContain("5");
		expect(archive?.description).toMatch(/ \(override\)$/);
		expect(items.find((i) => i.id === "nameModel")?.currentValue).toBe("off");
		expect(items.find((i) => i.id === "purgeDays")?.description).not.toMatch(
			/override/,
		);
	});
});

describe("trashCommand row", () => {
	it("is a free-text prompt row whose description names the auto chain", () => {
		const spec = settingSpecs({}).find((s) => s.id === "trashCommand");
		expect(spec?.kind).toBe("prompt");
		expect(spec?.description).toMatch(/auto \(trash, then gio trash\)/);
	});

	it("displays the configured value and blanks when automatic", () => {
		const specs = settingSpecs(base);
		const merged = { ...base, trashCommand: "gio trash" };
		const items = settingItems(specs, merged, { trashCommand: "gio trash" });
		const item = items.find((i) => i.id === "trashCommand");
		expect(item?.currentValue).toBe("gio trash");
		expect(item?.description).toMatch(/ \(override\)$/);
		const automatic = settingItems(specs, base, {}).find(
			(i) => i.id === "trashCommand",
		);
		expect(automatic?.currentValue).toBe("");
	});
});

describe("modelOptions", () => {
	it("lists off first and dedups provider/id", () => {
		const opts = modelOptions([
			{ provider: "p", id: "x" },
			{ provider: "p", id: "x" },
		]);
		expect(opts.map((o) => o.value)).toEqual(["off", "p/x"]);
	});

	it("appends the model label only when present", () => {
		const opts = modelOptions([
			{ provider: "p", id: "x", label: "preset" },
			{ provider: "p", id: "y" },
		]);
		expect(opts).toEqual([
			{ value: "off", label: "off" },
			{ value: "p/x", label: "p/x — preset" },
			{ value: "p/y", label: "p/y" },
		]);
	});

	it("keeps the lowest-rank label among equal-id entries", () => {
		const opts = modelOptions([
			{ provider: "p", id: "x", label: "cache", rank: 2 },
			{ provider: "p", id: "x", label: "preset", rank: 0 },
		]);
		expect(opts).toEqual([
			{ value: "off", label: "off" },
			{ value: "p/x", label: "p/x — preset" },
		]);
	});
});
