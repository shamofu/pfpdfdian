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
	while (Date.now() < deadline) {
		const value = await getValue();
		if (value) return value;
		await delay(100);
	}
	throw new Error(`Timed out: ${description}`);
}
