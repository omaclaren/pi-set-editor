import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

type EditorSource = "default" | "custom";

type EditorDefinition = {
	name: string;
	command: string;
	aliases?: string[];
};

type EditorEntry = {
	name: string;
	command: string;
	source: EditorSource;
	aliases: string[];
	available: boolean;
	resolvedPath?: string;
};

type ActiveEditor = {
	name: string;
	command: string;
};

type StoredConfig = {
	active?: ActiveEditor;
	customEditors: Record<string, string>;
};

const DEFAULT_EDITORS: EditorDefinition[] = [
	{ name: "micro", command: "micro" },
	{ name: "nvim", command: "nvim", aliases: ["neovim"] },
	{ name: "vim", command: "vim" },
	{ name: "hx", command: "hx", aliases: ["helix"] },
	{ name: "nano", command: "nano" },
	{ name: "emacs", command: "emacs -nw" },
	{ name: "zed", command: "zed --wait" },
	{ name: "code", command: "code --wait", aliases: ["vscode"] },
	{ name: "code-insiders", command: "code-insiders --wait", aliases: ["vscode-insiders"] },
	{ name: "cursor", command: "cursor --wait" },
	{ name: "windsurf", command: "windsurf --wait" },
	{ name: "codium", command: "codium --wait", aliases: ["vscodium"] },
	{ name: "subl", command: "subl -w", aliases: ["sublime"] },
];

const SUBCOMMANDS = new Set([
	"help",
	"pick",
	"list",
	"discover",
	"find",
	"current",
	"add",
	"remove",
	"reset",
]);

const CONFIG_PATH = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "set-editor.json");

function defaultConfig(): StoredConfig {
	return {
		customEditors: {},
	};
}

function normalizeName(value: string): string {
	return value.trim().toLowerCase();
}

function stripQuotes(value: string): string {
	if (
		(value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
		(value.startsWith("'") && value.endsWith("'") && value.length >= 2)
	) {
		return value.slice(1, -1);
	}
	return value;
}

function splitTokens(input: string): string[] {
	const tokens = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
	if (!tokens) return [];
	return tokens.map((token) => stripQuotes(token).trim()).filter((token) => token.length > 0);
}

function parseCommandSpec(spec: string): { command: string; args: string[] } | null {
	const tokens = splitTokens(spec);
	if (tokens.length === 0) return null;

	const [command, ...args] = tokens;
	if (!command) return null;

	return { command, args };
}

function isExecutablePath(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function findOnPath(command: string): string | undefined {
	if (!command) return undefined;

	if (command.includes("/")) {
		return isExecutablePath(command) ? command : undefined;
	}

	const pathValue = process.env.PATH ?? "";
	for (const segment of pathValue.split(delimiter)) {
		const dir = segment.trim();
		if (!dir) continue;
		const fullPath = join(dir, command);
		if (isExecutablePath(fullPath)) return fullPath;
	}

	return undefined;
}

function resolveCommand(commandSpec: string): { available: boolean; resolvedPath?: string } {
	const parsed = parseCommandSpec(commandSpec);
	if (!parsed) return { available: false };

	const resolvedPath = findOnPath(parsed.command);
	if (!resolvedPath) return { available: false };
	return { available: true, resolvedPath };
}

function normalizeCustomEditors(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};

	const out: Record<string, string> = {};
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		const name = normalizeName(key);
		if (!name) continue;
		if (typeof raw !== "string") continue;
		const command = raw.trim();
		if (!command) continue;
		out[name] = command;
	}
	return out;
}

function normalizeActive(value: unknown): ActiveEditor | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (typeof record.name !== "string" || typeof record.command !== "string") return undefined;

	const name = normalizeName(record.name);
	const command = record.command.trim();
	if (!name || !command) return undefined;
	return { name, command };
}

function readConfig(): StoredConfig {
	try {
		const raw = readFileSync(CONFIG_PATH, "utf-8");
		if (raw.trim().length === 0) return defaultConfig();

		const parsed = JSON.parse(raw) as Record<string, unknown>;
		return {
			active: normalizeActive(parsed.active),
			customEditors: normalizeCustomEditors(parsed.customEditors),
		};
	} catch {
		return defaultConfig();
	}
}

function writeConfig(config: StoredConfig): { ok: true } | { ok: false; error: string } {
	try {
		mkdirSync(dirname(CONFIG_PATH), { recursive: true });
		writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
		return { ok: true };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

function buildEditors(config: StoredConfig): EditorEntry[] {
	const byName = new Map<string, EditorEntry>();

	for (const editor of DEFAULT_EDITORS) {
		const name = normalizeName(editor.name);
		const aliases = (editor.aliases ?? []).map((alias) => normalizeName(alias)).filter((alias) => alias.length > 0);
		byName.set(name, {
			name,
			command: editor.command,
			source: "default",
			aliases,
			available: false,
		});
	}

	for (const [rawName, rawCommand] of Object.entries(config.customEditors)) {
		const name = normalizeName(rawName);
		if (!name) continue;
		const command = rawCommand.trim();
		if (!command) continue;

		byName.set(name, {
			name,
			command,
			source: "custom",
			aliases: [],
			available: false,
		});
	}

	const editors: EditorEntry[] = [];
	for (const editor of byName.values()) {
		const resolved = resolveCommand(editor.command);
		editors.push({
			...editor,
			available: resolved.available,
			resolvedPath: resolved.resolvedPath,
		});
	}

	editors.sort((a, b) => a.name.localeCompare(b.name));
	return editors;
}

function findEditorByName(query: string, editors: EditorEntry[]): EditorEntry | undefined {
	const normalized = normalizeName(query);
	if (!normalized) return undefined;

	for (const editor of editors) {
		if (editor.name === normalized) return editor;
		if (editor.aliases.includes(normalized)) return editor;
	}

	return undefined;
}

function getCurrentActive(config: StoredConfig): ActiveEditor | undefined {
	const current = process.env.VISUAL?.trim() || process.env.EDITOR?.trim();
	if (!current) return undefined;

	const editors = buildEditors(config);
	const matched = editors.find((editor) => editor.command === current);
	if (matched) {
		return { name: matched.name, command: matched.command };
	}

	const parsed = parseCommandSpec(current);
	if (!parsed) return undefined;

	const derivedName = normalizeName(basename(parsed.command));
	if (!derivedName) return undefined;
	return { name: derivedName, command: current };
}

function setProcessEditor(command: string): void {
	process.env.VISUAL = command;
	process.env.EDITOR = command;
}

function updateStatus(ctx: ExtensionContext, active: ActiveEditor | undefined): void {
	if (!active) {
		ctx.ui.setStatus("set-editor", undefined);
		return;
	}

	const availability = resolveCommand(active.command).available;
	const suffix = availability ? "" : " (missing from PATH)";
	ctx.ui.setStatus("set-editor", `editor: ${active.name}${suffix}`);
}

function post(pi: ExtensionAPI, content: string): void {
	pi.sendMessage(
		{
			customType: "set-editor",
			content,
			display: true,
		},
		{ triggerTurn: false },
	);
}

function helpText(): string {
	return [
		"**/set-editor**",
		"",
		"Set which editor Ctrl+G uses (`$VISUAL` / `$EDITOR`) for this session.",
		"",
		"Usage:",
		"- `/set-editor` or `/set-editor pick` → pick editor (session-only)",
		"- `/set-editor <name>` → set by name for this session only",
		"- `/set-editor-save` → pick editor and save as default",
		"- `/set-editor list` → show all known editors + availability",
		"- `/set-editor discover` → show only currently available editors",
		"- `/set-editor find <text>` → filter editors by name/command",
		"- `/set-editor add <name> <command...>` → add/update custom editor",
		"- `/set-editor remove <name>` → remove custom editor",
		"- `/set-editor current` → show active/current editor",
		"- `/set-editor reset` → clear saved default editor and custom editors",
		"",
		"Notes:",
		"- `code/cursor/windsurf/zed` use `--wait` in defaults.",
		"- commands are executed directly (no shell); avoid shell syntax like pipes.",
	].join("\n");
}

function formatEditorTable(editors: EditorEntry[], active: ActiveEditor | undefined): string {
	if (editors.length === 0) return "No editors found.";

	const lines = editors.map((editor) => {
		const isActive = active && editor.name === active.name && editor.command === active.command;
		const marker = isActive ? "*" : " ";
		const avail = editor.available ? "✅" : "❌";
		const source = editor.source;
		const pathHint = editor.resolvedPath ? ` @ ${editor.resolvedPath}` : "";
		return `${marker} ${avail} \`${editor.name}\` → \`${editor.command}\` (${source})${pathHint}`;
	});

	return lines.join("\n");
}

function applySelection(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	config: StoredConfig,
	selection: ActiveEditor,
	options?: { persist?: boolean },
): void {
	const persist = options?.persist === true;
	setProcessEditor(selection.command);
	updateStatus(ctx, selection);

	if (!persist) {
		ctx.ui.notify(
			`External editor set to ${selection.name} (${selection.command}) for this session. Use /set-editor-save to persist.`,
			"info",
		);
		return;
	}

	config.active = { ...selection };
	const write = writeConfig(config);

	if (write.ok) {
		ctx.ui.notify(
			`External editor set to ${selection.name} (${selection.command}) and saved. Press Ctrl+G to open it.`,
			"info",
		);
	} else {
		ctx.ui.notify(
			`Editor set for this session, but couldn't save config: ${write.error}.`,
			"warning",
		);
	}
}

async function pickEditor(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	config: StoredConfig,
	options?: { persist?: boolean },
): Promise<void> {
	const editors = buildEditors(config).filter((editor) => editor.available);
	if (editors.length === 0) {
		ctx.ui.notify("No available editors detected on PATH. Use /set-editor add <name> <command>.", "warning");
		return;
	}

	const active = getCurrentActive(config);
	const optionsList = editors.map((editor) => {
		const isActive = active && editor.name === active.name && editor.command === active.command;
		const activeSuffix = isActive ? " (current)" : "";
		return `${editor.name} — ${editor.command}${activeSuffix}`;
	});

	const modeLabel = options?.persist ? "Choose external editor (save default)" : "Choose external editor (session-only)";
	const choice = await ctx.ui.select(modeLabel, optionsList);
	if (!choice) return;

	const index = optionsList.indexOf(choice);
	if (index < 0) return;

	const selected = editors[index];
	if (!selected) return;

	applySelection(pi, ctx, config, { name: selected.name, command: selected.command }, options);
}

function handleList(pi: ExtensionAPI, config: StoredConfig): void {
	const editors = buildEditors(config);
	post(
		pi,
		[
			"### Known editors",
			"",
			formatEditorTable(editors, getCurrentActive(config)),
			"",
			"Tip: `/set-editor` to pick (session-only), `/set-editor-save` to persist, `/set-editor add <name> <command>` to add custom.",
		].join("\n"),
	);
}

function handleDiscover(pi: ExtensionAPI, config: StoredConfig): void {
	const editors = buildEditors(config).filter((editor) => editor.available);
	post(
		pi,
		[
			"### Available editors (detected)",
			"",
			formatEditorTable(editors, getCurrentActive(config)),
		].join("\n"),
	);
}

function handleFind(pi: ExtensionAPI, config: StoredConfig, query: string): void {
	const needle = normalizeName(query);
	if (!needle) {
		post(pi, "Usage: `/set-editor find <text>`");
		return;
	}

	const matches = buildEditors(config).filter((editor) => {
		if (editor.name.includes(needle)) return true;
		if (editor.command.toLowerCase().includes(needle)) return true;
		if (editor.aliases.some((alias) => alias.includes(needle))) return true;
		return false;
	});

	post(
		pi,
		[
			`### Editors matching \`${needle}\``,
			"",
			formatEditorTable(matches, getCurrentActive(config)),
		].join("\n"),
	);
}

function handleCurrent(pi: ExtensionAPI, config: StoredConfig): void {
	const visual = process.env.VISUAL?.trim() || "(unset)";
	const editor = process.env.EDITOR?.trim() || "(unset)";
	const saved = config.active ? `\`${config.active.name}\` → \`${config.active.command}\`` : "(none)";

	post(
		pi,
		[
			"### Current external editor",
			"",
			`- Saved active editor: ${saved}`,
			`- \`$VISUAL\`: \`${visual}\``,
			`- \`$EDITOR\`: \`${editor}\``,
		].join("\n"),
	);
}

function handleAdd(ctx: ExtensionCommandContext, config: StoredConfig, tokens: string[]): void {
	if (tokens.length < 3) {
		ctx.ui.notify("Usage: /set-editor add <name> <command...>", "warning");
		return;
	}

	const name = normalizeName(tokens[1] ?? "");
	if (!name) {
		ctx.ui.notify("Editor name cannot be empty.", "warning");
		return;
	}

	if (SUBCOMMANDS.has(name)) {
		ctx.ui.notify(`'${name}' is reserved as a subcommand. Pick another editor name.`, "warning");
		return;
	}

	const command = tokens.slice(2).join(" ").trim();
	if (!command) {
		ctx.ui.notify("Editor command cannot be empty.", "warning");
		return;
	}

	config.customEditors[name] = command;
	const write = writeConfig(config);
	if (!write.ok) {
		ctx.ui.notify(`Couldn't save custom editor: ${write.error}`, "error");
		return;
	}

	const available = resolveCommand(command).available;
	const availabilityText = available ? "available on PATH" : "not currently on PATH";
	ctx.ui.notify(`Saved editor '${name}' → ${command} (${availabilityText}).`, available ? "info" : "warning");
}

function handleRemove(ctx: ExtensionCommandContext, config: StoredConfig, tokens: string[]): void {
	if (tokens.length < 2) {
		ctx.ui.notify("Usage: /set-editor remove <name>", "warning");
		return;
	}

	const name = normalizeName(tokens[1] ?? "");
	if (!name) {
		ctx.ui.notify("Editor name cannot be empty.", "warning");
		return;
	}

	if (!Object.prototype.hasOwnProperty.call(config.customEditors, name)) {
		ctx.ui.notify(`No custom editor named '${name}'.`, "warning");
		return;
	}

	delete config.customEditors[name];
	if (config.active && config.active.name === name) {
		config.active = undefined;
		updateStatus(ctx, config.active);
	}

	const write = writeConfig(config);
	if (!write.ok) {
		ctx.ui.notify(`Couldn't save config: ${write.error}`, "error");
		return;
	}

	ctx.ui.notify(`Removed custom editor '${name}'.`, "info");
}

function handleReset(ctx: ExtensionCommandContext, config: StoredConfig): void {
	config.customEditors = {};
	config.active = undefined;

	const write = writeConfig(config);
	if (!write.ok) {
		ctx.ui.notify(`Couldn't reset config: ${write.error}`, "error");
		return;
	}

	updateStatus(ctx, undefined);
	ctx.ui.notify("Reset saved active editor and custom editor list.", "info");
}

function trySetByNameOrCommand(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	config: StoredConfig,
	input: string,
	options?: { persist?: boolean },
): void {
	const persist = options?.persist === true;
	const editors = buildEditors(config);
	const byName = findEditorByName(input, editors);
	if (byName) {
		applySelection(pi, ctx, config, { name: byName.name, command: byName.command }, { persist });
		return;
	}

	const asCommand = input.trim();
	const parsed = parseCommandSpec(asCommand);
	if (!parsed) {
		ctx.ui.notify("Invalid command. Use /set-editor help for usage.", "warning");
		return;
	}

	const derivedName = normalizeName(basename(parsed.command));
	if (!derivedName) {
		ctx.ui.notify("Couldn't infer editor name from command.", "warning");
		return;
	}

	if (persist) {
		config.customEditors[derivedName] = asCommand;
	}
	applySelection(pi, ctx, config, { name: derivedName, command: asCommand }, { persist });
}

async function handleSetEditorCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext): Promise<void> {
	const config = readConfig();
	const trimmed = args.trim();
	const tokens = splitTokens(trimmed);

	if (tokens.length === 0) {
		await pickEditor(pi, ctx, config, { persist: false });
		return;
	}

	const sub = normalizeName(tokens[0] ?? "");

	if (sub === "help" || sub === "-h" || sub === "--help" || sub === "?") {
		post(pi, helpText());
		return;
	}

	if (sub === "pick") {
		await pickEditor(pi, ctx, config, { persist: false });
		return;
	}

	if (sub === "save") {
		ctx.ui.notify("Use /set-editor-save (no arguments) to pick and save a default editor.", "info");
		return;
	}

	if (sub === "list") {
		handleList(pi, config);
		return;
	}

	if (sub === "discover") {
		handleDiscover(pi, config);
		return;
	}

	if (sub === "find") {
		handleFind(pi, config, tokens.slice(1).join(" "));
		return;
	}

	if (sub === "current") {
		handleCurrent(pi, config);
		return;
	}

	if (sub === "add") {
		handleAdd(ctx, config, tokens);
		return;
	}

	if (sub === "remove") {
		handleRemove(ctx, config, tokens);
		return;
	}

	if (sub === "reset") {
		handleReset(ctx, config);
		return;
	}

	trySetByNameOrCommand(pi, ctx, config, trimmed, { persist: false });
}

async function handleSetEditorSaveCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext): Promise<void> {
	const config = readConfig();
	if (args.trim().length > 0) {
		ctx.ui.notify("Usage: /set-editor-save", "warning");
		return;
	}
	await pickEditor(pi, ctx, config, { persist: true });
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const config = readConfig();
		if (!config.active) return;

		setProcessEditor(config.active.command);
		updateStatus(ctx, config.active);
	});

	pi.registerCommand("set-editor", {
		description: "Set external editor for Ctrl+G (session-only)",
		handler: async (args, ctx) => {
			await handleSetEditorCommand(pi, args, ctx);
		},
	});

	pi.registerCommand("set-editor-save", {
		description: "Pick and save default external editor for Ctrl+G",
		handler: async (args, ctx) => {
			await handleSetEditorSaveCommand(pi, args, ctx);
		},
	});

	pi.registerCommand("editors", {
		description: "Alias for /set-editor",
		handler: async (args, ctx) => {
			await handleSetEditorCommand(pi, args, ctx);
		},
	});
}
