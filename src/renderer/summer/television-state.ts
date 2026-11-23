export type TelevisionVideoKey =
  | "character33ReadingIdleVideo"
  | "character33PutDownPhoneVideo"
  | "character33FlipBookVideo"
  | "character33RubEyesVideo";

export interface TelevisionState {
  readonly current: TelevisionVideoKey;
  readonly readingLoopCount: number;
}

/**
 * Official Summer television transition:
 * - idle counts down;
 * - a non-idle clip returns to idle;
 * - count zero retries the 30% / 20% / 50% branch on every idle ending.
 */
export function advanceTelevision(
  state: TelevisionState,
  randomValue: number,
): TelevisionState {
  let current: TelevisionVideoKey = state.current;
  let readingLoopCount = state.readingLoopCount;

  if (current === "character33ReadingIdleVideo") {
    readingLoopCount = Math.max(0, readingLoopCount - 1);
  } else {
    current = "character33ReadingIdleVideo";
  }

  if (readingLoopCount === 0) {
    if (randomValue < 0.3) {
      return {
        current: "character33FlipBookVideo",
        readingLoopCount: 3,
      };
    }
    if (randomValue < 0.5) {
      return {
        current: "character33RubEyesVideo",
        readingLoopCount: 5,
      };
    }
  }

  return { current, readingLoopCount };
}
