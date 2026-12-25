import { describe, expect, it } from "vitest";
import { formatBytes } from "./BackupPage";

describe("formatBytes", () => {
  it("formats bytes, kilobytes, and megabytes cleanly", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1_572_864)).toBe("1.50 MB");
  });
});
