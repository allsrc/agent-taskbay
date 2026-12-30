import { expect, it } from "vitest";
import { loadArtifactCleanup } from "./maintenance";

it("deletes unused files unless told to only report them", () => {
  expect(loadArtifactCleanup({})).toBe("on");
  expect(loadArtifactCleanup({ A2A_ARTIFACT_CLEANUP: " " })).toBe("on");
  expect(loadArtifactCleanup({ A2A_ARTIFACT_CLEANUP: "report" })).toBe("report");
  expect(() => loadArtifactCleanup({ A2A_ARTIFACT_CLEANUP: "off" })).toThrow("use on or report");
});
