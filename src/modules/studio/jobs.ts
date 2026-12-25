import type { ModuleJobs } from "@/lib/jobs";
import { generateImage, runImageJob } from "./image";

export const jobs: ModuleJobs = {
  handlers: {
    "studio.image": (job, db) => runImageJob(db, job, {
      env: process.env,
      generate: (key, content) => generateImage(key, content),
      upload: (path, bytes) => db.storage.from("private-files").upload(path, bytes, { contentType: "image/png", upsert: true }),
    }),
  },
};
