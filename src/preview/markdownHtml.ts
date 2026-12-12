export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export function escapeHtmlAttr(value: string): string {
	return escapeHtml(value).replace(/'/g, "&#39;");
}

export const RAW_SCRIPT_RE = /<script\b/i;
