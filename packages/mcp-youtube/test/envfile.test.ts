import { describe, expect, it } from "vitest";

import { parseEnvFile } from "../src/envfile.js";

describe("parseEnvFile", () => {
  it("reads KEY=value lines, skipping comments and blanks and removing quotes", () => {
    const text = "# comment\n\nA=1\r\nB = \"two words\"\nC='x=y'\nbroken\n=nokey\n";
    expect(parseEnvFile(text)).toEqual({ A: "1", B: "two words", C: "x=y" });
  });
});
