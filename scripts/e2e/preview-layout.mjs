import assert from "node:assert/strict";
import { waitFor } from "./timing.mjs";

function formatRect(rect) {
	if (!rect) return "null";
	return `[left=${rect.left.toFixed(1)}, top=${rect.top.toFixed(1)}, right=${rect.right.toFixed(1)}, bottom=${rect.bottom.toFixed(1)}, ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}]`;
}

export async function assertFooterUnobstructed(previewRoot) {
	for (const label of ["Live", "PDF", "Zoom and pages", "Build PDF", "Toggle build log", "Preview options"]) {
		const button = previewRoot.getByRole("button", { name: label, exact: true });
		const reachable = await button.evaluate(el => {
			const rect = el.getBoundingClientRect();
			const hit = el.ownerDocument.elementFromPoint(
				rect.left + rect.width / 2, rect.top + rect.height / 2,
			);
			return rect.height > 0 && rect.width > 0 && el.contains(hit);
		});
		assert.ok(reachable, `Expected ${label} to be reachable above the Obsidian status bar.`);
	}
}

export async function selectZoom(previewRoot, percent) {
	await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
	const field = previewRoot.getByRole("spinbutton", { name: "Zoom percent" });
	if (percent === "fit-width") {
		await previewRoot.getByRole("button", { name: "Fit width", exact: true }).click();
	} else {
		await field.fill(String(percent));
		await field.press("Enter");
	}
	if (await field.isVisible()) await field.press("Escape");
}

export async function checkPageLayout(previewRoot, pages, viewport, screenshot) {
	const count = await pages.count();
	assert.ok(count >= 6, `Expected at least six page sheets, got ${count}`);
	const available = await viewport.evaluate(el => el.clientWidth);
	// A4 portrait at 100% is 210 mm in CSS pixels for both renderers.
	const paperWidth = 210 * 96 / 25.4;
	for (const columns of [2, 3, 1]) {
		// Aim inside the interval rather than at a wrap boundary; an iframe can
		// have a scrollbar independent of the surrounding Obsidian pane.
		const percent = columns === 1 ? "fit-width" :
			Math.max(10, Math.floor(((available - 24) / (columns + 0.35) - 8) * 100 / paperWidth));
		await selectZoom(previewRoot, percent);
		await waitFor(async () => {
			const positions = await pages.evaluateAll(elements => elements.map(el => {
				const rect = el.getBoundingClientRect();
				return { number: Number(el.dataset.pageNumber), x: rect.left, y: rect.top };
			}));
			if (positions.length !== count || positions.some((p, i) => p.number !== i + 1)) return false;
			const row = positions.filter(p => Math.abs(p.y - positions[0].y) < 2);
			return row.length === columns && row.every((p, i) => !i || p.x > row[i - 1].x);
		}, 15_000, `${columns} pages in the first row at ${percent}`);
		if (columns === 3) {
			await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
			const input = previewRoot.getByRole("spinbutton", { name: "Page number" });
			await input.fill("5");
			await input.press("Enter");
			if (await input.isVisible()) await input.press("Escape");
			await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
			assert.equal(await input.inputValue(), "5", "The requested page stays selected inside its row.");
			await input.press("Escape");
			await screenshot();
		} else if (columns === 1) {
			const target = await pages.nth(4).boundingBox();
			const bounds = await viewport.boundingBox();
			assert.ok(target && bounds && target.y < bounds.y + bounds.height && target.y + target.height > bounds.y,
				"Page 5 should remain in view after returning to fit width.");
		}
	}
}

export async function assertDrawerBodyClearOfStatusBar(previewRoot, contextLabel) {
	await previewRoot.locator(".pfpdfdian-drawer-container").evaluate(element =>
		Promise.allSettled(element.getAnimations().map(animation => animation.finished)));
	const result = await previewRoot.evaluate((root) => {
		const doc = root.ownerDocument;
		const toRect = (r) => ({
			top: r.top,
			right: r.right,
			bottom: r.bottom,
			left: r.left,
			width: r.width,
			height: r.height,
		});
		const body = root.querySelector(".pfpdfdian-drawer-body");
		const bodyStyle = body ? doc.defaultView?.getComputedStyle(body) : null;
		const bodyHidden = !body || body.hidden || bodyStyle?.display === "none";
		const containerRect = toRect(root.getBoundingClientRect());
		const bodyRect = body ? toRect(body.getBoundingClientRect()) : null;

		let statusBarRect = null;
		const statusBar = doc.querySelector(".status-bar");
		if (statusBar) {
			const statusStyle = doc.defaultView?.getComputedStyle(statusBar);
			const isVisible =
				!statusStyle ||
				(statusStyle.display !== "none" &&
					statusStyle.visibility !== "hidden" &&
					statusStyle.visibility !== "collapse");
			if (isVisible) {
				const rect = statusBar.getBoundingClientRect();
				if (rect.width > 0 && rect.height > 0) {
					statusBarRect = toRect(rect);
				}
			}
		}

		const horizontalOverlap = statusBarRect
			? Math.min(containerRect.right, statusBarRect.right) -
				Math.max(containerRect.left, statusBarRect.left)
			: 0;

		return {
			hasBody: Boolean(body),
			bodyHidden,
			containerRect,
			bodyRect,
			statusBarRect,
			horizontallyOverlapsStatusBar: horizontalOverlap > 0,
		};
	});

	assert.ok(
		result.hasBody,
		`${contextLabel}: expected .pfpdfdian-drawer-body to exist.`,
	);
	assert.equal(
		result.bodyHidden,
		false,
		`${contextLabel}: expected .pfpdfdian-drawer-body to be visible when drawer is expanded.`,
	);
	assert.ok(
		result.bodyRect && result.bodyRect.width > 0 && result.bodyRect.height > 0,
		`${contextLabel}: expected .pfpdfdian-drawer-body to have non-zero dimensions, got ${formatRect(result.bodyRect)}.`,
	);

	if (result.statusBarRect && result.horizontallyOverlapsStatusBar) {
		assert.ok(
			result.bodyRect.bottom <= result.statusBarRect.top + 1,
			`${contextLabel}: .pfpdfdian-drawer-body bottom (${result.bodyRect.bottom.toFixed(1)}) extends behind visible .status-bar top (${result.statusBarRect.top.toFixed(1)}); body=${formatRect(result.bodyRect)}, statusBar=${formatRect(result.statusBarRect)}, container=${formatRect(result.containerRect)}.`,
		);
	}
}
