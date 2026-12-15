import { setTimeout as delay } from "node:timers/promises";

export async function bounded(promise, timeoutMs, description) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`Timed out: ${description}`)),
					timeoutMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

export async function waitFor(getValue, timeoutMs, description) {
	const deadline = Date.now() + timeoutMs;
	for (let remaining = timeoutMs; remaining > 0; remaining = deadline - Date.now()) {
		const value = await getValue(remaining);
		if (value) return value;
		const pause = Math.min(100, deadline - Date.now());
		if (pause > 0) await delay(pause);
	}
	throw new Error(`Timed out: ${description}`);
}
