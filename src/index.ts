/**
 * pi-archive
 *
 * Pi extension that auto-archives stale session files into
 * `<project-session-dir>/archive/`, purges old archives, and browses active
 * and archived sessions in a `/pi-archive` picker.
 */

import { join, resolve } from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	type Keybinding,
	type KeybindingDefinition,
	type KeybindingDefinitions,
	KeybindingsManager,
	TUI_KEYBINDINGS,
} from "@earendil-works/pi-tui";
import { SEARCH_MODE_ACTION, SessionBrowser } from "./browser.js";
import { readConfig } from "./config.js";
import { readLive, registerLive, unregisterLive } from "./liveness.js";
import {
	buildExcerpt,
	buildSystemPrompt,
	conversationFor,
	isNameTurn,
	nameSession,
} from "./naming.js";
import { makeActions, selectSession } from "./session-actions.js";
import { openSettingsDialog } from "./settings-ui.js";
import { runSweep, type SweepReport } from "./sweep.js";

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Capture `ctx.ui.notify` closure in a `uiValid` flag *now*, synchronously:
 * after any session switch the ctx is stale and the runner throws. A dead ui
 * means a dropped warning, never an unhandled rejection.
 */
function captureNotify(ctx: ExtensionContext): (msg: string) => void {
	const notify = ctx.ui.notify;
	let uiValid = true;
	return (msg: string): void => {
		if (!uiValid) return;
		try {
			notify.call(ctx.ui, msg, "warning");
		} catch {
			uiValid = false;
		}
	};
}

function safeNotify(
	ctx: ExtensionContext,
	message: string,
	type: "info" | "warning" | "error" = "info",
): void {
	try {
		ctx.ui.notify(message, type);
	} catch {
		// Stale ctx: nothing left to tell.
	}
}

function sweepOptions(ctx: ExtensionContext, onWarn?: (msg: string) => void) {
	const agentDir = getAgentDir();
	return {
		agentDir,
		sessionsRoot: join(agentDir, "sessions"),
		activeSessionFile: ctx.sessionManager.getSessionFile(),
		config: readConfig(),
		onWarn,
	};
}

function formatReport(report: SweepReport): string {
	return `pi-archive: archived ${report.archived} from ${report.families} families, purged ${report.purged}`;
}

/** Terminal picker outcomes; `done()` resolves the `ui.custom` promise once. */
type BrowserResult = { kind: "select"; path: string } | { kind: "close" };

const SEARCH_MODE_DEFAULTS: KeybindingDefinition = {
	defaultKeys: "ctrl+r",
	description: "Toggle search scope (roots/all)",
};

/**
 * The host manager carries the user's `keybindings.json` overrides but knows
 * nothing about this extension's action, and user entries for undefined ids
 * are ignored — so derive a manager that adds the definition while keeping
 * every host definition and user override. Built per picker open, so host
 * binding reloads are picked up on the next open.
 */
function deriveKeybindings(host: KeybindingsManager): KeybindingsManager {
	if (
		typeof host.getResolvedBindings !== "function" ||
		typeof host.getUserBindings !== "function"
	) {
		// Minimal host (tests, embedding): fall back to TUI defaults + ours.
		return new KeybindingsManager({
			...TUI_KEYBINDINGS,
			[SEARCH_MODE_ACTION]: SEARCH_MODE_DEFAULTS,
		});
	}
	const definitions: KeybindingDefinitions = {};
	for (const id of Object.keys(host.getResolvedBindings())) {
		const definition = host.getDefinition(id as Keybinding);
		if (definition) definitions[id] = definition;
	}
	definitions[SEARCH_MODE_ACTION] = SEARCH_MODE_DEFAULTS;
	return new KeybindingsManager(definitions, host.getUserBindings());
}

let sweepErrorReported = false;
/** One automatic naming attempt per session; set before any read to stay cheap. */
let autoNameAttempted = false;
/** Completed agent runs in this session, and the turn naming fires on. */
let agentTurns = 0;
let autoNameTurn = 0;
/** `nameModel` resolved once per session; the automatic path stays opt-in. */
let autoNameModelRef: string | undefined;

export default function extension(pi: ExtensionAPI): void {
	pi.registerCommand("pi-archive", {
		description:
			"Browse active and archived sessions, sweep old ones, name this session, or edit settings (pi-archive).",
		getArgumentCompletions: (prefix) =>
			["sweep", "settings", "name"]
				.filter((a) => a.startsWith(prefix))
				.map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			const sub = args.trim();
			if (sub === "sweep") {
				await sweepNow(ctx);
				return;
			}
			if (sub === "name") {
				// A command runs even mid-stream; naming must see the finished turn.
				await ctx.waitForIdle();
				await nameNow(pi, ctx);
				return;
			}
			if (sub === "settings") {
				if (!ctx.hasUI) {
					safeNotify(
						ctx,
						"pi-archive: settings need interactive mode",
						"warning",
					);
					return;
				}
				try {
					await openSettingsDialog(ctx);
				} catch (err) {
					safeNotify(
						ctx,
						`pi-archive: settings failed: ${errorMessage(err)}`,
						"warning",
					);
				}
				return;
			}
			await openBrowser(ctx);
		},
	});

	pi.on("session_start", async (event, ctx) => {
		// A fresh or resumed session gets one automatic naming attempt of its own.
		autoNameAttempted = false;
		agentTurns = 0;
		const naming = readConfig();
		autoNameTurn = naming.nameOnTurn;
		autoNameModelRef = naming.nameModel;
		// Every reason, not just "startup": a /resume'd old session must be
		// claimed so another window's sweep cannot move it (F15).
		const agentDir = getAgentDir();
		const file = ctx.sessionManager.getSessionFile();
		if (file) await registerLive(agentDir, file).catch(() => {});

		// Auto-sweep only on startup in a dialog-capable run (F7: never delay
		// startup; print/json runs must not start background filesystem work).
		if (!ctx.hasUI) return;
		if (event.reason !== "startup") {
			// The sweep reports config warnings on startup; other starts must not
			// swallow them, or an invalid naming key would be invisible for a month.
			const notify = captureNotify(ctx);
			for (const warning of naming.warnings) notify(warning);
			return;
		}

		const notify = captureNotify(ctx);
		void runSweep(sweepOptions(ctx, notify)).catch((err: unknown) => {
			if (sweepErrorReported) return;
			sweepErrorReported = true;
			notify(`pi-archive: sweep failed: ${errorMessage(err)}`);
		});
	});

	// Automatic naming is opt-in: nameModel set, one attempt per session,
	// at the configured turn, and never over a name the user chose.
	pi.on("agent_settled", (event, ctx) => {
		if (event.aborted) return;
		if (!ctx.hasUI || autoNameAttempted) return;
		agentTurns += 1;
		if (!isNameTurn(agentTurns, autoNameTurn)) return;
		autoNameAttempted = true;
		if (!autoNameModelRef) return;
		try {
			// A renamed session keeps its name; a stale pi API throws here.
			if (pi.getSessionName()) return;
		} catch {
			return;
		}
		void nameNow(pi, ctx, { modelRef: autoNameModelRef, quiet: true }).catch(
			() => {
				// Detached: a failed automatic name must never disturb the session.
			},
		);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const file = ctx.sessionManager.getSessionFile();
		if (file) await unregisterLive(getAgentDir(), file).catch(() => {});
	});
}

function getDefaultSessionDirPath(agentDir: string, cwd: string): string {
	const resolvedCwd = resolve(cwd);
	const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	return resolve(join(agentDir, "sessions", safePath));
}

/** `/pi-archive`: preload the current scope, then run the picker. */
async function openBrowser(ctx: ExtensionCommandContext): Promise<void> {
	const agentDir = getAgentDir();
	const sessionDir = ctx.sessionManager.getSessionDir();
	const activeSessionFile = ctx.sessionManager.getSessionFile();
	const config = readConfig();
	// ReadonlySessionManager omits usesDefaultSessionDir(), though the runtime
	// SessionManager provides it.
	const defaultDirProbe = ctx.sessionManager as typeof ctx.sessionManager & {
		usesDefaultSessionDir?: () => boolean;
	};
	const usesDefaultDir =
		typeof defaultDirProbe.usesDefaultSessionDir === "function"
			? defaultDirProbe.usesDefaultSessionDir()
			: // Mirrors pi 1.11.0 dist/core/session-manager.js getDefaultSessionDirPath.
				resolve(sessionDir) === getDefaultSessionDirPath(agentDir, ctx.cwd);
	const actions = makeActions({
		agentDir,
		cwd: ctx.cwd,
		sessionDir,
		// Same branch as the built-in picker: only the default root recurses
		// into project dirs, so `listAll` must be called with no argument there.
		usesDefaultDir,
		activeSessionFile,
		trashCommand: config.trashCommand,
		listAll: (dir) => SessionManager.listAll(dir),
		isLive: async (path) => (await readLive(agentDir)).has(path),
	});

	// No `waitForIdle`: a command runs mid-run and the picker must appear at once.
	// A pick mid-run switches like the built-in `/resume`: `switchSession` settles
	// and persists the active turn before the old session is replaced.
	// Preload so the first frame is not empty. `actions.load` caches per scope,
	// so the component's own initial load resolves without another disk pass.
	await actions.load("current").catch(() => {});

	const result = await ctx.ui.custom<BrowserResult>(
		(tui, theme, keybindings, done) =>
			new SessionBrowser({
				activePath: activeSessionFile,
				initialScope: "current",
				initialRootsOnly: config.searchRootsOnly,
				theme,
				keybindings: deriveKeybindings(keybindings),
				tui,
				deps: {
					loadScope: actions.load,
					archive: actions.archive,
					unarchive: actions.unarchive,
					remove: actions.remove,
				},
				onSelect: (path) => done({ kind: "select", path }),
				onClose: () => done({ kind: "close" }),
			}),
		{ blocked: { kind: "question", message: "Pick a session to restore" } },
	);

	if (result.kind !== "select") return;
	// `selectSession` returns immediately after `switchSession`: the old ctx is
	// stale from that point on, so the handler must not touch it again.
	await selectSession(
		{
			unarchive: actions.unarchive,
			switchSession: (path) => ctx.switchSession(path),
			notify: (message) => safeNotify(ctx, message, "warning"),
		},
		result.path,
	);
}

/** `/pi-archive sweep`: awaited, and never throws into the handler. */
async function sweepNow(ctx: ExtensionCommandContext): Promise<void> {
	try {
		const report = await runSweep(sweepOptions(ctx, captureNotify(ctx)));
		safeNotify(ctx, formatReport(report), "info");
	} catch (err) {
		safeNotify(
			ctx,
			`pi-archive: sweep failed: ${errorMessage(err)}`,
			"warning",
		);
	}
}

/** Chat model shape derived from the registry, so no pi-ai import is needed. */
type NamingModel = Parameters<
	ExtensionContext["modelRegistry"]["streamSimple"]
>[0];

/**
 * Splits a model reference on the FIRST "/", so model ids that themselves
 * contain "/" (OpenRouter, Ollama) still resolve. Undefined for a reference
 * without a non-empty provider and model.
 */
function resolveModelRef(
	ref: string,
	registry: ExtensionContext["modelRegistry"],
): NamingModel | undefined {
	const slash = ref.indexOf("/");
	if (slash <= 0 || slash === ref.length - 1) return undefined;
	return registry.find(ref.slice(0, slash), ref.slice(slash + 1));
}

/** One provider call: the excerpt in, the model's raw reply out. */
async function generateName(
	ctx: ExtensionContext,
	model: NamingModel,
	excerpt: string,
	userPrompt: string | undefined,
	signal: AbortSignal,
): Promise<string> {
	const message = await ctx.modelRegistry
		.streamSimple(
			model,
			{
				systemPrompt: buildSystemPrompt(userPrompt),
				messages: [{ role: "user", content: excerpt, timestamp: Date.now() }],
			},
			// `sessionId` makes pi-ai add OpenCode's required x-opencode-session
			// routing header; pi's own requests pass the same id. This side request
			// must not touch the live conversation's server-side continuation state.
			{
				signal,
				cacheRetention: "none",
				sessionId: ctx.sessionManager.getSessionId(),
				disableContinuation: true,
			},
		)
		.result();
	// Provider failures resolve as a message with stopReason "error".
	if (message.stopReason === "error")
		throw new Error(message.errorMessage || "provider error");
	if (message.stopReason === "aborted") throw new Error("request aborted");
	if (message.stopReason === "length") throw new Error("name output truncated");
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

interface NameOptions {
	/** Model reference for this run; defaults to `nameModel`. */
	modelRef?: string;
	/** Automatic run: never overwrite an existing name, stay silent unless a name lands. */
	quiet?: boolean;
}

/**
 * `/pi-archive name` and the automatic settled-turn path. Resolves the model,
 * asks it for a title, and applies the same `session_info` entry `/name` writes.
 * Never throws: every failure becomes a notification or silence.
 *
 * Takes the base context type so the `agent_settled` hook can call it; the
 * manual caller waits for idle itself, because only a command context can do that.
 */
async function nameNow(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	opts: NameOptions = {},
): Promise<void> {
	const quiet = opts.quiet === true;
	try {
		const config = readConfig();
		const ref = opts.modelRef ?? config.nameModel;
		const model: NamingModel | undefined =
			ref === undefined
				? (ctx.model as NamingModel | undefined)
				: resolveModelRef(ref, ctx.modelRegistry);
		if (!model) {
			if (!quiet) {
				safeNotify(
					ctx,
					ref === undefined
						? "pi-archive: no session model available, session not named"
						: `pi-archive: model "${ref}" not found, session not named`,
					"warning",
				);
			}
			return;
		}

		const outcome = await nameSession({
			excerpt: buildExcerpt(
				conversationFor(ctx.sessionManager.buildSessionProjection().messages),
			),
			generate: (excerpt, signal) =>
				generateName(ctx, model, excerpt, config.userPrompt, signal),
			getCurrentName: () => pi.getSessionName(),
			overwrite: !quiet,
			setSessionName: (name) => pi.setSessionName(name),
		});

		if (outcome.kind === "named") {
			safeNotify(
				ctx,
				`pi-archive (${model.provider}/${model.id}): named this session "${outcome.name}"`,
				"info",
			);
			return;
		}
		if (quiet) return;
		if (outcome.kind === "empty") {
			safeNotify(ctx, "pi-archive: nothing to name yet", "warning");
			return;
		}
		if (outcome.kind === "failed") {
			safeNotify(ctx, `pi-archive: naming failed: ${outcome.error}`, "warning");
		}
	} catch (error) {
		if (!quiet) {
			safeNotify(
				ctx,
				`pi-archive: naming failed: ${errorMessage(error)}`,
				"warning",
			);
		}
	}
}
