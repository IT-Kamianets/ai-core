import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';

export interface GpuInfo {
	name: string;
	vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';
	/** Video memory in bytes, when it could be read. */
	vramBytes?: number;
}

/** The agent host, so a provider can recommend a model that fits. */
export interface SystemInfo {
	os: { platform: NodeJS.Platform; arch: string; release: string };
	cpu: { model: string; cores: number };
	memory: { totalBytes: number; freeBytes: number };
	/** Free and total space on the disk of `path`. */
	disk: { path: string; freeBytes: number; totalBytes: number } | null;
	gpus: GpuInfo[];
	/** Apple silicon: the GPU shares the main memory. */
	unifiedMemory: boolean;
}

/** Runs a program and returns its output, or null when it is missing, fails or is too slow. */
export type CommandRunner = (file: string, args: string[]) => Promise<string | null>;

const runCommand: CommandRunner = (file, args) =>
	new Promise((resolve) => {
		execFile(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? null : stdout));
	});

const vendorOf = (name: string): GpuInfo['vendor'] => {
	const n = name.toLowerCase();
	if (n.includes('nvidia') || n.includes('geforce') || n.includes('quadro') || n.includes('rtx')) return 'nvidia';
	if (n.includes('amd') || n.includes('radeon')) return 'amd';
	if (n.includes('intel')) return 'intel';
	if (n.includes('apple')) return 'apple';
	return 'other';
};

/** NVIDIA cards report exact memory through nvidia-smi on every OS. */
async function nvidiaGpus(run: CommandRunner): Promise<GpuInfo[]> {
	const out = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
	if (!out) return [];
	return out
		.trim()
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => {
			const [name, mib] = line.split(',').map((s) => s.trim());
			return { name, vendor: 'nvidia' as const, ...(Number(mib) ? { vramBytes: Number(mib) * 1024 * 1024 } : {}) };
		});
}

async function otherGpus(platform: NodeJS.Platform, run: CommandRunner): Promise<GpuInfo[]> {
	if (platform === 'win32') {
		const out = await run('powershell.exe', [
			'-NoProfile',
			'-Command',
			'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress',
		]);
		if (!out) return [];
		try {
			const list = [JSON.parse(out)].flat() as Array<{ Name?: string; AdapterRAM?: number }>;
			// AdapterRAM is a 32-bit value: above 4 GB it is wrong, so only trust smaller values.
			return list
				.filter((g) => g.Name)
				.map((g) => ({
					name: g.Name!,
					vendor: vendorOf(g.Name!),
					...(g.AdapterRAM && g.AdapterRAM > 0 && g.AdapterRAM < 4 * 1024 ** 3 - 1 ? { vramBytes: g.AdapterRAM } : {}),
				}));
		} catch {
			return [];
		}
	}
	if (platform === 'darwin') {
		const out = await run('system_profiler', ['SPDisplaysDataType', '-json']);
		if (!out) return [];
		try {
			const items = (JSON.parse(out).SPDisplaysDataType ?? []) as Array<{ sppci_model?: string; _name?: string }>;
			return items.map((g) => {
				const name = g.sppci_model ?? g._name ?? 'GPU';
				return { name, vendor: vendorOf(name) };
			});
		} catch {
			return [];
		}
	}
	const out = await run('lspci', []);
	if (!out) return [];
	return out
		.split(/\r?\n/)
		.filter((line) => /VGA|3D controller|Display controller/i.test(line))
		.map((line) => {
			const name = line.replace(/^.*?(VGA compatible controller|3D controller|Display controller):\s*/i, '').trim();
			return { name, vendor: vendorOf(name) };
		});
}

/** Returns the OS, CPU, GPU, RAM and free disk of the agent host. Never throws; unknown parts are left out. */
export async function detectSystem(options: { diskPath?: string; run?: CommandRunner } = {}): Promise<SystemInfo> {
	const run = options.run ?? runCommand;
	const platform = os.platform();
	const cpus = os.cpus();
	const diskPath = options.diskPath ?? os.homedir();

	let disk: SystemInfo['disk'] = null;
	try {
		const s = await statfs(diskPath);
		disk = { path: diskPath, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
	} catch {
		disk = null;
	}

	const nvidia = await nvidiaGpus(run);
	const others = (await otherGpus(platform, run)).filter((g) => !(g.vendor === 'nvidia' && nvidia.length));
	const appleSilicon = platform === 'darwin' && os.arch() === 'arm64';
	const gpus = [...nvidia, ...others];
	if (appleSilicon && !gpus.some((g) => g.vendor === 'apple')) gpus.push({ name: cpus[0]?.model ?? 'Apple GPU', vendor: 'apple' });

	return {
		os: { platform, arch: os.arch(), release: os.release() },
		cpu: { model: cpus[0]?.model?.trim() ?? 'unknown', cores: cpus.length },
		memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
		disk,
		gpus,
		unifiedMemory: appleSilicon,
	};
}
