import { describe, expect, it } from "vitest";
import { isoTimestamp } from "@/modules/radar/text";

describe("isoTimestamp", () => {
  it("aceita um timestamp ISO completo com fuso", () => {
    expect(isoTimestamp("2027-01-01T14:49:30.123Z")).toBe("2027-01-01T14:49:30.123Z");
    expect(isoTimestamp("2027-01-01T14:49:30+00:00")).toBe("2027-01-01T14:49:30+00:00");
  });
  it("recusa data sem hora, texto livre e valor que não é string", () => {
    expect(isoTimestamp("2027-01-01")).toBeNull();
    expect(isoTimestamp("qualquer coisa' or 1=1--")).toBeNull();
    expect(isoTimestamp(123)).toBeNull();
    expect(isoTimestamp(undefined)).toBeNull();
  });
});
