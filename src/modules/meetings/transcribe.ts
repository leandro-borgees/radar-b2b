/** Adaptador de transcrição (API oficial da OpenAI). Sem chave e modelo no ambiente, fica "não configurado". */
import { json, type Fetch } from "@/modules/ads/http";
import { AUDIO, isUnclear, parseTranscript, type AudioMime, type Segment } from "./transcript";

export function transcriptionConfig(env: Record<string, string | undefined>) {
  return env.OPENAI_API_KEY && env.OPENAI_TRANSCRIBE_MODEL ? { apiKey: env.OPENAI_API_KEY, model: env.OPENAI_TRANSCRIBE_MODEL } : null;
}
export type TranscriptionConfig = NonNullable<ReturnType<typeof transcriptionConfig>>;

const clock = (s: number) => new Date(Math.max(0, s) * 1000).toISOString().slice(11, 19);
type Response = { text?: string; segments?: { start?: number; speaker?: string; text?: string; avg_logprob?: number }[] };

export async function transcribe(f: Fetch, cfg: TranscriptionConfig, bytes: Uint8Array, mime: AudioMime): Promise<Segment[]> {
  const form = new FormData();
  form.set("file", new Blob([bytes as BlobPart], { type: mime }), `reuniao.${AUDIO[mime]}`);
  form.set("model", cfg.model);
  // Cada família de modelo aceita um formato; só os dois primeiros trazem horário.
  if (cfg.model.includes("diarize")) { form.set("response_format", "diarized_json"); form.set("chunking_strategy", "auto"); }
  else form.set("response_format", cfg.model.startsWith("whisper") ? "verbose_json" : "json");
  const res = await json<Response>(f, "https://api.openai.com/v1/audio/transcriptions",
    { method: "POST", headers: { Authorization: `Bearer ${cfg.apiKey}` }, body: form });
  const segments = (res.segments ?? []).flatMap((s): Segment[] => {
    const text = String(s.text ?? "").trim().slice(0, 1000);
    return text ? [{
      at: s.start === undefined ? null : clock(s.start), speaker: s.speaker ?? null, text,
      unclear: isUnclear(text) || (s.avg_logprob ?? 0) < -1,
    }] : [];
  });
  if (segments.length) return segments;
  return parseTranscript(String(res.text ?? "").replace(/([.!?])\s+/g, "$1\n"));
}

/** Custo só com duração lida do arquivo e tarifa informada na configuração (centavos de real por minuto). */
export function estimateTranscription(seconds: number | null | undefined, env: Record<string, string | undefined>) {
  const rate = Number(env.TRANSCRIBE_COST_CENTS_PER_MINUTE);
  return { seconds: seconds ?? null, cents: seconds && rate > 0 ? Math.ceil((seconds * rate) / 60) : null };
}
