import type { BannerEntry, BannerRef } from "../../src/types";

export interface CheckDataOptions {
  readonly clean: boolean;
  readonly manifestOnly: boolean;
}

export interface ManifestRecord {
  readonly file: string;
  readonly entries: BannerEntry[];
}

export interface ManifestContext {
  readonly manifests: ManifestRecord[];
  readonly refs: Array<{
    readonly manifestFile: string;
    readonly entryDate: string;
    readonly ref: BannerRef;
  }>;
}

export interface ValidationIssue {
  readonly kind: string;
  readonly path: string;
  readonly message: string;
  readonly manifestFile?: string;
  readonly refId?: string;
}

export interface StepResult {
  readonly name: string;
  readonly checked: number;
  readonly issues: ValidationIssue[];
  readonly durationMs: number;
}

export interface CleanResult {
  readonly apply: boolean;
  readonly foundDirectories: string[];
  readonly removedDirectories: string[];
  readonly errors: ValidationIssue[];
  readonly durationMs: number;
}
