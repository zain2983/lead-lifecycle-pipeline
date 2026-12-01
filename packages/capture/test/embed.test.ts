import { describe, expect, it } from "vitest";
import { decodeEmbedValue, embedValues, encodeEmbedValue, hiddenAttribute } from "../src/index.ts";

/** The embed library's own reading of `data-tf-hidden`, as in its `transformRecord`. */
function readByLibrary(attribute: string): Record<string, string> {
  const placeholder = "%ESCAPED_COMMA%";
  return Object.fromEntries(
    attribute
      .replace(/\\,/g, placeholder)
      .split(",")
      .filter(Boolean)
      .map((pair) => pair.replace(placeholder, ","))
      .flatMap((pair) => {
        const match = pair.match(/^([^=]+)=(.*)$/);
        return match ? [[match[1]?.trim() ?? "", match[2] ?? ""]] : [];
      }),
  );
}

describe("Typeform hidden fields", () => {
  it("round-trips commas, backslashes, percent signs and equals signs", () => {
    const value = "a,b,c\\,d=e%2C f%";
    const attribute = hiddenAttribute(null, { utm_term: value, gclid: "Gc-AbC_1" });
    const read = readByLibrary(attribute);
    expect(read.gclid).toBe("Gc-AbC_1");
    expect(decodeEmbedValue(read.utm_term ?? "")).toBe(value);
    expect(decodeEmbedValue(encodeEmbedValue("ends with \\"))).toBe("ends with \\");
  });

  it("keeps the owner's pairs, replaces ours and leaves out empty values", () => {
    const owners = "plan=pro,note=a\\,b";
    const first = hiddenAttribute(`${owners},gclid=old`, { gclid: "new", fbclid: "" });
    expect(first).toBe(`${owners},gclid=new`);
    expect(hiddenAttribute(first, { gclid: "new" })).toBe(first);
    expect(hiddenAttribute(first, {})).toBe(owners);
  });

  it("sends ad identifiers to the other domain only with ad_storage", () => {
    const values = {
      gclid: "g",
      fbc: "fb.1.1.x",
      utm_source: "ads",
      page_url: "https://a.example.com/p?gclid=g&utm_source=ads",
      landing_url: "https://a.example.com/?gclid=g",
      consent_ad_storage: "denied",
    };
    expect(embedValues(values, true)).toBe(values);
    expect(embedValues(values, false)).toEqual({
      utm_source: "ads",
      page_url: "https://a.example.com/p",
      landing_url: "https://a.example.com/",
      consent_ad_storage: "denied",
    });
  });
});
