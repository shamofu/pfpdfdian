import type { ConsoleLogLevel } from "../core/types";
import type { PreviewPageState, PreviewZoom } from "../core/previewZoom";
import type { BlockPatchOp } from "./blockDiff";

export type HostToIframeMessage =
	| { type: "pfpdf:zoom"; instanceId: string; mode: PreviewZoom }
	| { type: "pfpdf:jump-page"; instanceId: string; page: number }
	| {
			type: "pfpdf:patch";
			instanceId: string;
			ops: BlockPatchOp[];
			syncCursor?: boolean;
	  }
	| {
			type: "pfpdf:scroll-to-line";
			instanceId: string;
			filePath?: string;
			line: number;
	  }
	| {
			type: "pfpdf:restore-scroll";
			instanceId: string;
			scrollTop?: number;
			scrollRatio?: number;
			sourceFile?: string;
			sourceLine?: number;
	  }
	| {
			type: "pfpdf:query-scroll";
			instanceId: string;
	  };

export type IframeToHostMessage =
	| ({ type: "pfpdf:page-state"; instanceId: string } & PreviewPageState)
	| {
			type: "pfpdf:ready";
			instanceId: string;
	  }
	| {
			type: "pfpdf:console";
			instanceId: string;
			level: ConsoleLogLevel;
			message: string;
			timestamp: number;
	  }
	| {
			type: "pfpdf:error";
			instanceId: string;
			message: string;
			stack?: string;
			line?: number;
			column?: number;
			timestamp: number;
	  }
	| {
			type: "pfpdf:inverse-sync";
			instanceId: string;
			filePath: string;
			line: number;
	  }
	| {
			type: "pfpdf:scroll-state";
			instanceId: string;
			scrollTop: number;
			scrollRatio: number;
			sourceFile?: string;
			sourceLine?: number;
	  }
	| {
			type: "pfpdf:patch-applied";
			instanceId: string;
			opCount: number;
	  };
