import { describe, expect, it } from "vitest";
import { approxOccasionDate, isoTimestamp } from "@/modules/radar/text";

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

describe("approxOccasionDate", () => {
  it("reconhece mês e ano, sem inventar o dia (primeiro dia do mês, marcado como aproximado)", () => {
    expect(approxOccasionDate("inauguração oficial prevista para março de 2027")).toEqual({ occursOn: "2027-03-01", precision: "month", label: "março de 2027" });
    expect(approxOccasionDate("prevê inaugurar três unidades em janeiro de 2027")).toEqual({ occursOn: "2027-01-01", precision: "month", label: "janeiro de 2027" });
  });
  it("reconhece trimestre e ano", () => {
    expect(approxOccasionDate("previsto para o 1º trimestre de 2027")).toEqual({ occursOn: "2027-01-01", precision: "quarter", label: "1º trimestre de 2027" });
    expect(approxOccasionDate("quarto trimestre de 2026")).toEqual({ occursOn: "2026-10-01", precision: "quarter", label: "quarto trimestre de 2026" });
  });
  it("num intervalo de meses, usa o início do intervalo", () => {
    expect(approxOccasionDate("obras entre março e junho de 2027")).toMatchObject({ occursOn: "2027-03-01", precision: "month" });
  });
  it("sem mês, trimestre nem ano reconhecível, devolve null (não inventa nada)", () => {
    expect(approxOccasionDate("em breve")).toBeNull();
    expect(approxOccasionDate("ainda este ano")).toBeNull();
    expect(approxOccasionDate("")).toBeNull();
  });
});
