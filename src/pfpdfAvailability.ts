import { watchFiles } from "./core/watchFiles";
import { t } from "./i18n";
import { resolveInstalledPfpdf } from "./pdf/pfpdfCommand";

/** One installation and set of file watchers shared by all preview panes. */
export class PfpdfAvailability {
	private command?: string;
	private installed?: { readonly directory: string };
	private error?: string;
	private pending?: Promise<boolean>;
	private watch?: ReturnType<typeof watchFiles>;
	private disposed = false;

	constructor(private readonly configuredCommand: () => string, private readonly changed: () => void) {}

	get current(): boolean {
		return this.command === this.configuredCommand();
	}

	get installation() {
		return this.current ? this.installed : undefined;
	}

	get directory(): string | undefined {
		return this.installation?.directory;
	}

	get reason(): string {
		if (this.current && this.error) return this.error;
		return t("Checking the pfpdf installation…", "pfpdf のインストール先を確認しています…");
	}

	/** Keep ordinary edits free of CLI lookups while the installation is watched. */
	async forPreview(): Promise<string | undefined> {
		if (!this.current || (this.directory && !this.watch?.complete)) await this.check();
		return this.directory;
	}

	check(): Promise<boolean> {
		if (this.disposed) return Promise.resolve(false);
		const command = this.configuredCommand();
		if (this.pending && this.current) return this.pending;
		if (!this.current) {
			this.command = command;
			this.invalidate();
		}
		const files = new Set<string>();
		const request = resolveInstalledPfpdf(command, undefined, files).then(
			({ directory }) => ({ directory, error: undefined }),
			(error: unknown) => ({ directory: undefined, error: error instanceof Error ? error.message : String(error) }),
		).then(({ directory, error }) => {
			if (request !== this.pending) return false;
			this.pending = undefined;
			if (!this.current) return false;
			this.watch?.close();
			const changedDirectory = directory !== this.installed?.directory;
			const notify = changedDirectory || error !== this.error;
			if (changedDirectory) this.installed = directory ? { directory } : undefined;
			this.error = error;
			this.watch = directory ? watchFiles(files, () => {
				this.invalidate();
				void this.check();
			}) : undefined;
			if (notify) this.changed();
			return Boolean(directory);
		});
		this.pending = request;
		return request;
	}

	private invalidate(): void {
		this.pending = undefined;
		this.watch?.close();
		this.watch = undefined;
		const wasAvailable = Boolean(this.installed);
		this.installed = undefined;
		this.error = undefined;
		if (wasAvailable && !this.disposed) this.changed();
	}

	dispose(): void {
		this.disposed = true;
		this.invalidate();
	}
}
