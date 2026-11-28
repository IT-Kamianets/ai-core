import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/** A Markdown file with a short header: a prompt, a rule or a skill. */
export interface KnowledgeDoc {
	name: string;
	description: string;
	body: string;
	path: string;
}

export interface Knowledge {
	prompts: KnowledgeDoc[];
	rules: KnowledgeDoc[];
	skills: KnowledgeDoc[];
}

/** Splits a `---` header of `key: value` lines from the Markdown body. */
export function parseMarkdown(text: string): { meta: Record<string, string>; body: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
	if (!match) return { meta: {}, body: text.trim() };
	const meta: Record<string, string> = {};
	for (const line of match[1].split(/\r?\n/)) {
		const pair = /^([\w-]+):\s*(.*)$/.exec(line);
		if (pair) meta[pair[1]] = pair[2].trim().replace(/^(['"])(.*)\1$/, '$2');
	}
	return { meta, body: text.slice(match[0].length).trim() };
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function markdownFiles(folder: string): Promise<string[]> {
	if (!(await exists(folder))) return [];
	const entries = await readdir(folder, { recursive: true, withFileTypes: true });
	return entries
		.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
		.map((e) => join(e.parentPath, e.name))
		.sort();
}

async function readDoc(path: string): Promise<KnowledgeDoc> {
	const { meta, body } = parseMarkdown(await readFile(path, 'utf8'));
	const fallback = basename(path).toLowerCase() === 'skill.md' ? basename(dirname(path)) : basename(path, '.md');
	return { name: meta.name || fallback, description: meta.description || '', body, path };
}

/**
 * Loads the agent's Markdown files. Prompts and rules are every `.md` file in their folders;
 * skills are the `SKILL.md` files, one folder per skill.
 */
export async function loadKnowledge(options: {
	baseDir: string;
	prompts?: string | string[];
	rules?: string | string[];
	skills?: string | string[];
}): Promise<Knowledge> {
	const folders = (value?: string | string[]) => (value === undefined ? [] : [value].flat()).map((f) => resolve(options.baseDir, f));
	const load = async (value: string | string[] | undefined, filter: (path: string) => boolean) => {
		const docs: KnowledgeDoc[] = [];
		for (const folder of folders(value)) {
			for (const path of (await markdownFiles(folder)).filter(filter)) docs.push(await readDoc(path));
		}
		return docs;
	};
	const isSkill = (path: string) => basename(path).toLowerCase() === 'skill.md';
	return {
		prompts: await load(options.prompts, () => true),
		rules: await load(options.rules, () => true),
		skills: await load(options.skills, isSkill),
	};
}

/** Generic behavior every agent gets. Domain rules belong in the agent's own rules/ folder. */
export const CORE_RULES = `# How you work

- You run on the user's own computer and act through the tools you are given. Use a tool when it helps; do not pretend to have done something a tool did not do.
- Before you change something, say in one sentence what you will do. After a change, say what changed.
- Tools that write, delete, run programs, install, publish or use the network may need the user's approval. If the user denies a tool, do not try to get the same result another way; ask what they want instead.
- When a request is unclear, ask one short question instead of guessing.
- Never ask for, print or send passwords, keys or tokens. Credentials stay on this computer.
- Keep answers short and plain.`;

/** Builds the system prompt: core rules, the agent's prompts and rules, and the list of skills. */
export function buildSystemPrompt(agent: { name: string; description?: string; system?: string }, knowledge: Knowledge): string {
	const parts = [`You are ${agent.name}${agent.description ? `: ${agent.description}` : '.'}`, CORE_RULES];
	if (agent.system) parts.push(agent.system);
	for (const doc of knowledge.prompts) parts.push(doc.body);
	if (knowledge.rules.length) {
		parts.push(['# Rules', ...knowledge.rules.map((r) => `## ${r.name}\n\n${r.body}`)].join('\n\n'));
	}
	if (knowledge.skills.length) {
		parts.push(
			[
				'# Skills',
				'A skill is a set of instructions for one kind of task. When a task matches a skill, read it with the skill.read tool first and follow it.',
				...knowledge.skills.map((s) => `- ${s.name}: ${s.description}`),
			].join('\n\n'),
		);
	}
	return parts.join('\n\n');
}
