import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bounded, waitFor } from "./timing.mjs";

function observeInput() {
	const events = [];
	globalThis.__pfpdfE2eInput = events;
	const record = event => {
		if (!event.isTrusted) return;
		const target = event.target;
		events.push({
			time: performance.timeOrigin + performance.now(),
			type: event.type,
			target: target.tagName ?? "window",
			x: event.clientX,
			y: event.clientY,
			checked: target.type === "checkbox" ? target.checked : undefined,
			focus: document.activeElement?.tagName,
		});
		if (events.length > 64) events.shift();
	};
	for (const type of ["pointermove", "pointerdown", "pointerup", "click", "change", "focusin", "focusout", "blur"]) {
		window.addEventListener(type, record, true);
	}
}

export async function observePreviewInput(page) {
	await page.addInitScript(observeInput);
	await page.evaluate(observeInput);
}

async function captureCheckboxFailure(preview, resultsDir, action) {
	const page = preview.page();
	const [state, frames] = await Promise.all([
		preview.getByLabel(action.label, { exact: true }).evaluate(input => ({
			checked: input.checked,
			hovered: input.matches(":hover"),
			menuOpen: !input.closest(".pfpdfdian-control-panel").hidden,
			focus: document.activeElement?.tagName,
		}), undefined, { timeout: 500 }).catch(() => null),
		Promise.all(page.frames().map(async (frame, index) => {
			const events = frame.evaluate(start => globalThis.__pfpdfE2eInput?.filter(e => e.time >= start), action.start);
			return {
				frame: frame === page.mainFrame() ? "host" : `iframe-${index}`,
				events: await bounded(events, 1_000, "reading input events").catch(() => null),
			};
		})),
	]);
	await writeFile(join(resultsDir, "checkbox-failure.json"), JSON.stringify({ ...action, state, frames }, null, 2));
}

export async function setPreviewCheckbox(preview, label, checked, resultsDir) {
	const page = preview.page();
	const checkbox = preview.getByRole("checkbox", { name: label, exact: true });
	const start = await page.evaluate(() => performance.timeOrigin + performance.now());
	try {
		await preview.getByRole("button", { name: "Preview options" }).click();
		const hovered = checkbox.and(preview.locator("input:hover"));
		await waitFor(async remaining => {
			await checkbox.hover({ timeout: remaining });
			return hovered.isVisible();
		}, 3_000, `pointer over "${label}"`);
		await checkbox.setChecked(checked);
		assert.equal(await checkbox.isChecked(), checked, label);
	} catch (error) {
		await Promise.allSettled([
			captureCheckboxFailure(preview, resultsDir, { label, checked, start, error: error.message }),
			page.screenshot({ path: join(resultsDir, "checkbox-failure.png"), timeout: 5_000 }),
		]);
		throw error;
	}
}
