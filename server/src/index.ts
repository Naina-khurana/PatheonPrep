import { createApp } from "./app.js";
import { config } from "./config.js";
import { loadRubric, RubricError } from "./pipeline/rubric.js";
import { store } from "./store.js";
import { Worker } from "./worker.js";

const worker = new Worker(2);
const app = createApp(worker);

app.listen(config.port, () => {
  console.log(`Video Review server on ${config.publicBaseUrl}  (data in ${config.dataDir})`);
  console.log(`CORS origins: ${config.webOrigins.join(", ")}`);
  if (!config.groqApiKey) {
    console.warn("GROQ_API_KEY is not set. Reviews will fail at the transcription step until it is. See server/.env.example.");
  } else {
    console.log(`Transcription: Groq ${config.groqModel}`);
  }
  if (config.judgeModel && config.judgeApiKey) {
    console.log(`Judge: ${config.judgeModel} at ${new URL(config.judgeEndpoint).host}`);
  } else {
    console.warn("The judge isn't configured (JUDGE_MODEL / JUDGE_API_KEY). Reviews will fail at the feedback step. See server/.env.example.");
  }
  if (!config.judgeRubricsJson) {
    try {
      loadRubric(config.judgeRubricFile);
      console.log(`Rubric: ${config.judgeRubricFile}`);
    } catch (e) {
      const problems = e instanceof RubricError ? e.problems : [String(e)];
      console.warn(`The rubric can't be used, so feedback will fail until it's fixed:\n  ${problems.join("\n  ")}`);
    }
  }
  if (!process.env.SIGNING_SECRET) console.warn("SIGNING_SECRET is not set. Upload and playback links stop working when the server restarts.");
  worker.resume();
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    store.flush();
    process.exit(0);
  });
}
