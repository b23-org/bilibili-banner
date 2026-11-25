import type { LogoAnalysis } from "../grab/core/logo-matcher";

export interface CleanLogoOptions {
  port?: number;
  targetYear?: string;
}

export interface CandidateLogoItem {
  year: string;
  fileName: string;
  relativePublicPath: string;
  absolutePath: string;
  representativeBannerId: string | null;
  analysis: LogoAnalysis;
  similarityToStandard: number | null;
  knownVariant: boolean;
  isCentered: boolean;
  centerTag: string;
  bboxStr: string;
}

export interface ClusterGroup {
  groupId: number;
  members: CandidateLogoItem[];
}

export interface YearScanResult {
  year: string;
  standardSrc: string | null;
  standardFileName: string | null;
  standardDetails?: LogoDetails;
  totalLogos: number;
  whiteLogos: number;
  candidates: CandidateLogoItem[];
  clusterGroups?: ClusterGroup[];
}

export type ReviewAction = "pending" | "standard" | "preserve" | "replace";

export interface ReviewDecision {
  year: string;
  fileName: string;
  action: ReviewAction;
  source?: "rule";
}

export interface ReviewDraft {
  revision: string;
  decisions: ReviewDecision[];
}

export interface ApplySummary {
  references: number;
  archived: number;
  preserved: number;
  standards: number;
  backup: string;
}

export interface LogoDetails {
  width: number;
  height: number;
  bbox: string;
  center: string;
}

export interface ReviewCandidate extends LogoDetails {
  fileName: string;
  centered: boolean;
  similarity: number | null;
  knownVariant: boolean;
  bannerId: string | null;
  group: number | null;
}

export interface ReviewYear {
  year: string;
  standardSrc: string | null;
  standardDetails?: LogoDetails;
  totalLogos: number;
  candidates: ReviewCandidate[];
}

export interface ReviewState {
  revision: string;
  version: number;
  draft: ReviewDraft;
  stale: boolean;
  scanError: string;
  years: ReviewYear[];
}
