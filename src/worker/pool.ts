/**
 * Fila com concorrência limitada: cada raia reivindica um job por vez, só quando está livre,
 * para nenhum lease vencer esperando no lote. Jobs do mesmo grupo rodam em ordem, um de cada vez.
 */
export async function runPool<T>(o: {
  lanes: number; maxJobs: number; deadline: number;
  claim: () => Promise<T | undefined>;
  group: (job: T) => string;
  run: (job: T) => Promise<void>;
  release: (job: T) => Promise<void>;
  /** Renova o lease de quem esperou na fila; false = outro processo já o pegou. */
  renew?: (job: T) => Promise<boolean>;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  const tails = new Map<string, Promise<void>>();
  let claimed = 0;
  async function lane() {
    while (claimed < o.maxJobs && now() < o.deadline) {
      claimed++;
      const job = await o.claim();
      if (!job) return;
      const key = o.group(job), before = tails.get(key);
      // Falha de um job não derruba a fila do grupo.
      const done = (before ?? Promise.resolve()).then(async () => {
        if (!before) return o.run(job);
        if (now() >= o.deadline) return o.release(job);
        if (!o.renew || await o.renew(job)) return o.run(job);
      });
      tails.set(key, done.catch(() => {}));
      await done;
    }
  }
  // Espera todas as raias antes de propagar um erro: nenhum job fica rodando depois do ciclo.
  const results = await Promise.allSettled(Array.from({ length: o.lanes }, lane));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw (failed as PromiseRejectedResult).reason;
}
