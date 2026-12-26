/** Transcrição em segundo plano e descarte das reuniões com retenção vencida. */
import type { ModuleJobs } from "@/lib/jobs";
import { purgeExpired, runTranscription } from "./service";
import { transcriptionConfig } from "./transcribe";

export const jobs: ModuleJobs = {
  handlers: {
    "meeting.transcribe": async (job, db) => {
      await runTranscription(db, job.workspace_id!, String(job.payload.meetingId), transcriptionConfig(process.env), fetch);
    },
  },
  schedule: async (db) => { await purgeExpired(db); },
};
