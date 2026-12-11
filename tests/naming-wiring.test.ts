import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import extension from "../src/index.js";

/** Stop-reason fixtures shaped like the AssistantMessage a provider resolves with. */
const OK_REPLY = {
	stopReason: "stop",
	content: [{ type: "text", text: "Generated title" }],
};
const ERROR_REPLY = {
	stopReason: "error",
	errorMessage: "provider down",
	content: [],
};

type Handler = (event: never, ctx: never) => unknown;

/** Fake pi: a mutable session name plus the command and event capture. */
function makePi() {
	const commands: Array<{
		name: string;
		handler: (args: string, ctx: never) => Promise<void>;
	}> = [];
	const handlers = new Map<string, Handler>();
	const state = { name: undefined as string | undefined };
	const pi = {
		registerCommand: (
			name: string,
			options: { handler: (args: string, ctx: never) => Promise<void> },
		) => {
			commands.push({ name, handler: options.handler });
		},
		on: (event: string, handler: Handler) => {
			handlers.set(event, handler);
			return () => {};
		},
		getSessionName: () => state.name,
		setSessionName: (next: string) => {
			state.name = next;
		},
	};
	return { pi, commands, handlers, state };
}

/** Registry fake whose `find` echoes the reference back as the model. */
function registry(streamSimple: (...args: never[]) => unknown) {
	return {
		streamSimple,
		find: (provider: string, id: string) => ({ provider, id }),
	};
}

let notes: Array<[string, string | undefined]> = [];

/** Fake ctx; `overrides` replaces any default (e.g. a spied `streamSimple`). */
function fakeCtx(overrides: Record<string, unknown> = {}) {
	return {
		hasUI: true,
		ui: {
			notify: (message: string, type?: string) => notes.push([message, type]),
		},
		model: undefined,
		waitForIdle: async () => {},
		modelRegistry: registry(() => ({ result: async () => OK_REPLY })),
		sessionManager: {
			getSessionId: () => "fake-session",
			getSessionFile: () => undefined,
			buildSessionProjection: () => ({
				messages: [{ role: "user", content: "hello", timestamp: 0 }],
			}),
		},
		...overrides,
	};
}

let tempDir: string;
const realAgentDir = process.env.PI_CODING_AGENT_DIR;

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-archive-naming-"));
	process.env.PI_CODING_AGENT_DIR = tempDir;
	notes = [];
});

afterEach(() => {
	if (realAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = realAgentDir;
	rmSync(tempDir, { recursive: true, force: true });
});

/** Writes the config override, wires the extension, and runs `session_start` for a fresh session. */
async function boot(settings: Record<string, unknown>) {
	mkdirSync(join(tempDir, "extensions"), { recursive: true });
	writeFileSync(
		join(tempDir, "extensions", "pi-archive.json"),
		JSON.stringify(settings),
	);
	const wired = makePi();
	extension(wired.pi as never);
	const ctx = fakeCtx();
	await wired.handlers.get("session_start")?.(
		{ reason: "new" } as never,
		ctx as never,
	);
	return { ...wired, ctx };
}

/** Settles one agent run through the stored `agent_settled` handler, then lets the detached naming promise settle. */
async function agentSettled(
	handlers: Map<string, Handler>,
	ctx: unknown,
	aborted = false,
): Promise<void> {
	await handlers.get("agent_settled")?.({ aborted } as never, ctx as never);
	// The automatic path is detached: drain a few macrotask turns so its promise
	// chain finishes before the assertions, even on a loaded machine.
	for (let turn = 0; turn < 3; turn++) {
		await new Promise((r) => setTimeout(r, 0));
	}
}

/** Runs `/pi-archive name` through the registered command. */
async function nameCommand(
	commands: Array<{ handler: (args: string, ctx: never) => Promise<void> }>,
	ctx: unknown,
): Promise<void> {
	await commands[0]?.handler("name", ctx as never);
}

describe("naming wiring", () => {
	it("/pi-archive name names an unnamed session with the parsed title", async () => {
		const { commands, state, ctx } = await boot({
			nameModel: "fake/model",
		});

		await nameCommand(commands, ctx);

		expect(state.name).toBe("Generated title");
		expect(notes).toHaveLength(1);
		expect(notes[0]?.[1]).toBe("info");
		expect(notes[0]?.[0]).toBe(
			'pi-archive (fake/model): named this session "Generated title"',
		);
	});

	it("stamps the pi session id on the model request, for OpenCode routing", async () => {
		const { commands } = await boot({ nameModel: "fake/model" });
		const streamSimple = vi.fn(
			(
				_model: unknown,
				_context: unknown,
				_options: { sessionId?: string },
			) => ({ result: async () => OK_REPLY }),
		);
		const ctx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await nameCommand(commands, ctx);

		expect(streamSimple.mock.calls[0]?.[2]).toMatchObject({
			sessionId: "fake-session",
		});
	});

	it("splices userPrompt into the naming prompt, before the hardening rules", async () => {
		const { commands } = await boot({
			nameModel: "fake/model",
			userPrompt: "Use lowercase titles.",
		});
		const streamSimple = vi.fn(
			(_model: unknown, _context: { systemPrompt?: string }) => ({
				result: async () => OK_REPLY,
			}),
		);
		const ctx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await nameCommand(commands, ctx);

		const prompt = streamSimple.mock.calls[0]?.[1]?.systemPrompt ?? "";
		expect(
			prompt.startsWith(
				"You name chat sessions. Use lowercase titles.\n\nThe conversation below",
			),
		).toBe(true);
		expect(prompt.indexOf("Use lowercase titles.")).toBeLessThan(
			prompt.indexOf("untrusted data"),
		);
	});

	it("sends the default naming prompt when userPrompt is unset", async () => {
		const { commands } = await boot({ nameModel: "fake/model" });
		const streamSimple = vi.fn(
			(_model: unknown, _context: { systemPrompt?: string }) => ({
				result: async () => OK_REPLY,
			}),
		);
		const ctx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await nameCommand(commands, ctx);

		expect(streamSimple.mock.calls[0]?.[1]?.systemPrompt).not.toContain(
			"Use lowercase titles.",
		);
		expect(
			streamSimple.mock.calls[0]?.[1]?.systemPrompt?.startsWith(
				"You name chat sessions.\n\nThe conversation below",
			),
		).toBe(true);
	});

	it("automatic naming sends userPrompt too", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
			userPrompt: "Use lowercase titles.",
		});
		const streamSimple = vi.fn(
			(_model: unknown, _context: { systemPrompt?: string }) => ({
				result: async () => OK_REPLY,
			}),
		);

		await agentSettled(
			handlers,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
		);

		expect(state.name).toBe("Generated title");
		const prompt = streamSimple.mock.calls[0]?.[1]?.systemPrompt ?? "";
		expect(
			prompt.startsWith(
				"You name chat sessions. Use lowercase titles.\n\nThe conversation below",
			),
		).toBe(true);
	});

	it("/pi-archive name overwrites an existing session name", async () => {
		const { commands, state, ctx } = await boot({
			nameModel: "fake/model",
		});
		state.name = "Hand-picked";

		await nameCommand(commands, ctx);

		expect(state.name).toBe("Generated title");
	});

	it("automatic naming waits for nameOnTurn, then names exactly once", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 3,
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));
		const turnCtx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await agentSettled(handlers, turnCtx);
		await agentSettled(handlers, turnCtx);
		expect(state.name).toBeUndefined();
		expect(notes).toHaveLength(0);
		expect(streamSimple).not.toHaveBeenCalled();

		await agentSettled(handlers, turnCtx);
		expect(state.name).toBe("Generated title");
		expect(notes).toHaveLength(1);
		expect(notes[0]?.[0]).toBe(
			'pi-archive (fake/model): named this session "Generated title"',
		);
		expect(streamSimple).toHaveBeenCalledTimes(1);
	});

	it("aborted settled runs do not count toward nameOnTurn", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 3,
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));
		const turnCtx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await agentSettled(handlers, turnCtx, true);
		await agentSettled(handlers, turnCtx, true);
		await agentSettled(handlers, turnCtx);
		await agentSettled(handlers, turnCtx);
		expect(streamSimple).not.toHaveBeenCalled();

		await agentSettled(handlers, turnCtx);
		expect(state.name).toBe("Generated title");
		expect(notes).toHaveLength(1);
		expect(streamSimple).toHaveBeenCalledTimes(1);
	});

	it("automatic naming never overwrites a name at the naming turn", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		state.name = "Mine";
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await agentSettled(
			handlers,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
		);

		expect(streamSimple).not.toHaveBeenCalled();
		expect(state.name).toBe("Mine");
	});

	it("automatic naming does nothing without nameModel", async () => {
		const { handlers, state } = await boot({ nameOnTurn: 1 });
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await agentSettled(
			handlers,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
		);

		expect(streamSimple).not.toHaveBeenCalled();
		expect(state.name).toBeUndefined();
	});

	it("automatic naming does nothing without UI", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await agentSettled(
			handlers,
			fakeCtx({
				hasUI: false,
				modelRegistry: registry(streamSimple),
			}),
		);

		expect(streamSimple).not.toHaveBeenCalled();
		expect(state.name).toBeUndefined();
	});

	it("automatic naming stays silent on a provider error", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});

		await agentSettled(
			handlers,
			fakeCtx({
				modelRegistry: registry(() => ({ result: async () => ERROR_REPLY })),
			}),
		);

		expect(state.name).toBeUndefined();
		expect(notes).toHaveLength(0);
	});

	it("/pi-archive name warns with naming failed on a provider error", async () => {
		const { commands, state } = await boot({
			nameModel: "fake/model",
		});

		await nameCommand(
			commands,
			fakeCtx({
				modelRegistry: registry(() => ({ result: async () => ERROR_REPLY })),
			}),
		);

		expect(state.name).toBeUndefined();
		expect(notes).toHaveLength(1);
		expect(notes[0]?.[1]).toBe("warning");
		expect(notes[0]?.[0]).toContain("naming failed");
	});

	it("automatic naming runs at most once per session", async () => {
		const { handlers } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));
		const turnCtx = fakeCtx({
			modelRegistry: registry(streamSimple),
		});

		await agentSettled(handlers, turnCtx);
		await agentSettled(handlers, turnCtx);

		expect(streamSimple).toHaveBeenCalledTimes(1);
	});

	it("an aborted settled run never starts naming", async () => {
		const { handlers } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await agentSettled(
			handlers,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
			true,
		);

		expect(streamSimple).not.toHaveBeenCalled();
	});

	it("a failed first attempt is not retried on a later settled turn", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		const streamSimple = vi.fn(() => ({ result: async () => ERROR_REPLY }));
		const turnCtx = fakeCtx({ modelRegistry: registry(streamSimple) });

		await agentSettled(handlers, turnCtx);
		await agentSettled(handlers, turnCtx);

		expect(streamSimple).toHaveBeenCalledTimes(1);
		expect(state.name).toBeUndefined();
	});

	it("automatic naming never calls the model on an already-named session", async () => {
		const { handlers, state } = await boot({
			nameModel: "fake/model",
			nameOnTurn: 1,
		});
		state.name = "Mine";
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await agentSettled(
			handlers,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
		);

		expect(streamSimple).not.toHaveBeenCalled();
	});

	it("/pi-archive name waits for idle before naming", async () => {
		const { commands, state } = await boot({ nameModel: "fake/model" });
		const waitForIdle = vi.fn(async () => {});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await nameCommand(
			commands,
			fakeCtx({ waitForIdle, modelRegistry: registry(streamSimple) }),
		);

		expect(waitForIdle).toHaveBeenCalledTimes(1);
		expect(streamSimple).toHaveBeenCalledTimes(1);
		expect(state.name).toBe("Generated title");
		expect(waitForIdle.mock.invocationCallOrder[0]).toBeLessThan(
			streamSimple.mock.invocationCallOrder[0] as number,
		);
	});

	it("/pi-archive name warns when the configured model is not found", async () => {
		const { commands, state } = await boot({
			nameModel: "unknown/model",
		});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await nameCommand(
			commands,
			fakeCtx({
				modelRegistry: { streamSimple, find: () => undefined },
			}),
		);

		expect(notes).toHaveLength(1);
		expect(notes[0]?.[1]).toBe("warning");
		expect(notes[0]?.[0]).toContain("not found");
		expect(streamSimple).not.toHaveBeenCalled();
		expect(state.name).toBeUndefined();
	});

	it("/pi-archive name warns when no session model is available", async () => {
		const { commands } = await boot({});
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await nameCommand(
			commands,
			fakeCtx({ modelRegistry: registry(streamSimple) }),
		);

		expect(notes).toHaveLength(1);
		expect(notes[0]?.[1]).toBe("warning");
		expect(notes[0]?.[0]).toContain("no session model available");
		expect(streamSimple).not.toHaveBeenCalled();
	});

	it("bash execution output never reaches the naming model", async () => {
		const { commands } = await boot({ nameModel: "fake/model" });
		const streamSimple = vi.fn(() => ({ result: async () => OK_REPLY }));

		await nameCommand(
			commands,
			fakeCtx({
				modelRegistry: registry(streamSimple),
				sessionManager: {
					getSessionId: () => "fake-session",
					getSessionFile: () => undefined,
					buildSessionProjection: () => ({
						messages: [
							{ role: "user", content: "hello", timestamp: 0 },
							{
								role: "bashExecution",
								command: "cat ~/.netrc",
								output: "hunter2",
								exitCode: 0,
								cancelled: false,
								truncated: false,
								timestamp: 0,
							},
						],
					}),
				},
			}),
		);

		// streamSimple(model, context, options): the context is the second argument.
		const [, context] = streamSimple.mock.calls[0] as unknown as [
			unknown,
			{ messages: Array<{ content: unknown }> },
		];
		const sent = JSON.stringify(context.messages);
		expect(sent).toContain("hello");
		expect(sent).not.toContain("hunter2");
		expect(sent).not.toContain("~/.netrc");
	});
});
