import { describe, expect, it } from "vitest";

import {
  canSpeakIn,
  expressionSpeechText,
  htmlToSpeechText,
  isNoveltyVoice,
} from "@/utils/speech";

describe("htmlToSpeechText", () => {
  it("strips html tags", () => {
    expect(htmlToSpeechText("<p>Hello <strong>world</strong></p>")).toBe(
      "Hello world",
    );
  });
});

describe("expressionSpeechText", () => {
  it("reads only the bold expression, not the usage note", () => {
    expect(
      expressionSpeechText("<strong>See you then.</strong><br><em>casual</em>"),
    ).toBe("See you then.");
  });

  it("falls back to the whole text when nothing is bold", () => {
    expect(expressionSpeechText("<p>See you</p>")).toBe("See you");
  });
});

describe("canSpeakIn", () => {
  it("skips Chinese text for a non-Chinese voice", () => {
    expect(canSpeakIn("表达等待:漫长甚至没有尽头", "en-US")).toBe(false);
  });

  it("reads Chinese text with a Chinese voice", () => {
    expect(canSpeakIn("到时见", "zh-CN")).toBe(true);
  });

  it("reads Latin text with any voice", () => {
    expect(canSpeakIn("long, if not endless", "en")).toBe(true);
  });
});

describe("isNoveltyVoice", () => {
  it("flags Apple's novelty voices", () => {
    expect(isNoveltyVoice("Bells")).toBe(true);
    expect(isNoveltyVoice("Bad News")).toBe(true);
  });

  it("keeps real voices", () => {
    expect(isNoveltyVoice("Samantha")).toBe(false);
    expect(isNoveltyVoice("Daniel")).toBe(false);
    expect(isNoveltyVoice("Eddy (English (United States))")).toBe(false);
  });
});
