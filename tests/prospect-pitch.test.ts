import { describe, expect, it } from "vitest";
import { pitchFor } from "../src/modules/prospecting/pitch";

describe("argumento e mensagem por segmento", () => {
  it("devolve argumento, 3 opções e mensagem com o nome da empresa para cada segmento da Prioridade A", () => {
    for (const segment of ["Eventos e brindes corporativos", "Indústrias", "Tecnologia", "Construtoras", "Redes de franquias"]) {
      const pitch = pitchFor(segment);
      expect(pitch).not.toBeNull();
      expect(pitch!.options).toHaveLength(3);
      expect(pitch!.message("Empresa Teste")).toContain("Empresa Teste");
    }
  });

  it("segmento desconhecido ou nulo não quebra, devolve null", () => {
    expect(pitchFor("Segmento inexistente")).toBeNull();
    expect(pitchFor(null)).toBeNull();
  });
});
