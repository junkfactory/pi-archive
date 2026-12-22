import {
	type ExtensionContext,
	getSelectListTheme,
	getSettingsListTheme,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	fuzzyFilter,
	getKeybindings,
	getSelectPageIndex,
	Input,
	type SelectItem,
	SelectList,
	type SettingItem,
	SettingsList,
} from "@earendil-works/pi-tui";
import { readRawConfig } from "./config.js";
import {
	applySetting,
	type SettingKey,
	type SettingSpec,
	type SettingsDeps,
	settingSpecs,
} from "./settings.js";

type Done = (selectedValue?: string) => void;

function displayValue(spec: SettingSpec, value: unknown): string {
	if (spec.id === "nameModel") return typeof value === "string" ? value : "off";
	if (spec.id === "userPrompt" || spec.id === "trashCommand")
		return typeof value === "string" ? value : "";
	return String(value ?? "");
}

/** One `SettingItem` per spec; cycle rows get the current value appended when it is not a preset. */
export function settingItems(
	specs: SettingSpec[],
	merged: Record<string, unknown>,
	override: Record<string, unknown>,
): SettingItem[] {
	return specs.map((spec) => {
		const current = displayValue(spec, merged[spec.id]);
		const suffix = spec.id in override ? " (override)" : "";
		const item: SettingItem = {
			id: spec.id,
			label: spec.label,
			description: `${spec.description}${suffix}`,
			currentValue: current,
		};
		if (spec.kind === "cycle") {
			const presets = spec.presets ?? [];
			item.values = presets.includes(current) ? presets : [...presets, current];
		}
		return item;
	});
}

/**
 * `off` first, then each distinct `provider/id` once. A row shows the model's
 * `label` when set; duplicate refs keep the lowest-rank entry's label.
 */
export function modelOptions(
	models: {
		provider: string;
		id: string;
		label?: string;
		rank?: number;
	}[],
): SelectItem[] {
	const byRef = new Map<
		string,
		{ provider: string; id: string; label?: string; rank?: number }
	>();
	for (const model of models) {
		const ref = `${model.provider}/${model.id}`;
		const current = byRef.get(ref);
		const rank = model.rank ?? Number.MAX_SAFE_INTEGER;
		const currentRank = current?.rank ?? Number.MAX_SAFE_INTEGER;
		if (current === undefined || rank < currentRank) byRef.set(ref, model);
	}
	const rows: SelectItem[] = [{ value: "off", label: "off" }];
	for (const [value, model] of byRef) {
		rows.push({
			value,
			label: model.label ? `${value} — ${model.label}` : value,
		});
	}
	return rows;
}

/** A notify on a stale ctx throws; the dialog must not. */
function notify(
	ctx: ExtensionContext,
	message: string,
	type: "info" | "warning",
) {
	try {
		ctx.ui.notify(message, type);
	} catch {
		// Stale ctx: nothing left to tell.
	}
}

/** `/pi-archive settings`: pi-style dialog; Esc closes, each change writes at once. */
export async function openSettingsDialog(
	ctx: ExtensionContext,
	deps: SettingsDeps = {},
): Promise<void> {
	const raw = readRawConfig(deps);
	const specs = settingSpecs(raw.base);
	const items = settingItems(specs, raw.merged, raw.override);
	const previous = new Map(items.map((item) => [item.id, item.currentValue]));

	for (const item of items) {
		if (item.id === "nameModel") {
			item.submenu = (current, done) => modelPicker(ctx, current, done);
		}
		if (item.id === "userPrompt" || item.id === "trashCommand") {
			item.submenu = (current, done) => promptEditor(current, done);
		}
	}

	await ctx.ui.custom((tui, _theme, _kb, close) => {
		const container = new Container();
		const settingsList = new SettingsList(
			items,
			Math.min(items.length + 2, 15),
			getSettingsListTheme(),
			(id, newValue) => {
				const key = id as SettingKey;
				// onChange runs inside TUI input dispatch, where a throw is
				// fatal for the whole session; a failed write becomes a
				// rejection instead.
				const result = (() => {
					try {
						return applySetting(key, newValue, deps);
					} catch (error) {
						return {
							ok: false as const,
							error: error instanceof Error ? error.message : String(error),
						};
					}
				})();
				if (!result.ok) {
					settingsList.updateValue(id, previous.get(id) ?? "");
					notify(ctx, result.error, "warning");
					return;
				}
				previous.set(id, newValue);
				// The write changed the override; the (override) marker must
				// follow, not stay frozen at dialog-open state.
				const nowOverridden = id in readRawConfig(deps).override;
				const spec = specs.find((entry) => entry.id === key);
				const item = items.find((entry) => entry.id === id);
				if (spec && item)
					item.description = `${spec.description}${nowOverridden ? " (override)" : ""}`;
				const notice = result.notice ? ` (${result.notice})` : "";
				notify(ctx, `pi-archive: ${id} = ${newValue}${notice}`, "info");
			},
			() => close(undefined),
		);
		container.addChild(settingsList);
		return {
			capturesViewportInput: settingsList.capturesViewportInput,
			render: (width: number) => container.render(width),
			invalidate: () => container.invalidate(),
			handleInput: (data: string) => {
				settingsList.handleInput?.(data);
				tui.requestRender();
			},
		};
	});
}

/** SelectList with the picker callbacks; pre-selects `current` when it is present. */
function pickList(
	items: SelectItem[],
	current: string | undefined,
	done: Done,
): SelectList {
	const list = new SelectList(items, 15, getSelectListTheme());
	if (current !== undefined) {
		const index = items.findIndex((item) => item.value === current);
		if (index >= 0) list.setSelectedIndex(index);
	}
	list.onSelect = (item) => done(item.value);
	list.onCancel = () => done(undefined);
	return list;
}

/**
 * Submenu for `nameModel`: `off` plus every registry model, fuzzy-searchable.
 * The current model is appended when the registry no longer lists it, so it
 * stays selectable, and is pre-selected on open and whenever the query clears.
 */
function modelPicker(ctx: ExtensionContext, current: string, done: Done) {
	// resolveConfig accepts padding around a hand-edited reference; trim so a
	// padded override value cannot show up as a duplicate option.
	const value = current.trim();
	const options = modelOptions(ctx.modelRegistry.getAvailable());
	if (!options.some((option) => option.value === value))
		options.push({ value, label: value });

	const search = new Input({ placeholder: "Search models…" });
	let list = pickList(options, value, done);

	return {
		render: (width: number) => [...search.render(width), ...list.render(width)],
		invalidate: () => {
			search.invalidate();
			list.invalidate();
		},
		handleInput: (data: string) => {
			// Same routing as SettingsList's own search: navigation and
			// confirm/cancel go to the list, everything else edits the query.
			const kb = getKeybindings();
			const navKey =
				kb.matches(data, "tui.select.up") ||
				kb.matches(data, "tui.select.down") ||
				kb.matches(data, "tui.select.confirm") ||
				kb.matches(data, "tui.select.cancel") ||
				getSelectPageIndex(kb, data, 0, 1, 15) !== undefined;
			if (navKey) {
				list.handleInput(data);
				return;
			}
			const previous = search.getValue();
			search.handleInput(data);
			const query = search.getValue();
			if (query === previous) return;
			// Rebuild per keystroke: SelectList keeps its items private, and a
			// filter change resetting the selection mirrors SettingsList's
			// search behavior.
			const filtered = fuzzyFilter(options, query, (option) => option.value);
			list = pickList(
				filtered,
				query.trim() === "" ? current : undefined,
				done,
			);
		},
	};
}

/** Submenu for the free-text rows (`userPrompt`, `trashCommand`): an empty submit clears the key. */
function promptEditor(current: string, done: Done) {
	const input = new Input();
	input.setValue(current);
	input.onSubmit = (value) => done(value);
	input.onEscape = () => done(undefined);
	// Returned bare for the same reason as modelPicker.
	return input;
}
