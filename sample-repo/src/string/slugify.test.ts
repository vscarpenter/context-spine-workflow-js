import { describe, expect, it } from "vitest";
import { slugify } from "./slugify.js";

describe("slugify", () => {
  it("lowercases words", () => {
    expect(slugify("Hello World")).toBe("hello-world");
  });

  it("trims surrounding whitespace", () => {
    expect(slugify("  Hello World  ")).toBe("hello-world");
  });

  it("replaces non-alphanumeric characters with hyphens", () => {
    expect(slugify("foo@bar!baz")).toBe("foo-bar-baz");
  });

  it("collapses consecutive hyphens into one", () => {
    expect(slugify("foo---bar")).toBe("foo-bar");
  });

  it("strips leading and trailing hyphens", () => {
    expect(slugify("--hello-world--")).toBe("hello-world");
  });

  it("returns 'untitled' for all-symbol input", () => {
    expect(slugify("!!!")).toBe("untitled");
  });

  it("returns 'untitled' for empty string", () => {
    expect(slugify("")).toBe("untitled");
  });

  it("handles mixed whitespace and symbols", () => {
    expect(slugify("  hello @# world  ")).toBe("hello-world");
  });
});
