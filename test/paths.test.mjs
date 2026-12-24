import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createExtensionRuntime } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider, getKeybindings } from "@earendil-works/pi-tui";

const { loadExtensions } = await import(new URL("./core/extensions/loader.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const root = mkdtempSync(join(tmpdir(), "pi-inline-paths-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
const cwd = join(root, "workspace");
for (const folder of ["pi-plannotator-inbox-trim", "pi-simple-team", "plannotator", "simple-editor-stash"]) mkdirSync(join(root, "dev", folder), { recursive: true });
for (const folder of ["docs", "node_modules/@types/bun-node"]) mkdirSync(join(cwd, folder), { recursive: true });
for (const file of ["README.md", "notes (draft).md", "old-plan.md"]) writeFileSync(join(cwd, "docs", file), "");
mkdirSync(join(root, "trimmed", "pi-plannotator-inbox-trim"), { recursive: true });
for (const folder of [".hidden-plan", "my plan", "real_plan"]) mkdirSync(join(cwd, "odd", folder), { recursive: true });
for (const folder of ["go-pl-a=b", "go-pl two", "pl-pl"]) mkdirSync(join(cwd, "ends", folder), { recursive: true });
for (const file of [".plan", "old-plan.md", "notes.plan"]) writeFileSync(join(cwd, "odd", file), "");
symlinkSync(join(cwd, "odd", "real_plan"), join(cwd, "odd", "linked-plan"));
symlinkSync(join(cwd, "odd", "missing"), join(cwd, "odd", "broken-plan"));

let install, createEditor;
before(async () => {
	assert.equal(homedir(), root, "The fixture home must be the one Pi expands ~ to");
	const { extensions, errors } = await loadExtensions([fileURLToPath(new URL("../index.ts", import.meta.url))], cwd, undefined, createExtensionRuntime());
	assert.deepEqual(errors, []);
	const ui = { addAutocompleteProvider: (factory) => { install = factory; }, getEditorComponent: () => createEditor, setEditorComponent: (factory) => { createEditor = factory; }, theme: { fg: (_color, text) => text } };
	await extensions[0].handlers.get("session_start")[0]({ type: "session_start", reason: "startup" }, { cwd, hasUI: true, mode: "tui", ui });
});
after(() => rmSync(root, { recursive: true }));

const models = ["anthropic/claude-opus-5-5", "anthropic/opus-latest"].map((value) => ({ value, label: value.split("/")[1] }));
const pi = () => new CombinedAutocompleteProvider([
	{ name: "usr-local" },
	{ name: "model", getArgumentCompletions: (typed) => models.filter((model) => model.value.includes(typed.split("/").at(-1))) },
], cwd);
const ask = (provider, text, force = false) => provider.getSuggestions([text], 0, text.length, { signal: new AbortController().signal, force });

/** Ask after every character, as the editor does while its menu is open. */
async function type(provider, text) {
	let suggestions;
	for (let end = 1; end <= text.length; end += 1) suggestions = await ask(provider, text.slice(0, end));
	return suggestions;
}
const labels = (suggestions) => suggestions?.items.map((item) => item.label) ?? null;

test("a path offers the names that contain the typed text anywhere, after Pi's own matches", async () => {
	const provider = install(pi());
	const text = "look at ~/dev/pl";
	const suggestions = await type(provider, text);
	assert.deepEqual(labels(suggestions), ["plannotator/", "pi-plannotator-inbox-trim/", "pi-simple-team/", "simple-editor-stash/"]);
	const completed = provider.applyCompletion([text], 0, text.length, suggestions.items[1], suggestions.prefix);
	assert.equal(completed.lines[0], "look at ~/dev/pi-plannotator-inbox-trim/");

	assert.deepEqual(labels(await type(provider, "~/trimmed/ANNOT")), ["pi-plannotator-inbox-trim/"], "It must not need a match of Pi's own");
	assert.deepEqual(labels(await type(provider, "~/dev/inbox-tr")), ["pi-plannotator-inbox-trim/"]);
	assert.deepEqual(labels(await type(provider, "ends/pl")), ["pl-pl/", "go-pl two/", "go-pl-a=b/"], "Each name must appear once");
});

test("hidden files, spaces and symlinks are offered as in Pi's own list", async () => {
	const own = new Map((await ask(pi(), "odd/")).items.map((item) => [item.label, item]));
	const suggestions = await type(install(pi()), "odd/plan");
	assert.deepEqual(labels(suggestions), [".hidden-plan/", "linked-plan/", "my plan/", "real_plan/", ".plan", "broken-plan", "notes.plan", "old-plan.md"]);
	for (const item of suggestions.items) assert.deepEqual(item, own.get(item.label));
	assert.deepEqual(labels(await type(install(pi()), "odd/.pl")), [".plan", "notes.plan"]);

	const quoted = '"odd/pl';
	const inQuotes = await type(install(pi()), quoted);
	const item = inQuotes.items.find(({ label }) => label === "my plan/");
	assert.equal(install(pi()).applyCompletion([quoted], 0, quoted.length, item, inQuotes.prefix).lines[0], '"odd/my plan/"');
});

for (const text of [
	"~/dev/zz", "~/missing/pl", "https://example.com/pl", "ends/pl two", '"ends/" pl', "ends/pl-a=b", "/usr/local", "/model anthropic/op", "  /model anthropic/op", "@~/dev/pl", "plan", "~/dev/",
]) {
	test(`Pi's own answer stays as it is for ${text}`, async () => {
		assert.deepEqual(await type(install(pi()), text), await type(pi(), text));
	});
}

test("an @ file search keeps Pi's own matches and runs once per key", async () => {
	const asked = [];
	const fileSearch = { getSuggestions: async (_lines, _line, column) => {
		asked.push(column);
		return column === 5 ? { prefix: "@odd/", items: [{ value: "@odd/my-plan", label: "my-plan" }] } : null;
	} };
	assert.equal(await type(install(fileSearch), "@odd/pl"), null);
	assert.deepEqual(asked.slice(-7), [1, 2, 3, 4, 5, 6, 7]);
	assert.deepEqual(labels(await type(install(pi()), "node_modules/@types/node")), ["bun-node/"], "A folder that starts with @ is not a file search");
});

const [enter, tab, escape] = ["\r", "\t", "\x1b"];
/** Press keys in Pi's own editor: a special key at once, other text letter by letter. */
async function press(...keys) {
	const plain = (text) => text;
	const selectList = { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain };
	const editor = createEditor({ requestRender() {}, terminal: { rows: 40, columns: 120 } }, { borderColor: plain, selectList }, getKeybindings());
	const sent = [];
	editor.onSubmit = (text) => sent.push(text);
	editor.setAutocompleteProvider(install(pi()));
	for (const key of keys.flatMap((text) => [enter, tab, escape].includes(text) ? [text] : [...text])) {
		editor.handleInput(key);
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	return { menu: editor.isShowingAutocomplete() ? editor.autocompleteList.items.map((item) => item.label) : null, sent, text: editor.getText() };
}

for (const message of ["The plan goes in docs/.", "The plan goes in docs/...", "Write docs/plan.", "Write it (in docs/draft)", "Compare docs/-", "Write docs/draft "]) {
	test(`Enter sends "${message}"`, async () => {
		assert.deepEqual(await press(message, enter), { menu: null, sent: [message.trim()], text: "" });
	});
}

test("a space closes a Tab menu of later matches, so Enter sends", async () => {
	assert.deepEqual((await press("see ~/de", enter, "annot", tab, " ", enter)).sent, ["see ~/dev/annot"]);
});

test("in a folder picked from the menu, Tab finds a later match", async () => {
	const picked = ["see ~/de", enter];
	assert.equal((await press(...picked, "annot", tab)).text, "see ~/dev/annot", "Two names match, so Tab must open a menu");
	assert.deepEqual((await press(...picked, "annot", tab)).menu, ["pi-plannotator-inbox-trim/", "plannotator/"]);
	assert.equal((await press(...picked, "trim", tab)).text, "see ~/dev/pi-plannotator-inbox-trim/");
	assert.deepEqual((await press(...picked, tab, "pl")).menu, ["plannotator/", "pi-plannotator-inbox-trim/", "pi-simple-team/", "simple-editor-stash/"], "Typing in Tab's menu must keep the later matches");
});

test("Tab still accepts Pi's single match at once", async () => {
	assert.equal((await press("~/de", enter, "pl", tab)).text, "~/dev/plannotator/");
	assert.equal((await press("~/dev/pl", escape, tab)).text, "~/dev/plannotator/");
});
