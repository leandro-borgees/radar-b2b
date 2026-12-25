/** Geometria e textos da simulação. Sem DOM, para o navegador e os testes. */
export const MOCKUP_MAX_SIDE = 1600;
export const MOCKUP_STAMP = "SIMULAÇÃO";
export const MOCKUP_WARNING = "Simulação digital. Cor, tamanho e posição dependem de validação de produção.";

export function canvasSize(width: number, height: number) {
  const scale = Math.min(1, MOCKUP_MAX_SIDE / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** x e y são o centro do logo e `size` a largura, todos em % da foto. A proporção do logo é mantida. */
export function logoBox(canvas: { width: number; height: number }, logo: { width: number; height: number }, at: { x: number; y: number; size: number }) {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const width = (canvas.width * clamp(at.size, 5, 80)) / 100;
  const height = (width * logo.height) / logo.width;
  return {
    x: Math.round((canvas.width * clamp(at.x, 0, 100)) / 100 - width / 2),
    y: Math.round((canvas.height * clamp(at.y, 0, 100)) / 100 - height / 2),
    width: Math.round(width), height: Math.round(height),
  };
}
