import { describe, expect, it } from "vitest";
import { advanceTelevision } from "../src/renderer/summer/television-state";

describe("Summer 电视状态机", () => {
  it("计数归零后保持 30% / 20% / 50% 分支", () => {
    const idle = {
      current: "character33ReadingIdleVideo" as const,
      readingLoopCount: 1,
    };

    expect(advanceTelevision(idle, 0.29)).toEqual({
      current: "character33FlipBookVideo",
      readingLoopCount: 3,
    });
    expect(advanceTelevision(idle, 0.3)).toEqual({
      current: "character33RubEyesVideo",
      readingLoopCount: 5,
    });
    expect(advanceTelevision(idle, 0.49)).toEqual({
      current: "character33RubEyesVideo",
      readingLoopCount: 5,
    });
    expect(advanceTelevision(idle, 0.5)).toEqual({
      current: "character33ReadingIdleVideo",
      readingLoopCount: 0,
    });
  });

  it("分支和放下电话视频结束后回到默认视频并保留计数", () => {
    expect(
      advanceTelevision(
        {
          current: "character33FlipBookVideo",
          readingLoopCount: 3,
        },
        0.9,
      ),
    ).toEqual({
      current: "character33ReadingIdleVideo",
      readingLoopCount: 3,
    });

    expect(
      advanceTelevision(
        {
          current: "character33PutDownPhoneVideo",
          readingLoopCount: 0,
        },
        0.1,
      ),
    ).toEqual({
      current: "character33FlipBookVideo",
      readingLoopCount: 3,
    });
  });
});
