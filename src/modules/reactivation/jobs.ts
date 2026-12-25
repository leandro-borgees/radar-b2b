import type { ModuleJobs } from "@/lib/jobs";

// Os passos da sequência são processados pela frente WhatsApp (whatsapp_sequence_step); nada é enfileirado aqui.
export const jobs: ModuleJobs = { handlers: {} };
