# PatheonPrep

AI feedback on high school debate speeches. A student submits a video (upload, in-browser recording, or YouTube link) and gets an overall score, category scores and timestamped notes that jump the video to each moment. Teachers see their students' reviews.

The client provided the frontend (`web/src/VideoReview.tsx`). We built the backend, transcription and AI analysis. Requirements are in `docs/PRD.md`.

## Setup

Requires **Node 20+**, **ffmpeg** and **yt-dlp** (Mac `brew install ffmpeg yt-dlp`, Windows `winget install ffmpeg yt-dlp`).

```bash
git clone https://github.com/Naina-khurana/PatheonPrep.git
cd PatheonPrep
cd server && npm install && cd ..
cd web && npm install && cd ..
cp server/.env.example server/.env
cp web/.env.example web/.env.local
```

Then fill in `server/.env`.

| Setting | Required | Notes |
| --- | --- | --- |
| `GROQ_API_KEY` | Yes | Whisper transcription. Get one at https://console.groq.com/keys |
| `JUDGE_MODEL` | Yes | The AI judge model, e.g. `gpt-4o-mini`. Without it, no feedback is generated |
| `JUDGE_ENDPOINT`, `JUDGE_API_KEY` | For OpenAI | `https://api.openai.com/v1/chat/completions` and your OpenAI key. Leave empty to use Groq |
| `SIGNING_SECRET` | Recommended | Any random string, so upload and playback links survive restarts |
| `RESEND_API_KEY`, `EMAIL_FROM` | No | "Feedback ready" emails. Without them, emails are logged |

Ignore npm audit warnings. Do not run `npm audit fix --force`, it breaks the app.

## Run

```bash
cd server && npm run dev   # terminal 1, http://localhost:8787
cd web && npm run dev      # terminal 2, http://localhost:5173
```

Open http://localhost:5173. There is no sign-in yet, so use the Student / Teacher switch at the top. `curl localhost:8787/health` shows whether transcription, the judge and the rubric are loaded.

## Test

```bash
cd server && npm run typecheck && npm test
cd web && npm run build
```

Manual check. As Student, submit `https://www.youtube.com/watch?v=0fgLUQDqtiE` as Lincoln-Douglas, Affirmative Constructive (1AC). It should end as `REVIEWED` with notes that jump to the right moments.

## How it works

1. **Submit.** Files upload through a signed link. Links are fetched server-side with yt-dlp.
2. **Audio.** ffmpeg extracts the audio. Videos over 15 minutes or with no audio fail with a clear reason.
3. **Transcribe.** Groq Whisper (`whisper-large-v3`) returns a timestamped transcript.
4. **Feedback.** The judge scores the transcript against `server/rubrics/debate-rubric.json` for the chosen format and speech type.
5. **Validate.** Scores and timestamps are checked. Invalid feedback fails the review. Nothing is ever made up.

Status goes `QUEUED` → `PROCESSING` → `REVIEWED` or `FAILED`. Failed reviews can be retried.

## Repo layout

```
docs/PRD.md              Client requirements
web/src/VideoReview.tsx  The delivered UI and API contract (do not redesign)
server/src/
  routes.ts              API endpoints
  worker.ts              Processing pipeline
  pipeline/              Audio, transcription, judge, rubric, validation
  auth.ts                Dev users and access rules
  store.ts               Review storage (JSON file in server/data/)
server/rubrics/          Debate rubric (change via pull request)
server/test/             Automated tests
samples/                 Example transcript and feedback
```
