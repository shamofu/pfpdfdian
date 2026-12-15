import * as fs from "node:fs";
import * as path from "node:path";

/** Watch parent directories so replacing a file atomically also invalidates it. */
export function watchFiles(files: ReadonlySet<string>, changed: () => void) {
	const directories = new Map<string, Set<string>>();
	const matchName = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
	for (const file of files) {
		let child = file;
		let dir = path.dirname(child);
		while (dir !== child && !fs.existsSync(dir)) {
			child = dir;
			dir = path.dirname(dir);
		}
		const children = directories.get(dir) ?? new Set<string>();
		children.add(matchName(path.basename(child)));
		directories.set(dir, children);
	}
	const watchers: fs.FSWatcher[] = [];
	let closed = false;
	const close = () => {
		closed = true;
		for (const watcher of watchers) watcher.close();
	};
	const invalidate = () => {
		if (closed) return;
		close();
		changed();
	};
	for (const [dir, children] of directories) {
		try {
			const watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
				if (!name || children.has(matchName(name))) invalidate();
			});
			watcher.on("error", invalidate);
			watchers.push(watcher);
		} catch {
			continue;
		}
	}
	return { close, complete: watchers.length === directories.size };
}
