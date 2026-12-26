import type { ModuleJobs } from "@/lib/jobs";
import { generateImage, runImageJob } from "./image";
import { bucketProblem, createVideoTask, downloadVideo, getVideoTask, runVideoJob, VIDEO_BUCKET } from "./video";

export const jobs: ModuleJobs = {
  handlers: {
    "studio.video": (job, db) => runVideoJob(db, job, {
      env: process.env,
      bucketProblem: () => bucketProblem(db),
      create: (key, content) => createVideoTask(key, content),
      task: (key, id) => getVideoTask(key, id),
      download: (url) => downloadVideo(url),
      upload: (path, bytes) => db.storage.from(VIDEO_BUCKET).upload(path, bytes, { contentType: "video/mp4", upsert: true }),
    }),
    "studio.image": (job, db) => runImageJob(db, job, {
      env: process.env,
      generate: (key, content) => generateImage(key, content),
      upload: (path, bytes) => db.storage.from("private-files").upload(path, bytes, { contentType: "image/png", upsert: true }),
    }),
  },
};
