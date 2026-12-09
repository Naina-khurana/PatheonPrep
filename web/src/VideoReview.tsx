"use client";

// ═══════════════════════════════════════════════════════════════════════════
// Video Review — the whole frontend in one file.
//
// A student submits a debate speech (record it here, upload a file, or paste a
// link) and gets AI feedback: an overall grade, category grades, and
// timestamped strengths / improvements they step through while the video jumps
// to each moment. A teacher sees their students' reviews, read-only.
//
// HOW TO RUN
//   Needs only react 18+, tailwindcss v3 (default config; include this file in
//   Tailwind's `content`) and lucide-react. Render the default export full
//   screen:   import App from "./VideoReview";   <App />
//   It shows Video Review with a Student / Teacher switch at the top, talking
//   to the server at VITE_API_BASE_URL. For UI work without a server, set
//   VITE_USE_MOCK=true (dev builds only) to use `mockApi`, an in-memory fake
//   that invents its feedback. Put "fail" in a round's title to see the
//   failure + retry screens.
//
// AUTH
//   `App` (bottom of the file) builds the client with
//     createHttpApi({ baseUrl, getHeaders: async () => ({ ... }) })
//   Replace the dev X-Dev-User header with the host app's session (a bearer
//   token, or `credentials: "include"` for cookies). Nothing else changes.
//
// SECTIONS
//   1. API contract — types, limits, HTTP client, mock backend   (backend team: start here)
//   2. Recorder     — in-browser camera + mic recording
//   3. The tool     — list, submit flow, review screen
//   4. App          — the page to run, with the Student / Teacher switch
// ═══════════════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Camera,
  CameraOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Film,
  Link2,
  List,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";


// ═══════════════════════════ 1. API CONTRACT ═══════════════════════════
// Video Review — the API contract.
// 
// This file is the single source of truth shared by the frontend and whatever
// backend implements it:
// 1. Types: a review, its AI feedback, statuses, request/response bodies.
// 2. Limits the client checks before uploading (the server must enforce them too).
// 3. `createHttpApi()`: a typed fetch client, one function per endpoint.
// 4. `mockApi`: an in-memory stand-in so the UI runs with no backend.
// 
// Every endpoint answers JSON. Errors are `{ error: string, code?: string }`
// with a non-2xx status; `error` is shown to the user as is, so write it for a
// student ("That file is too large. The limit is 500 MB.").
//
// ───────────────────────── 1. types ─────────────────────────

/** One timestamped comment on the speech. */
export interface FeedbackNote {
  /**
   * Where in the video this note points: "m:ss" for an instant or
   * "m:ss-m:ss" for a range (e.g. "1:05" or "1:05-1:22"). Must be a real
   * moment in THIS video — the player seeks to it.
   */
  time: string;
  /** 1–2 sentences, written to the student. */
  text: string;
}

/** A part of the video: one speech, or one phase of a single speech. */
export interface FeedbackSection {
  /** e.g. "Constructive", "Rebuttal", "Summary". */
  title: string;
  /** "m:ss-m:ss" span of the video this section covers. */
  range: string;
  /** Optional 1–3 sentences of delivery advice for this section. */
  speakingTips?: string;
  strengths: FeedbackNote[];
  improvements: FeedbackNote[];
}

/** A category score, e.g. { name: "Argumentation", value: 7.4 }. */
export interface ScoreCategory {
  name: string;
  /** 1.0–10.0. The UI shows it as a letter grade (see letterGrade). */
  value: number | null;
}

/** Optional delivery measurements from the audio (a nice-to-have). */
export interface DeliveryMetrics {
  wordsPerMinute?: number;
  /** Count of "um", "uh", "like", "you know"… */
  fillerWords?: number;
  /** Silences longer than ~2 seconds. */
  longPauses?: number;
}

/** A teacher's or coach's written verdict (optional; not AI-generated today). */
export interface CoachSummary {
  headline: string;
  body: string;
  /** Ordered "do these next" items. */
  improvements: string[];
  author: string;
  /** e.g. "JS" — shown in a badge. */
  initials: string;
  /** Display date, already formatted, e.g. "Oct 11". */
  date: string;
}

/** A timestamped comment a teacher added to a student's review. */
export interface TeacherNote {
  id: string;
  /** "m:ss" or "m:ss-m:ss", inside the recording. */
  time: string;
  text: string;
  kind: "strength" | "improvement";
  author: string;
  /** ISO 8601. */
  createdAt: string;
  updatedAt: string;
}

/** An in-app notification, from GET /notifications. */
export interface AppNotification {
  id: string;
  kind: "FEEDBACK_READY";
  reviewId: string;
  title: string;
  body: string;
  /** ISO 8601. */
  createdAt: string;
  /** Absent until the user has read it. */
  readAt?: string;
}

/** One caption: a short stretch of the transcript, sized to sit over the video. */
export interface CaptionCue {
  start: number;
  end: number;
  text: string;
}

/** One place the search text was said, from GET /video-reviews/:id/search. */
export interface TranscriptMatch {
  /** Seconds to seek to: where the matching words begin. */
  time: number;
  /** The transcript segment the match is in. */
  start: number;
  end: number;
  /** The words around the match. */
  text: string;
}

/** The whole AI review of one speech. This is exactly what the UI renders. */
export interface VideoFeedback {
  /** Overall score, 1.0–10.0. */
  score: number;
  /** Short verdict shown under the grade, e.g. "Clear case, thin weighing". */
  scoreLabel?: string;
  /** 2–4 sentence overview. */
  scoreSummary: string;
  /** 3–6 categories, e.g. Argumentation, Evidence, Refutation, Delivery. */
  scoreBreakdown: ScoreCategory[];
  /** 1–4 sections, in video order, each with at least one note. */
  sections: FeedbackSection[];
  metrics?: DeliveryMetrics;
  coachSummary?: CoachSummary;
}

/** One line of the transcript, produced by the backend from the audio. */
export interface TranscriptSegment {
  /** Seconds from the start of the video. */
  start: number;
  end: number;
  text: string;
}

export type VideoSourceKind = "upload" | "record" | "link";

/**
 * QUEUED      saved, waiting for a worker
 * PROCESSING  being transcribed / analysed (see `stage`, `progress`)
 * REVIEWED    `feedback` is ready
 * FAILED      analysis failed; `error` says why in plain words. Retry with
 *             POST /video-reviews/:id/analyze. Never fill in made-up feedback.
 */
export type VideoReviewStatus = "QUEUED" | "PROCESSING" | "REVIEWED" | "FAILED";

/** One review, as every endpoint returns it. */
export interface VideoReview {
  id: string;
  title: string;
  studentId: string;
  /** "You" for the viewer's own reviews, otherwise the student's display name. */
  studentName: string;
  /** True when the signed-in user submitted it (they may delete / retry it). */
  isOwn: boolean;
  /** ISO 8601. */
  createdAt: string;

  sourceKind: VideoSourceKind;
  /**
   * What the player loads: a YouTube link, a direct media URL, or a
   * short-lived signed URL to the stored file. Absent if it can't be played.
   */
  videoUrl?: string;
  contentType?: string;
  durationSeconds?: number;
  /** e.g. "Public Forum" — shown next to the title. */
  format?: string;
  /** e.g. "Rebuttal" — which speech of the round this is, if the student said. */
  speechType?: string;
  /** Optional context the student typed when submitting. */
  notes?: string;

  status: VideoReviewStatus;
  /** Human-readable step while QUEUED/PROCESSING, e.g. "Transcribing audio". */
  stage?: string;
  /** 0–1 while PROCESSING, if the backend can estimate it. */
  progress?: number;
  /** Why the last analysis failed (status FAILED). */
  error?: string;

  transcript?: TranscriptSegment[];
  feedback?: VideoFeedback;
  /** Timestamped comments from the student's teacher, oldest first. */
  teacherNotes?: TeacherNote[];
}

/** Response of POST /video-reviews/upload-url. */
export interface UploadTicket {
  /** Where the browser PUTs the raw file bytes. */
  uploadUrl: string;
  /** Extra headers the PUT must carry (Content-Type is always sent). */
  uploadHeaders?: Record<string, string>;
  /** Opaque id of the stored file; passed back in CreateReviewRequest. */
  fileKey: string;
}

export type ReviewSource =
  | { kind: "upload" | "record"; fileKey: string; contentType: string; durationSeconds?: number }
  | { kind: "link"; url: string };

/** Body of POST /video-reviews. Creating a review starts its analysis. */
export interface CreateReviewRequest {
  title: string;
  source: ReviewSource;
  notes?: string;
  /** Optional debate format, one of DEBATE_FORMATS. Tunes the feedback to its rules. */
  format?: string;
  /** Optional speech within that format, one of SPEECH_TYPES[format]. */
  speechType?: string;
}

// ───────────────────────── 2. limits ─────────────────────────

export const LIMITS = {
  maxBytes: 500 * 1024 * 1024,
  maxDurationSeconds: 15 * 60,
  /** What phones, laptops and the in-browser recorder produce. */
  contentTypes: [
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-matroska",
    "audio/mpeg",
    "audio/mp4",
    "audio/x-m4a",
    "audio/wav",
    "audio/webm",
  ],
} as const;

export const DEBATE_FORMATS = ["Public Forum", "Lincoln-Douglas", "Policy"] as const;
export type DebateFormat = (typeof DEBATE_FORMATS)[number];

/** The speeches of each format, in round order. The server accepts exactly these. */
export const SPEECH_TYPES: Record<DebateFormat, readonly string[]> = {
  "Public Forum": ["Constructive", "Rebuttal", "Summary", "Final Focus", "Crossfire"],
  "Lincoln-Douglas": [
    "Affirmative Constructive (1AC)",
    "Negative Constructive (1NC)",
    "First Affirmative Rebuttal (1AR)",
    "Negative Rebuttal (2NR)",
    "Second Affirmative Rebuttal (2AR)",
    "Cross-Examination",
  ],
  Policy: ["1AC", "1NC", "2AC", "2NC", "1NR", "1AR", "2NR", "2AR", "Cross-Examination"],
};

/** A user-facing reason this file can't be submitted, or null if it's fine. */
export function checkFile(file: File): string | null {
  if (!(LIMITS.contentTypes as readonly string[]).includes(file.type)) {
    return "That file isn't a supported video or audio format. Use MP4, MOV, WebM, MP3, M4A or WAV.";
  }
  if (file.size > LIMITS.maxBytes) {
    return `That file is too large. The limit is ${Math.round(LIMITS.maxBytes / 1024 / 1024)} MB.`;
  }
  return null;
}

// ───────────────────────── 3. the client ─────────────────────────

/** Everything the UI needs from a backend. `createHttpApi` and `mockApi` both implement it. */
export interface VideoReviewApi {
  /** GET /video-reviews → { reviews }. A student gets their own; a teacher their students'. */
  listReviews(): Promise<VideoReview[]>;
  /** GET /video-reviews/:id → { review }. Polled while processing; refreshes signed URLs. */
  getReview(id: string): Promise<VideoReview>;
  /** POST /video-reviews/upload-url, then PUT the bytes to the returned URL. */
  uploadFile(file: File, onProgress?: (fraction: number) => void): Promise<{ fileKey: string }>;
  /** POST /video-reviews → 201 { review } (status QUEUED or PROCESSING). */
  createReview(body: CreateReviewRequest): Promise<VideoReview>;
  /** POST /video-reviews/:id/analyze → 202 { review }. Re-runs a failed analysis. Owner only. */
  analyzeReview(id: string): Promise<VideoReview>;
  /** DELETE /video-reviews/:id → { ok: true }. Owner only; removes the stored file too. */
  deleteReview(id: string): Promise<void>;
  /** GET /notifications → the caller's own notifications, newest first. */
  listNotifications(): Promise<AppNotification[]>;
  /** POST /notifications/:id/read. */
  markNotificationRead(id: string): Promise<void>;
  /** POST /notifications/read-all. */
  markAllNotificationsRead(): Promise<void>;
  /** DELETE /notifications/:id. Removes one of the caller's own notifications. */
  deleteNotification(id: string): Promise<void>;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export interface HttpApiOptions {
  /** e.g. "https://api.example.com/v1" — endpoint paths are appended to it. */
  baseUrl: string;
  /** Auth for each request, e.g. async () => ({ Authorization: `Bearer ${token}` }). */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Set to "include" for cookie sessions on another origin. */
  credentials?: RequestCredentials;
}

export function createHttpApi({ baseUrl, getHeaders, credentials }: HttpApiOptions): VideoReviewApi {
  const base = baseUrl.replace(/\/+$/, "");
  const root = base + "/video-reviews";

  const call = <T,>(path: string, method = "GET", body?: unknown) => request<T>(root + path, method, body);

  async function request<T>(url: string, method = "GET", body?: unknown): Promise<T> {
    const headers: Record<string, string> = { ...(await getHeaders?.()) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        credentials,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      // fetch only rejects when no response arrived: server down, wrong URL or blocked by CORS.
      throw new ApiError("Can't reach the Video Review server. Check that it's running and try again.", 0, "NETWORK");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error || "Something went wrong. Try again.", res.status, data.code);
    return data as T;
  }

  const byId = (id: string) => `/${encodeURIComponent(id)}`;

  return {
    listReviews: async () => (await call<{ reviews: VideoReview[] }>("")).reviews,
    getReview: async (id) => (await call<{ review: VideoReview }>(byId(id))).review,
    createReview: async (body) => (await call<{ review: VideoReview }>("", "POST", body)).review,
    analyzeReview: async (id) => (await call<{ review: VideoReview }>(`${byId(id)}/analyze`, "POST")).review,
    deleteReview: async (id) => {
      await call<{ ok: true }>(byId(id), "DELETE");
    },
    async uploadFile(file, onProgress) {
      const ticket = await call<UploadTicket>("/upload-url", "POST", {
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      });
      await putWithProgress(ticket, file, onProgress);
      return { fileKey: ticket.fileKey };
    },
    listNotifications: async () => (await request<{ notifications: AppNotification[] }>(`${base}/notifications`)).notifications,
    markNotificationRead: async (id) => {
      await request(`${base}/notifications/${encodeURIComponent(id)}/read`, "POST");
    },
    markAllNotificationsRead: async () => {
      await request(`${base}/notifications/read-all`, "POST");
    },
    deleteNotification: async (id) => {
      await request(`${base}/notifications/${encodeURIComponent(id)}`, "DELETE");
    },
  };
}

/** XMLHttpRequest rather than fetch, because fetch can't report upload progress. */
function putWithProgress(ticket: UploadTicket, file: File, onProgress?: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", ticket.uploadUrl);
    xhr.setRequestHeader("Content-Type", file.type);
    for (const [k, v] of Object.entries(ticket.uploadHeaders ?? {})) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status}). Try again.`));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.send(file);
  });
}

// ───────────────────────── 4. mock (NOT a real backend) ─────────────────────────
//
// MOCK ONLY. Keeps reviews in memory for this browser tab, "uploads" by making
// a local object URL, and after a few seconds of fake processing attaches a
// canned SAMPLE feedback whose timestamps are spread over the video's length.
// It does not look at the video at all. A title containing "fail" fails the
// first analysis, so the failure + retry path can be tried.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clock = (s: number) => {
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, "0")}`;
};

function sampleFeedback(duration: number): VideoFeedback {
  const at = (fraction: number) => clock(Math.max(1, duration * fraction));
  const mid = duration / 2;
  return {
    score: 7.6,
    scoreLabel: "Sample feedback (mock)",
    scoreSummary:
      "MOCK DATA — the real backend writes this from the speech. Your case is organised and your first contention is well warranted. Weighing arrives late, and the rebuttal answers the claim rather than the warrant.",
    scoreBreakdown: [
      { name: "Argumentation", value: 8.1 },
      { name: "Evidence & Warrants", value: 7.4 },
      { name: "Refutation & Weighing", value: 6.8 },
      { name: "Delivery", value: 7.9 },
    ],
    metrics: { wordsPerMinute: 182, fillerWords: 14, longPauses: 3 },
    sections: [
      {
        title: "Constructive",
        range: `0:00-${clock(mid)}`,
        speakingTips: "Slow down on the taglines so the judge can flow them.",
        strengths: [
          { time: at(0.05), text: "Clear roadmap: the judge knows exactly where you're going." },
          { time: at(0.2), text: "Good warrant on contention one — you explain why, not just what." },
        ],
        improvements: [{ time: at(0.35), text: "This card is read without a tag. Say what it proves before you read it." }],
      },
      {
        title: "Rebuttal",
        range: `${clock(mid)}-${clock(duration)}`,
        strengths: [{ time: at(0.6), text: "Nice turn on their economic impact." }],
        improvements: [
          { time: `${at(0.72)}-${at(0.78)}`, text: "You answer their claim but not their warrant — attack the link." },
          { time: at(0.9), text: "Weighing comes in the last seconds. Start comparing impacts earlier." },
        ],
      },
    ],
  };
}

function sampleTranscript(duration: number): TranscriptSegment[] {
  const lines = [
    "MOCK TRANSCRIPT — the real backend transcribes the video's audio.",
    "Today my partner and I will prove three things.",
    "Our first contention is economic growth.",
    "Turning to their case, their impact relies on a single study.",
    "Weigh this round on probability.",
  ];
  const step = duration / lines.length;
  return lines.map((text, i) => ({ start: i * step, end: (i + 1) * step, text }));
}

/** Who the mock is showing reviews to. The real server works this out from the session. */
export type MockViewer = "student" | "teacher";

function createMockApi(getViewer: () => MockViewer = () => "student"): VideoReviewApi {
  const reviews = new Map<string, VideoReview>();
  const files = new Map<string, { url: string; type: string }>();
  const failedOnce = new Set<string>();
  // The mock student's notifications, newest first. The teacher has none.
  let notifications: AppNotification[] = [];
  let nextId = 1;

  // One finished review so the review screen can be seen straight away. It
  // has no video, so the player runs on a clock.
  reviews.set("sample", {
    id: "sample",
    title: "Sample round (mock data)",
    studentId: "student-1",
    studentName: MOCK_STUDENT,
    isOwn: true,
    createdAt: new Date().toISOString(),
    sourceKind: "link",
    durationSeconds: 240,
    format: "Public Forum",
    status: "REVIEWED",
    transcript: sampleTranscript(240),
    feedback: sampleFeedback(240),
  });

  // Everything is by the one mock student: they see "You" and can delete or
  // retry; the teacher sees the student's name, read-only.
  const copy = (r: VideoReview): VideoReview => {
    const student = getViewer() === "student";
    return { ...structuredClone(r), isOwn: student, studentName: student ? "You" : r.studentName };
  };
  const patch = (id: string, changes: Partial<VideoReview>) => {
    const r = reviews.get(id);
    if (r) reviews.set(id, { ...r, ...changes });
  };

  /** Fake pipeline: queued → transcribing → analysing → reviewed (or failed). */
  async function process(id: string) {
    patch(id, { status: "QUEUED", stage: "Waiting to start", progress: 0, error: undefined });
    await wait(1000);
    patch(id, { status: "PROCESSING", stage: "Transcribing audio", progress: 0.3 });
    await wait(2000);
    patch(id, { stage: "Writing feedback", progress: 0.7 });
    await wait(2000);
    const r = reviews.get(id);
    if (!r) return;
    if (/fail/i.test(r.title) && !failedOnce.has(id)) {
      failedOnce.add(id);
      patch(id, { status: "FAILED", stage: undefined, progress: undefined, error: "Mock failure: no speech was found in the audio. Retry to see it succeed." });
      return;
    }
    const duration = r.durationSeconds ?? 240;
    patch(id, {
      status: "REVIEWED",
      stage: undefined,
      progress: undefined,
      transcript: sampleTranscript(duration),
      feedback: sampleFeedback(duration),
    });
    notifications.unshift({
      id: `note-${nextId++}`,
      kind: "FEEDBACK_READY",
      reviewId: id,
      title: "Your feedback is ready",
      body: `"${r.title}" has been reviewed.`,
      createdAt: new Date().toISOString(),
    });
  }

  function find(id: string): VideoReview {
    const r = reviews.get(id);
    if (!r) throw new ApiError("Review not found", 404);
    return r;
  }

  return {
    async listReviews() {
      await wait(300);
      return Array.from(reviews.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(copy);
    },
    async getReview(id) {
      await wait(100);
      return copy(find(id));
    },
    async uploadFile(file, onProgress) {
      const problem = checkFile(file);
      if (problem) throw new ApiError(problem, 400);
      for (let p = 0.2; p <= 1; p += 0.2) {
        await wait(200);
        onProgress?.(Math.min(p, 1));
      }
      const fileKey = `mock-file-${nextId++}`;
      files.set(fileKey, { url: URL.createObjectURL(file), type: file.type });
      return { fileKey };
    },
    async createReview({ title, source, notes }) {
      await wait(300);
      if (!title.trim()) throw new ApiError("Add a round title.", 400);
      let videoUrl: string | undefined;
      let contentType: string | undefined;
      let durationSeconds: number | undefined;
      if (source.kind === "link") {
        if (!/^https?:\/\//i.test(source.url.trim())) throw new ApiError("That link isn't a valid http(s) URL.", 400);
        videoUrl = source.url.trim();
      } else {
        const stored = files.get(source.fileKey);
        if (!stored) throw new ApiError("The upload didn't complete. Try again.", 409);
        videoUrl = stored.url;
        contentType = stored.type;
        durationSeconds = source.durationSeconds;
      }
      const id = `review-${nextId++}`;
      reviews.set(id, {
        id,
        title: title.trim(),
        studentId: "student-1",
        studentName: MOCK_STUDENT,
        isOwn: true,
        createdAt: new Date().toISOString(),
        sourceKind: source.kind,
        videoUrl,
        contentType,
        durationSeconds,
        notes: notes?.trim() || undefined,
        status: "QUEUED",
      });
      void process(id);
      return copy(find(id));
    },
    async analyzeReview(id) {
      const r = find(id);
      if (r.status === "QUEUED" || r.status === "PROCESSING") throw new ApiError("This review is already being analysed.", 409);
      void process(id);
      return copy(find(id));
    },
    async deleteReview(id) {
      await wait(200);
      const r = find(id);
      if (r.sourceKind !== "link" && r.videoUrl) URL.revokeObjectURL(r.videoUrl);
      reviews.delete(id);
      notifications = notifications.filter((n) => n.reviewId !== id);
    },
    async listNotifications() {
      return getViewer() === "student" ? structuredClone(notifications) : [];
    },
    async markNotificationRead(id) {
      notifications = notifications.map((n) => (n.id === id && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n));
    },
    async markAllNotificationsRead() {
      const now = new Date().toISOString();
      notifications = notifications.map((n) => (n.readAt ? n : { ...n, readAt: now }));
    },
    async deleteNotification(id) {
      notifications = notifications.filter((n) => n.id !== id);
    },
  };
}

const MOCK_STUDENT = "Jordan Lee (sample student)";
let mockViewer: MockViewer = "student";

/** In-memory mock backend. Swap for `createHttpApi({ baseUrl })` to use a real one. */
export const mockApi: VideoReviewApi = createMockApi(() => mockViewer);

/** Mock only: choose whose view the mock serves (the App's Student / Teacher switch). */
export function setMockViewer(viewer: MockViewer) {
  mockViewer = viewer;
}


// ═══════════════════════════ 2. RECORDER ═══════════════════════════
// In-browser camera + mic recording: `useVideoRecorder()` (the logic) and
// `<VideoRecorder>` (Record → live preview with timer → Stop → play the take
// back → "Use this take" or record again).
// 
// Two things matter most here:
// - Every failure ends in a message that says what to do instead (blocked
// permission, no camera, camera busy, insecure page, no MediaRecorder).
// - The camera light goes off: every track is stopped on Stop, on discard,
// and on unmount, and a permission prompt answered after Cancel or after
// leaving the page never switches the camera on.

type Phase = "idle" | "starting" | "recording" | "review";

interface Clip {
  blob: Blob;
  /** Object URL for playback; owned and revoked by the hook. */
  url: string;
  /** Timed by the hook: MediaRecorder WebM files carry no duration header. */
  durationMs: number;
}

/** Best first. Chrome/Edge/Firefox record WebM; Safari only MP4. */
const MIME_CANDIDATES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

function pickMimeType(): string | undefined {
  return MIME_CANDIDATES.find((type) => {
    try {
      return MediaRecorder.isTypeSupported(type);
    } catch {
      return false;
    }
  });
}

/** "video/webm;codecs=vp9,opus" → "video/webm", which is what upload limits match on. */
function baseType(type: string): string {
  return type.split(";")[0].trim().toLowerCase();
}

export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function describeMediaError(err: unknown): string {
  switch ((err as { name?: string } | null)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera and microphone access was blocked. Allow it in your browser's address bar and press Record again, or upload a file instead.";
    case "NotFoundError":
      return "No camera or microphone was found on this device. Film on your phone and upload the file instead.";
    case "NotReadableError":
      return "Your camera is in use by another app (Zoom, Meet…). Close it and try again, or upload a file instead.";
    default:
      return "The camera couldn't be opened. Try again, or upload a file instead.";
  }
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}

export function useVideoRecorder({ maxDurationMs }: { maxDurationMs: number }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [clip, setClip] = useState<Clip | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const clipUrlRef = useRef<string | null>(null);
  // Bumped by every exit, so a getUserMedia that resolves late is dropped.
  const tokenRef = useRef(0);

  // Can this page record at all? navigator.mediaDevices is missing on http.
  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setUnavailable(
        window.isSecureContext
          ? "This browser won't open a camera from a web page."
          : "Recording needs a secure (https) page.",
      );
    } else if (typeof MediaRecorder === "undefined") {
      setUnavailable("This browser can't record video in the page.");
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  /** Stops the camera (the light goes off) and detaches the preview. */
  const releaseCamera = useCallback(() => {
    stopStream(streamRef.current);
    streamRef.current = null;
    if (previewRef.current) previewRef.current.srcObject = null;
  }, []);

  /** Callback ref for the live preview <video>; the stream may arrive before or after it mounts. */
  const setPreviewEl = useCallback((el: HTMLVideoElement | null) => {
    previewRef.current = el;
    if (el && streamRef.current) {
      el.srcObject = streamRef.current;
      void el.play().catch(() => {});
    }
  }, []);

  const start = useCallback(async () => {
    setError(null);
    setNotice(null);
    setPhase("starting");
    const token = ++tokenRef.current;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      });
    } catch (err) {
      if (tokenRef.current === token) {
        setPhase("idle");
        setError(describeMediaError(err));
      }
      return;
    }
    if (tokenRef.current !== token) return stopStream(stream); // cancelled while the prompt was open

    let recorder: MediaRecorder;
    try {
      const mimeType = pickMimeType();
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      stopStream(stream);
      setPhase("idle");
      setError("This browser couldn't start a recording. Upload a video file instead.");
      return;
    }

    streamRef.current = stream;
    setPreviewEl(previewRef.current);
    recorderRef.current = recorder;
    chunksRef.current = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      clearTimer();
      releaseCamera();
      recorderRef.current = null;
      const blob = new Blob(chunksRef.current, { type: baseType(recorder.mimeType) || "video/webm" });
      chunksRef.current = [];
      if (!blob.size) {
        setPhase("idle");
        setError("That recording came back empty. Try again, or upload a file instead.");
        return;
      }
      if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
      clipUrlRef.current = URL.createObjectURL(blob);
      setClip({ blob, url: clipUrlRef.current, durationMs: Date.now() - startedAtRef.current });
      setPhase("review");
    };

    startedAtRef.current = Date.now();
    setElapsedMs(0);
    recorder.start(1000); // 1s chunks, so a long take never sits in one buffer
    setPhase("recording");
    timerRef.current = window.setInterval(() => {
      const ms = Date.now() - startedAtRef.current;
      setElapsedMs(ms);
      if (ms >= maxDurationMs && recorder.state === "recording") {
        setNotice(`Recording stopped at the ${Math.round(maxDurationMs / 60000)}-minute limit.`);
        recorder.stop();
      }
    }, 250);
  }, [clearTimer, maxDurationMs, releaseCamera, setPreviewEl]);

  const stop = useCallback(() => {
    tokenRef.current++;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop(); // onstop keeps the take
    else {
      releaseCamera();
      setPhase("idle");
    }
  }, [releaseCamera]);

  /** Throw away whatever is live or recorded and go back to idle. */
  const discard = useCallback(() => {
    tokenRef.current++;
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorderRef.current = null;
    releaseCamera();
    if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
    clipUrlRef.current = null;
    setClip(null);
    setError(null);
    setNotice(null);
    setPhase("idle");
  }, [clearTimer, releaseCamera]);

  // Leaving the page mid-take must not leave the camera on.
  useEffect(
    () => () => {
      tokenRef.current++;
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      stopStream(streamRef.current);
      if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
    },
    [clearTimer],
  );

  return { phase, error, notice, elapsedMs, clip, unavailable, setPreviewEl, start, stop, discard };
}

/** A take as a File, so it goes down the same upload path as a chosen file. */
function clipToFile(blob: Blob, nameHint: string): File {
  const type = baseType(blob.type) || "video/webm";
  const slug = nameHint.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "recording";
  return new File([blob], `${slug}-${Date.now()}.${type === "video/mp4" ? "mp4" : "webm"}`, { type });
}

const darkButton =
  "inline-flex items-center gap-2 rounded-[3px] bg-[#1f2430] px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-[#2f3647] disabled:cursor-not-allowed disabled:opacity-40";

export function VideoRecorder({
  onKeep,
  nameHint = "recording",
  maxDurationMs = 15 * 60 * 1000,
}: {
  /** Called with the finished take and its length. */
  onKeep: (file: File, durationSeconds: number) => void;
  /** Used to name the file, e.g. the round title. */
  nameHint?: string;
  maxDurationMs?: number;
}) {
  const rec = useVideoRecorder({ maxDurationMs });

  if (rec.unavailable) {
    return (
      <div className="flex items-start gap-2.5 rounded-[3px] border border-[#c7c7c7] bg-[#f5f4f0] px-4 py-3">
        <CameraOff className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#6b7280]" />
        <p className="text-[12.5px] leading-relaxed text-[#6b7280]">
          <span className="font-semibold text-[#1f2430]">Recording isn&apos;t available here.</span> {rec.unavailable} Go
          back and upload a file or paste a link instead.
        </p>
      </div>
    );
  }

  const live = rec.phase === "starting" || rec.phase === "recording";

  return (
    <div className="rounded-[3px] border border-[#c7c7c7] bg-[#f5f4f0] p-3">
      {rec.phase === "idle" && (
        <div className="flex flex-col items-center gap-2 px-2 py-3 text-center">
          <Camera className="h-5 w-5 text-[#ca8a04]" />
          <button type="button" onClick={rec.start} className={darkButton}>
            <span className="h-2.5 w-2.5 rounded-full bg-[#facc15]" /> Record
          </button>
          <p className="text-[11.5px] text-[#6b7280]">
            Uses this device&apos;s camera and mic. Your browser will ask for permission first.
          </p>
        </div>
      )}

      {live && (
        <div className="space-y-2">
          <div className="relative overflow-hidden rounded-[3px] border border-[#c7c7c7] bg-black">
            {/* Mirrored, like a selfie camera; the saved file is not. */}
            <video ref={rec.setPreviewEl} muted autoPlay playsInline className="mx-auto block max-h-[30vh] -scale-x-100" />
            {rec.phase === "starting" ? (
              <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/60 text-[12.5px] font-semibold text-white">
                <Loader2 className="h-4 w-4 animate-spin" /> Waiting for camera access…
              </div>
            ) : (
              <div className="absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-[3px] bg-black/70 px-2 py-1 text-[11.5px] font-bold text-white">
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" /> REC {formatClock(rec.elapsedMs)}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between">
            <button type="button" onClick={rec.stop} disabled={rec.phase === "starting"} className={darkButton}>
              <Square className="h-3.5 w-3.5 fill-current" /> Stop
            </button>
            <button type="button" onClick={rec.discard} className="text-[12px] font-semibold text-[#6b7280] hover:text-[#1f2430]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {rec.phase === "review" && rec.clip && (
        <div className="space-y-2">
          <video src={rec.clip.url} controls playsInline className="mx-auto block max-h-[30vh] rounded-[3px] bg-black" />
          <p className="text-[11.5px] text-[#6b7280]">Your take · {formatClock(rec.clip.durationMs)}. The camera is off.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={darkButton}
              onClick={() => {
                const { blob, durationMs } = rec.clip!;
                onKeep(clipToFile(blob, nameHint), durationMs / 1000);
                rec.discard();
              }}
            >
              <Check className="h-3.5 w-3.5" /> Use this take
            </button>
            <button
              type="button"
              onClick={rec.discard}
              className="inline-flex items-center gap-2 rounded-[3px] border border-[#c7c7c7] bg-white px-3 py-2 text-[12.5px] font-semibold text-[#6b7280] hover:border-[#ca8a04] hover:text-[#1f2430]"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Record again
            </button>
          </div>
        </div>
      )}

      {rec.notice && (
        <p className="mt-2 rounded-[3px] border border-[#fde68a] bg-[#fefce8] px-3 py-2 text-[12px] text-[#a16207]">{rec.notice}</p>
      )}
      {rec.error && (
        <p className="mt-2 rounded-[3px] border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-relaxed text-red-700">{rec.error}</p>
      )}
    </div>
  );
}


// ═══════════════════════════ 3. THE TOOL ═══════════════════════════
// Video Review: a student submits a debate speech (record it here, upload a
// file, or paste a link) and gets AI feedback: an overall grade, category
// grades, and timestamped strengths / improvements they step through while the
// video jumps to each moment. A teacher sees their students' reviews, read-only.
// 
// <VideoReviewTool api={mockApi} role="student" />
// 
// Three screens, none of which scrolls the page at 1280×720 (give the
// component a container with a height, e.g. h-screen):
// list    → the reviews, newest first
// submit  → one question per screen: title → how → the video → notes
// review  → the player (left) beside the feedback, one item at a time (right)
// 
// All data goes through the `api` prop (see api.ts). Nothing here knows about
// auth, routing or storage.

type Review = VideoReview;

export type Role = "student" | "teacher";

// ───────────────────────── look ─────────────────────────
// Light page; the player and the grade card are the two dark panels.
const C = {
  ink: "#1f2430",
  accentBright: "#facc15",
  dark: "#0f1729",
  darkSoft: "#182236",
  darkLine: "#27324a",
  darkInk: "#e8ecf5",
  darkMuted: "#8d99b4",
  good: "#4ade80",
  warn: "#facc15",
} as const;

const primaryBtn =
  "inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#facc15] px-5 py-2.5 text-[14.5px] font-bold text-[#1f2430] shadow-[0_2px_0_#ca8a04] transition-colors hover:bg-[#eab308] disabled:cursor-not-allowed disabled:bg-[#f0efea] disabled:text-[#9ca3af] disabled:shadow-none";
const ghostBtn =
  "inline-flex items-center gap-1 rounded-[6px] px-3 py-2.5 text-[13.5px] font-semibold text-[#6b7280] transition-colors hover:bg-[#f5f4f0] disabled:cursor-not-allowed disabled:opacity-40";
const backLink = "inline-flex flex-shrink-0 items-center gap-1.5 text-[13px] font-medium text-[#6b7280] transition-colors hover:text-[#ca8a04]";

// ───────────────────────── helpers ─────────────────────────

/** The one score scale: 1–10 → the letter a judge would write. */
const GRADES: ReadonlyArray<readonly [number, string]> = [
  [9.3, "A+"], [8.7, "A"], [8.3, "A-"], [7.7, "B+"], [7.3, "B"], [6.7, "B-"],
  [6.3, "C+"], [5.7, "C"], [5.3, "C-"], [4.7, "D+"], [4.0, "D"],
];
export function letterGrade(score: number): string {
  return GRADES.find(([min]) => score >= min)?.[1] ?? "E";
}

function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "1:05" → { start: 65, end: null }; "1:05-1:22" → { start: 65, end: 82 }. */
function parseRange(text: string | undefined): { start: number | null; end: number | null } {
  const times = (text ?? "").match(/\d+:\d{2}/g) ?? [];
  const secs = times.map((t) => {
    const [m, s] = t.split(":").map(Number);
    return m * 60 + s;
  });
  return { start: secs[0] ?? null, end: secs[1] ?? null };
}

function youTubeId(url: string | undefined): string | null {
  const m = url?.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|live\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
}

/** A URL a plain <video> can play: a stored file, or a link straight to a media file. */
function directMediaUrl(r: Review): string | null {
  if (!r.videoUrl) return null;
  if (r.sourceKind !== "link") return r.videoUrl;
  return /\.(mp4|webm|ogg|mov|m4v|mp3|m4a|wav)(\?.*)?$/i.test(r.videoUrl) ? r.videoUrl : null;
}

/**
 * Cuts the transcript into captions short enough to sit over the video (two
 * lines of about 42 characters). Long segments, where the speaker never
 * pauses, are split at word boundaries, preferring the end of a sentence, and
 * each piece gets a share of the segment's time in proportion to its length.
 * Mirrors `buildCues` in server/src/captions.ts.
 */
export function buildCues(transcript: TranscriptSegment[], maxChars = 84): CaptionCue[] {
  const cues: CaptionCue[] = [];
  for (const seg of transcript) {
    const text = seg.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (text.length <= maxChars) {
      cues.push({ start: seg.start, end: seg.end, text });
      continue;
    }
    const pieces: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      if (line && line.length + 1 + word.length > maxChars) {
        pieces.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
      if (/[.?!]["')\]]?$/.test(line) && line.length >= maxChars / 2) {
        pieces.push(line);
        line = "";
      }
    }
    if (line) pieces.push(line);
    const total = pieces.reduce((n, p) => n + p.length, 0);
    const span = Math.max(0, seg.end - seg.start);
    let used = 0;
    pieces.forEach((piece, i) => {
      const start = seg.start + (span * used) / total;
      used += piece.length;
      const end = i === pieces.length - 1 ? seg.end : seg.start + (span * used) / total;
      cues.push({ start, end, text: piece });
    });
  }
  return cues;
}

interface TranscriptHit {
  /** Seconds to seek to: where the matching words begin. */
  time: number;
  /** The words around the match, split so the match can be highlighted. */
  before: string;
  match: string;
  after: string;
}

/**
 * Every place `query` was said, in order. Case-insensitive. `time` is estimated
 * from how far into its segment the match starts, so a hit late in a long
 * segment seeks close to the words rather than to the start of the segment.
 */
function searchTranscript(lines: TranscriptSegment[], query: string, limit = 50): TranscriptHit[] {
  const needle = query.replace(/\s+/g, " ").trim().toLowerCase();
  const hits: TranscriptHit[] = [];
  if (!needle) return hits;
  for (const l of lines) {
    const text = l.text.replace(/\s+/g, " ").trim();
    const hay = text.toLowerCase();
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
      if (hits.length >= limit) return hits;
      const from = Math.max(0, at - 50);
      const to = Math.min(text.length, at + needle.length + 70);
      hits.push({
        time: l.start + (Math.max(0, l.end - l.start) * at) / Math.max(1, text.length),
        before: (from > 0 ? "…" : "") + text.slice(from, at),
        match: text.slice(at, at + needle.length),
        after: text.slice(at + needle.length, to) + (to < text.length ? "…" : ""),
      });
    }
  }
  return hits;
}

/** "just now", "5 min ago", "3 hr ago", then the date. */
function timeAgo(iso: string): string {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(mins)) return "";
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)} hr ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const isProcessing = (r: Review) => r.status === "QUEUED" || r.status === "PROCESSING";

/** The feedback step that shows note `key` (step 0 is the overview). */
const stepOfNote = (key: number) => key + 1;

interface Note {
  /** Position in time order across the whole review. */
  key: number;
  /** Index of the section it belongs to. */
  section: number;
  good: boolean;
  time: string;
  text: string;
  start: number | null;
  /** End of a "m:ss-m:ss" note; null for an instant. */
  end: number | null;
}

/** Seconds of lead-up played before a note's moment when jumping to it. */
const LEAD_IN = 1.5;

/** Every strength and improvement, in time order. */
function buildNotes(fb: VideoFeedback): Note[] {
  const out: Omit<Note, "key">[] = [];
  fb.sections.forEach((sec, section) => {
    sec.strengths.forEach((n) => out.push({ section, good: true, ...n, ...parseRange(n.time) }));
    sec.improvements.forEach((n) => out.push({ section, good: false, ...n, ...parseRange(n.time) }));
  });
  out.sort((a, b) => (a.start ?? 1e9) - (b.start ?? 1e9));
  return out.map((n, key) => ({ ...n, key }));
}

/**
 * The note the playhead is on: the last one whose moment has passed, counting
 * the lead-in, so jumping to a note doesn't show the previous one meanwhile.
 */
function currentNoteKey(notes: Note[], t: number): number | null {
  let last: number | null = null;
  for (const n of notes) {
    if (n.start == null) continue;
    if (n.start <= t + LEAD_IN + 0.4) last = n.key;
    else break;
  }
  return last;
}

/**
 * PDF export for "Download notes". jsPDF is loaded only when the button is
 * clicked, so it isn't part of the page's initial download.
 */
async function downloadNotesPdf(r: Review, fb: VideoFeedback) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 54;
  const width = pageW - margin * 2;
  let y = margin;

  // The built-in PDF fonts only cover Latin-1 plus smart quotes and dashes.
  // Swap anything else for a close plain character rather than printing junk.
  const clean = (s: string) =>
    s
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, "-")
      .replace(/…/g, "...")
      .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");

  const ensure = (h: number) => {
    if (y + h > pageH - margin) {
      doc.addPage();
      y = margin;
    }
  };
  /** Writes wrapped text at x, moving down the page. */
  const write = (s: string, opts: { size?: number; bold?: boolean; color?: string; x?: number; gap?: number } = {}) => {
    const size = opts.size ?? 10.5;
    const x = opts.x ?? margin;
    const lineH = size * 1.35;
    doc.setFont("helvetica", opts.bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(opts.color ?? "#1f2430");
    for (const line of doc.splitTextToSize(clean(s), width - (x - margin)) as string[]) {
      ensure(lineH);
      doc.text(line, x, y + size);
      y += lineH;
    }
    y += opts.gap ?? 0;
  };

  // Header
  write(r.title, { size: 18, bold: true, gap: 2 });
  const meta = [r.studentName, r.format, r.speechType, r.durationSeconds ? fmtClock(r.durationSeconds) : ""].filter(Boolean).join(" · ");
  if (meta) write(meta.replace(/ · /g, "  |  "), { size: 10, color: "#6b7280", gap: 10 });

  // Scores
  write(`Overall: ${letterGrade(fb.score)} (${fb.score.toFixed(1)}/10)`, { size: 13, bold: true, gap: 4 });
  fb.scoreBreakdown.forEach((c) =>
    write(`${c.name}: ${c.value === null ? "Not scored" : `${letterGrade(c.value)} (${c.value.toFixed(1)})`}`, { x: margin + 12 }),
  );
  if (fb.scoreSummary) {
    y += 8;
    write(fb.scoreSummary, { gap: 4 });
  }

  // Sections
  fb.sections.forEach((sec) => {
    y += 12;
    ensure(40);
    doc.setDrawColor("#e0e0e0");
    doc.line(margin, y, pageW - margin, y);
    y += 8;
    write(`${sec.title}${sec.range ? `   ${sec.range}` : ""}`, { size: 12.5, bold: true, gap: 4 });
    if (sec.speakingTips) write(`Speaking tips: ${sec.speakingTips}`, { x: margin + 12, color: "#374151", gap: 4 });
    const group = (label: string, color: string, notes: { time: string; text: string }[]) => {
      if (!notes.length) return;
      ensure(32);
      write(label, { size: 10.5, bold: true, color, x: margin + 12, gap: 2 });
      notes.forEach((n) => {
        // Time in its own column, so wrapped lines of the note line up under the text.
        ensure(15);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10.5);
        doc.setTextColor("#6b7280");
        doc.text(clean(n.time), margin + 24, y + 10.5);
        write(n.text, { x: margin + 64, gap: 3 });
      });
    };
    group("Strengths", "#15803d", sec.strengths);
    group("To improve", "#b45309", sec.improvements);
  });

  doc.save(`${r.title.replace(/[^\w]+/g, "-") || "review"}-notes.pdf`);
}

// ───────────────────────── the tool ─────────────────────────

type Notice = { text: string; tone: "info" | "error" } | null;

export function VideoReviewTool({ api, role }: { api: VideoReviewApi; role: Role }) {
  const isTeacher = role === "teacher";
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "submit" | "review">("list");
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  const current = reviews.find((r) => r.id === openId) ?? null;

  const upsert = useCallback((review: Review) => {
    setReviews((prev) =>
      prev.some((r) => r.id === review.id) ? prev.map((r) => (r.id === review.id ? review : r)) : [review, ...prev],
    );
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setReviews(await api.listReviews());
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Couldn't load reviews.");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll every review that is still being analysed until it settles.
  const processingIds = reviews.filter(isProcessing).map((r) => r.id).join(",");
  useEffect(() => {
    if (!processingIds) return;
    const timer = window.setInterval(() => {
      for (const id of processingIds.split(",")) api.getReview(id).then(upsert).catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [api, processingIds, upsert]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function open(id: string) {
    setOpenId(id);
    setView("review");
    // Stored-file URLs are short-lived; fetch a fresh one on open.
    api.getReview(id).then(upsert).catch(() => {});
  }

  async function remove(id: string) {
    try {
      await api.deleteReview(id);
      setReviews((prev) => prev.filter((r) => r.id !== id));
      if (openId === id) setView("list");
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : "Couldn't remove that review.", tone: "error" });
    }
  }

  async function retry(id: string) {
    try {
      upsert(await api.analyzeReview(id));
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : "Couldn't restart the analysis.", tone: "error" });
    }
  }

  /** Uploads (if a file), creates the review and opens it. Throws a user-facing Error on failure. */
  async function submit(input: SubmitInput, onProgress: (fraction: number) => void) {
    let source: ReviewSource;
    if (input.source.kind === "link") {
      source = { kind: "link", url: input.source.url.trim() };
    } else {
      const { kind, file, durationSeconds } = input.source;
      const problem = checkFile(file);
      if (problem) throw new Error(problem);
      if (durationSeconds && durationSeconds > LIMITS.maxDurationSeconds) {
        throw new Error(`That video is too long. The limit is ${LIMITS.maxDurationSeconds / 60} minutes.`);
      }
      const { fileKey } = await api.uploadFile(file, onProgress);
      source = { kind, fileKey, contentType: file.type, durationSeconds };
    }
    const review = await api.createReview({
      title: input.title.trim(),
      source,
      notes: input.notes.trim() || undefined,
      format: input.format || undefined,
      speechType: input.speechType || undefined,
    });
    upsert(review);
    setOpenId(review.id);
    setView("review");
    setNotice({ text: "Submitted. Your feedback is being written.", tone: "info" });
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 bg-[#f5f4f0] p-4 md:p-6">
      <header className="flex flex-shrink-0 flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-extrabold text-[#1f2430]">Video Review</h1>
          <p className="text-[13px] text-[#6b7280]">
            {isTeacher ? "Your students' submitted speeches and their feedback." : "Submit a speech and get it reviewed."}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {notice && (
            <p
              role="status"
              className={`rounded-[3px] border px-3 py-1.5 text-[12.5px] font-semibold ${
                notice.tone === "error" ? "border-red-200 bg-red-50 text-red-700" : "border-[#fde68a] bg-[#fefce8] text-[#a16207]"
              }`}
            >
              {notice.text}
            </p>
          )}
          {/* A review settling is when a notification appears, so refresh then. */}
          <NotificationBell api={api} refreshKey={processingIds} onOpenReview={open} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        {view === "submit" && !isTeacher ? (
          <SubmitFlow onCancel={() => setView("list")} onSubmit={submit} />
        ) : view === "review" && current ? (
          <ReviewScreen
            key={current.id}
            review={current}
            onBack={() => setView("list")}
            onRetry={() => retry(current.id)}
          />
        ) : (
          <ListView
            reviews={reviews}
            isTeacher={isTeacher}
            loading={loading}
            error={loadError}
            onReload={load}
            onNew={() => setView("submit")}
            onOpen={open}
            onRemove={remove}
          />
        )}
      </div>
    </div>
  );
}

// ───────────────────────── notifications ─────────────────────────

/**
 * The bell in the header: an unread count, and a panel listing the user's
 * notifications. It renders whatever title and body the server sends, so new
 * kinds of notification need no change here. Opening one marks it read and
 * goes to its review.
 */
function NotificationBell({ api, refreshKey, onOpenReview }: { api: VideoReviewApi; refreshKey: string; onOpenReview: (reviewId: string) => void }) {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const unread = items.filter((n) => !n.readAt).length;

  const load = useCallback(() => {
    api.listNotifications().then(setItems).catch(() => {});
  }, [api]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, [load, refreshKey]);

  // Click outside or Escape closes the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function openOne(n: AppNotification) {
    setOpen(false);
    if (!n.readAt) {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
      api.markNotificationRead(n.id).catch(load);
    }
    onOpenReview(n.reviewId);
  }

  function readAll() {
    const now = new Date().toISOString();
    setItems((prev) => prev.map((x) => (x.readAt ? x : { ...x, readAt: now })));
    api.markAllNotificationsRead().catch(load);
  }

  /** Removes it from the list straight away; if the server refuses, the reload puts it back. */
  function removeOne(n: AppNotification) {
    setItems((prev) => prev.filter((x) => x.id !== n.id));
    api.deleteNotification(n.id).catch(load);
  }

  return (
    <div ref={rootRef} className="relative flex-shrink-0">
      <button
        type="button"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) load();
        }}
        className={`relative grid h-9 w-9 place-items-center rounded-[6px] border bg-white transition-colors hover:text-[#ca8a04] ${
          open ? "border-[#ca8a04] text-[#ca8a04]" : "border-[#e0e0e0] text-[#6b7280]"
        }`}
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#facc15] px-1 text-[10.5px] font-extrabold tabular-nums text-[#1f2430]">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open && (
        <section
          aria-label="Notifications"
          className="absolute right-0 top-full z-30 mt-2 flex max-h-[420px] w-[320px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[6px] border border-[#e0e0e0] bg-white shadow-lg"
        >
          <header className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-[#e0e0e0] px-4 py-2.5">
            <span className="text-[13px] font-bold text-[#1f2430]">Notifications</span>
            {unread > 0 && (
              <button type="button" onClick={readAll} className="text-[12px] font-semibold text-[#ca8a04] hover:text-[#1f2430]">
                Mark all read
              </button>
            )}
          </header>
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-[13px] text-[#6b7280]">No notifications yet.</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {items.map((n) => (
                <li key={n.id} className="flex items-start border-b border-[#f0efea] transition-colors last:border-b-0 hover:bg-[#f5f4f0]">
                  <button type="button" onClick={() => openOne(n)} className="flex min-w-0 flex-1 items-start gap-2.5 py-3 pl-4 text-left">
                    <span aria-hidden className={`mt-[6px] h-2 w-2 flex-shrink-0 rounded-full ${n.readAt ? "bg-transparent" : "bg-[#facc15]"}`} />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[13px] text-[#1f2430] ${n.readAt ? "font-medium" : "font-bold"}`}>{n.title}</span>
                      <span className="block text-[12.5px] leading-snug text-[#6b7280]">{n.body}</span>
                      <span className="mt-0.5 block text-[11.5px] text-[#9ca3af]">{timeAgo(n.createdAt)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeOne(n)}
                    aria-label={`Remove notification: ${n.title}`}
                    title="Remove"
                    className="mr-2 mt-2.5 grid h-7 w-7 flex-shrink-0 place-items-center rounded-[4px] text-[#9ca3af] transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

// ───────────────────────── list ─────────────────────────

function ListView({
  reviews,
  isTeacher,
  loading,
  error,
  onReload,
  onNew,
  onOpen,
  onRemove,
}: {
  reviews: Review[];
  isTeacher: boolean;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const label = isTeacher ? "Your students' reviews" : "Your reviews";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {!isTeacher && (
        <button type="button" onClick={onNew} className={`${primaryBtn} self-end`}>
          <Plus className="h-4 w-4" /> Submit a speech
        </button>
      )}
      <section className="flex min-h-[320px] flex-1 flex-col overflow-hidden rounded-[3px] border border-[#e0e0e0] bg-white">
        <div className="flex-shrink-0 border-b border-[#e0e0e0] px-4 py-3 text-[12px] font-extrabold uppercase tracking-wide text-[#ca8a04]">
          {label}
          {!loading && !error ? ` · ${reviews.length}` : ""}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {loading ? (
            <Centered>
              <Loader2 className="h-5 w-5 animate-spin text-[#ca8a04]" />
              <p className="text-[13px] text-[#6b7280]">Loading reviews…</p>
            </Centered>
          ) : error ? (
            <Centered>
              <AlertTriangle className="h-6 w-6 text-[#ca8a04]" />
              <p className="text-base font-extrabold text-[#1f2430]">Couldn&apos;t load reviews</p>
              <p className="max-w-[420px] text-[13px] text-[#6b7280]">{error}</p>
              <button type="button" onClick={onReload} className={ghostBtn}>
                <RotateCcw className="h-3.5 w-3.5" /> Try again
              </button>
            </Centered>
          ) : reviews.length === 0 ? (
            <Centered>
              <Film className="h-6 w-6 text-[#ca8a04]" />
              <p className="text-base font-extrabold text-[#1f2430]">No reviews yet</p>
              <p className="max-w-[360px] text-[13px] text-[#6b7280]">
                {isTeacher
                  ? "When a student in one of your classes submits a speech, it shows up here."
                  : "Submit a speech and its review shows up here."}
              </p>
            </Centered>
          ) : (
            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(300px,1fr))" }}>
              {reviews.map((r) => (
                <ReviewCard key={r.id} review={r} onOpen={() => onOpen(r.id)} onRemove={() => onRemove(r.id)} />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-10 text-center">{children}</div>;
}

function ReviewCard({ review, onOpen, onRemove }: { review: Review; onOpen: () => void; onRemove: () => void }) {
  const yt = youTubeId(review.videoUrl);
  const badge = review.feedback
    ? { text: `Grade ${letterGrade(review.feedback.score)}`, cls: "border-[#fde68a] bg-[#fefce8] text-[#a16207]" }
    : review.status === "FAILED"
      ? { text: "Analysis failed", cls: "border-red-200 bg-red-50 text-red-700" }
      : { text: "Analyzing…", cls: "border-[#e0e0e0] text-[#6b7280]" };
  return (
    <div className="relative flex min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[3px] border border-[#e0e0e0] bg-white p-3 text-left transition-colors hover:border-[#ca8a04]/50"
      >
        <span className="grid h-[46px] w-[72px] flex-shrink-0 place-items-center overflow-hidden rounded-[3px] bg-[#f5f4f0] text-[#6b7280]">
          {yt ? <img src={`https://img.youtube.com/vi/${yt}/mqdefault.jpg`} alt="" className="h-full w-full object-cover" /> : <Play className="h-5 w-5" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1 pr-7">
          <span className="truncate text-[14.5px] font-bold text-[#1f2430]">{review.title}</span>
          <span className="truncate text-[12px] text-[#6b7280]">
            {[review.studentName, new Date(review.createdAt).toLocaleDateString()].join(" · ")}
          </span>
          <span className={`mt-0.5 self-start rounded-[3px] border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${badge.cls}`}>
            {badge.text}
          </span>
        </span>
      </button>
      {review.isOwn && (
        <span className="absolute right-2 top-2">
          <RemoveControl onConfirm={onRemove} />
        </span>
      )}
    </div>
  );
}

/** Two-press remove: the second press confirms. Disarms itself after 6 seconds. */
function RemoveControl({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 6000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  if (!armed) {
    return (
      <button
        type="button"
        onClick={() => setArmed(true)}
        aria-label="Remove review"
        className="grid h-[26px] w-[26px] place-items-center rounded-[3px] border border-[#e0e0e0] bg-white text-[#6b7280] hover:border-red-200 hover:bg-red-50 hover:text-red-600"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700">
      Remove?
      <button type="button" onClick={onConfirm} className="underline underline-offset-2">
        Yes
      </button>
      <button type="button" onClick={() => setArmed(false)} className="font-semibold text-[#6b7280]">
        No
      </button>
    </span>
  );
}

// ───────────────────────── submit flow ─────────────────────────

type ChosenSource =
  | { kind: "record" | "upload"; file: File; durationSeconds?: number }
  | { kind: "link"; url: string };

interface SubmitInput {
  title: string;
  source: ChosenSource;
  notes: string;
  /** Empty string when the student skipped the picker. */
  format: string;
  speechType: string;
}

type Route = ChosenSource["kind"];

const ROUTES: { value: Route; label: string; detail: string; icon: ReactNode }[] = [
  { value: "record", label: "Record it now", detail: "With this device's camera", icon: <Camera className="h-4 w-4" /> },
  { value: "upload", label: "Upload a file", detail: "A video or audio file", icon: <Upload className="h-4 w-4" /> },
  { value: "link", label: "Paste a link", detail: "YouTube or a video URL", icon: <Link2 className="h-4 w-4" /> },
];

const VIDEO_PROMPT: Record<Route, { prompt: string; detail: string }> = {
  record: { prompt: "Record your speech.", detail: "It's saved with your round, for you and your teacher." },
  upload: { prompt: "Choose the file.", detail: `Up to ${Math.round(LIMITS.maxBytes / 1024 / 1024)} MB and ${LIMITS.maxDurationSeconds / 60} minutes.` },
  link: { prompt: "Paste the link.", detail: "YouTube links play right beside the feedback." },
};

function SubmitFlow({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (input: SubmitInput, onProgress: (fraction: number) => void) => Promise<void>;
}) {
  // Every answer lives here, so a failed submit loses nothing.
  const [title, setTitle] = useState("");
  const [route, setRoute] = useState<Route | null>(null);
  const [source, setSource] = useState<ChosenSource | null>(null);
  const [notes, setNotes] = useState("");
  const [format, setFormat] = useState("");
  const [speechType, setSpeechType] = useState("");
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState<{ label: string; progress: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const linkOk = source?.kind !== "link" || /^https?:\/\/\S+$/i.test(source.url.trim());

  const steps: FlowStep[] = [
    {
      eyebrow: "Your round",
      prompt: "What round is this?",
      ready: title.trim().length > 0,
      body: (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="Round title"
          placeholder="e.g. Round 3 vs. Westfield: Con"
          className="w-full rounded-[6px] border-2 border-[#e0e0e0] bg-white px-4 py-3 text-[16px] text-[#1f2430] outline-none placeholder:text-[#9ca3af] focus:border-[#ca8a04]"
        />
      ),
    },
    {
      eyebrow: "The speech",
      prompt: "How will you add it?",
      ready: route !== null,
      body: (
        <div role="radiogroup" aria-label="How will you add it?" className="grid gap-2.5 sm:grid-cols-3">
          {ROUTES.map((r) => {
            const picked = route === r.value;
            return (
              <button
                key={r.value}
                type="button"
                role="radio"
                aria-checked={picked}
                onClick={() => {
                  setRoute(r.value);
                  if (source?.kind !== r.value) setSource(null);
                }}
                className={`flex flex-col items-start gap-1 rounded-[6px] border-2 px-4 py-3 text-left transition-colors ${
                  picked ? "border-[#ca8a04] bg-[#fefce8] ring-1 ring-[#ca8a04]" : "border-[#e0e0e0] bg-white hover:border-[#ca8a04]/60"
                }`}
              >
                <span className="text-[#ca8a04]">{r.icon}</span>
                <span className="text-[15px] font-semibold text-[#1f2430]">{r.label}</span>
                <span className="text-[13px] text-[#6b7280]">{r.detail}</span>
              </button>
            );
          })}
        </div>
      ),
    },
    {
      eyebrow: "The speech",
      prompt: VIDEO_PROMPT[route ?? "record"].prompt,
      detail: VIDEO_PROMPT[route ?? "record"].detail,
      ready: !!source && linkOk,
      body: route && <SourceInput kind={route} value={source} onChange={setSource} nameHint={title} />,
    },
    {
      eyebrow: "The speech",
      prompt: "Which format and speech is it?",
      detail: "Pick both. The feedback is graded against the rubric for that speech.",
      // The judge grades against the selected speech's rubric, so both are required.
      ready: !!format && !!speechType,
      body: (
        <FormatPicker
          format={format}
          speechType={speechType}
          onChange={(next) => {
            setFormat(next.format);
            setSpeechType(next.speechType);
          }}
        />
      ),
    },
    {
      eyebrow: "Notes",
      prompt: "Anything the reviewer should know?",
      detail: "Optional: your side, which speech this is, what you want feedback on.",
      ready: true,
      body: (
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={4}
          aria-label="Notes for the reviewer"
          placeholder="e.g. Second speaker on Con. I want feedback on my weighing."
          className="w-full resize-none rounded-[6px] border-2 border-[#e0e0e0] bg-white px-4 py-3 text-[14.5px] leading-relaxed text-[#1f2430] outline-none placeholder:text-[#9ca3af] focus:border-[#ca8a04]"
        />
      ),
    },
  ];

  async function finish() {
    if (!source) return;
    setError(null);
    setSaving({ label: source.kind === "link" ? "Saving your round…" : "Uploading your video…", progress: source.kind === "link" ? null : 0 });
    try {
      await onSubmit({ title, source, notes, format, speechType }, (progress) => setSaving({ label: "Uploading your video…", progress }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save this round. Try again.");
      setSaving(null);
    }
  }

  return (
    <StepFrame
      title="Submit a speech"
      steps={steps}
      index={index}
      finishLabel="Submit for review"
      error={error}
      exit={
        <button type="button" onClick={onCancel} className={backLink}>
          <ArrowLeft className="h-3.5 w-3.5" /> Your reviews
        </button>
      }
      onBack={() => setIndex((i) => Math.max(0, i - 1))}
      onNext={() => (index < steps.length - 1 ? setIndex(index + 1) : void finish())}
      overlay={saving && <SavingScreen label={saving.label} progress={saving.progress} />}
    />
  );
}

/** Format and speech picker (both required to continue). Choosing a format narrows the speeches to that format's. */
function FormatPicker({
  format,
  speechType,
  onChange,
}: {
  format: string;
  speechType: string;
  onChange: (next: { format: string; speechType: string }) => void;
}) {
  const speeches = format ? SPEECH_TYPES[format as DebateFormat] ?? [] : [];
  const chip = (picked: boolean) =>
    `rounded-[6px] border-2 px-3 py-2.5 text-left text-[14px] font-semibold transition-colors ${
      picked ? "border-[#ca8a04] bg-[#fefce8] text-[#1f2430] ring-1 ring-[#ca8a04]" : "border-[#e0e0e0] bg-white text-[#1f2430] hover:border-[#ca8a04]/60"
    }`;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-[11px] font-bold uppercase tracking-widest text-[#6b7280]">Format</p>
        <div role="radiogroup" aria-label="Debate format" className="grid gap-2 sm:grid-cols-3">
          {DEBATE_FORMATS.map((f) => {
            const picked = format === f;
            return (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={picked}
                onClick={() => onChange(picked ? { format: "", speechType: "" } : { format: f, speechType: "" })}
                className={chip(picked)}
              >
                {f}
              </button>
            );
          })}
        </div>
      </div>
      {format && (
        <div className="space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-widest text-[#6b7280]">Speech</p>
          <div role="radiogroup" aria-label="Speech type" className="grid gap-2 sm:grid-cols-3">
            {speeches.map((sp) => {
              const picked = speechType === sp;
              return (
                <button key={sp} type="button" role="radio" aria-checked={picked} onClick={() => onChange({ format, speechType: picked ? "" : sp })} className={chip(picked)}>
                  {sp}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface FlowStep {
  eyebrow: string;
  prompt: string;
  detail?: string;
  /** Whether Continue is enabled. */
  ready: boolean;
  body: ReactNode;
}

/**
 * A minimal one-question-per-screen frame: top bar (way out, progress, "x of
 * n"), the question centred, and Back / Continue at the bottom. Enter presses
 * Continue (Ctrl/⌘+Enter inside a textarea).
 */
function StepFrame({
  title,
  steps,
  index,
  finishLabel,
  error,
  exit,
  onBack,
  onNext,
  overlay,
}: {
  title: string;
  steps: FlowStep[];
  index: number;
  finishLabel: string;
  error: string | null;
  exit: ReactNode;
  onBack: () => void;
  onNext: () => void;
  /** Replaces the step (and hides the buttons) while saving. */
  overlay?: ReactNode;
}) {
  const step = steps[index];
  const isLast = index === steps.length - 1;
  const canNext = step.ready && !overlay;

  const nextRef = useRef(onNext);
  nextRef.current = canNext ? onNext : () => {};
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      const el = e.target as HTMLElement;
      if (el.tagName === "BUTTON" || el.tagName === "A") return; // Enter already clicks those
      if (el.tagName === "TEXTAREA" && !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      nextRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <section aria-label={title} className="flex min-h-[480px] flex-1 flex-col overflow-hidden rounded-[3px] border border-[#e0e0e0] bg-white">
      <header className="flex flex-shrink-0 items-center gap-4 border-b border-[#e0e0e0] px-4 py-3 md:px-5">
        {exit}
        <span className="hidden flex-shrink-0 text-[12px] font-bold uppercase tracking-widest text-[#6b7280] md:inline">{title}</span>
        <Segments total={steps.length} index={overlay ? steps.length : index} />
        <span className="flex-shrink-0 text-[12.5px] font-semibold tabular-nums text-[#6b7280]">
          {Math.min(index + 1, steps.length)} of {steps.length}
        </span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6 md:px-10">
        <div className="my-auto w-full">
          {overlay || (
            <div className="mx-auto flex w-full max-w-[680px] flex-col gap-5">
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-widest text-[#ca8a04]">{step.eyebrow}</p>
                <h2 className="text-[22px] font-semibold leading-snug text-[#1f2430] md:text-[24px]">{step.prompt}</h2>
                {step.detail && <p className="text-[14px] text-[#6b7280]">{step.detail}</p>}
              </div>
              {step.body}
            </div>
          )}
        </div>
      </div>

      {!overlay && (
        <footer className="flex flex-shrink-0 items-center justify-between gap-3 border-t border-[#e0e0e0] px-4 py-3.5 md:px-6">
          <div className="min-w-0 flex-1">
            {error ? (
              <p role="alert" className="text-[13px] font-semibold text-red-700">
                {error}
              </p>
            ) : (
              index > 0 && (
                <button type="button" onClick={onBack} className={ghostBtn}>
                  <ChevronLeft className="h-4 w-4" /> Back
                </button>
              )
            )}
          </div>
          <button type="button" onClick={onNext} disabled={!canNext} className={`${primaryBtn} min-w-[132px]`}>
            {isLast ? finishLabel : "Continue"} <ChevronRight className="h-4 w-4" />
          </button>
        </footer>
      )}
    </section>
  );
}

/** Progress segments: done dark-yellow, current bright yellow, ahead grey. */
/**
 * The progress segments. With `onPick`, each segment is a button that jumps to
 * its step, and `labels[i]` names it for the tooltip and screen readers.
 */
function Segments({ total, index, onPick, labels }: { total: number; index: number; onPick?: (i: number) => void; labels?: string[] }) {
  const tone = (i: number) => (i === index ? "bg-[#facc15]" : i < index ? "bg-[#ca8a04]" : "bg-[#ecebe6]");
  if (onPick) {
    return (
      <div role="group" aria-label="Feedback steps" className="flex min-w-0 flex-1 gap-1">
        {Array.from({ length: total }, (_, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onPick(i)}
            title={labels?.[i]}
            aria-label={labels?.[i] ?? `Step ${i + 1}`}
            aria-current={i === index ? "step" : undefined}
            className="group flex-1 py-1.5"
          >
            <span className={`block h-2.5 rounded-full transition-colors group-hover:ring-2 group-hover:ring-[#ca8a04]/40 ${tone(i)}`} />
          </button>
        ))}
      </div>
    );
  }
  return (
    <div role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={Math.min(index + 1, total)} className="flex min-w-0 flex-1 gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`h-2.5 flex-1 rounded-full transition-colors ${tone(i)}`} />
      ))}
    </div>
  );
}

function SavingScreen({ label, progress }: { label: string; progress: number | null }) {
  const pct = progress == null ? null : Math.round(progress * 100);
  return (
    <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 text-center">
      <Loader2 className="h-6 w-6 animate-spin text-[#ca8a04]" />
      <p className="text-[16px] font-semibold text-[#1f2430]">{label}</p>
      {pct != null && <ProgressBar pct={pct} />}
    </div>
  );
}

function ProgressBar({ pct }: { pct: number }) {
  return (
    <div className="w-full max-w-[320px]">
      <div className="h-1.5 overflow-hidden rounded-full bg-[#f0efea]">
        <div className="h-full bg-[#facc15] transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-[12px] text-[#6b7280]">{pct}%</p>
    </div>
  );
}

/** The input for the chosen route: the camera, a file picker, or a link field. */
function SourceInput({
  kind,
  value,
  onChange,
  nameHint,
}: {
  kind: Route;
  value: ChosenSource | null;
  onChange: (value: ChosenSource | null) => void;
  nameHint: string;
}) {
  if (value && value.kind !== "link") {
    return (
      <div className="space-y-2">
        <FilePreview
          file={value.file}
          // An upload's length is read from the file here; a recording's comes from the recorder.
          onDuration={(d) => {
            if (value.kind === "upload" && !value.durationSeconds) onChange({ ...value, durationSeconds: d });
          }}
        />
        <div className="flex items-center justify-center gap-3 text-[12.5px]">
          <span className="min-w-0 truncate text-[#6b7280]">{kind === "record" ? "Your recording" : value.file.name}</span>
          <button type="button" onClick={() => onChange(null)} className="inline-flex items-center gap-1 font-semibold text-[#6b7280] hover:text-[#1f2430]">
            <RotateCcw className="h-3.5 w-3.5" /> {kind === "record" ? "Record another take" : "Choose another"}
          </button>
        </div>
      </div>
    );
  }

  if (kind === "record") {
    return (
      <VideoRecorder
        nameHint={nameHint}
        maxDurationMs={LIMITS.maxDurationSeconds * 1000}
        onKeep={(file, durationSeconds) => onChange({ kind: "record", file, durationSeconds })}
      />
    );
  }

  if (kind === "upload") {
    return (
      <label className="flex cursor-pointer flex-col items-center gap-2 rounded-[6px] border-2 border-dashed border-[#c7c7c7] bg-white px-6 py-8 text-center transition-colors hover:border-[#ca8a04] hover:bg-[#fefce8]/50">
        <Upload className="h-6 w-6 text-[#ca8a04]" />
        <span className="text-[15px] font-semibold text-[#1f2430]">Choose a video or audio file</span>
        <input
          type="file"
          accept={LIMITS.contentTypes.join(",")}
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onChange({ kind: "upload", file });
          }}
        />
      </label>
    );
  }

  const url = value?.kind === "link" ? value.url : "";
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 rounded-[6px] border-2 border-[#e0e0e0] bg-white px-3 focus-within:border-[#ca8a04]">
        <Link2 className="h-4 w-4 flex-shrink-0 text-[#6b7280]" />
        <input
          autoFocus
          value={url}
          onChange={(e) => onChange(e.target.value.trim() ? { kind: "link", url: e.target.value } : null)}
          aria-label="Video link"
          placeholder="https://youtube.com/watch?v=…"
          className="min-w-0 flex-1 bg-transparent py-3 text-[15px] text-[#1f2430] outline-none placeholder:text-[#9ca3af]"
        />
      </div>
      {url && !/^https?:\/\/\S+$/i.test(url.trim()) && <p className="text-[12px] text-red-700">Paste a full link starting with https://</p>}
    </div>
  );
}

/** Plays back a chosen or recorded file; owns (and revokes) its object URL. */
function FilePreview({ file, onDuration }: { file: File; onDuration: (seconds: number) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  if (!url) return null;
  const report = (e: SyntheticEvent<HTMLMediaElement>) => {
    const d = e.currentTarget.duration;
    if (Number.isFinite(d) && d > 0) onDuration(d);
  };
  if (file.type.startsWith("audio/")) return <audio src={url} controls onLoadedMetadata={report} className="w-full" />;
  return (
    <video
      src={url}
      controls
      playsInline
      preload="metadata"
      onLoadedMetadata={report}
      className="mx-auto block max-h-[30vh] max-w-full rounded-[3px] border border-[#e0e0e0] bg-black"
    />
  );
}

// ───────────────────────── player ─────────────────────────
// One interface over three sources: a YouTube embed, a plain <video> (stored
// file or direct media link), or — when nothing can be played — a clock, so
// the notes can still be stepped through against time.

type PlayerMode = "youtube" | "file" | "clock";

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}
type YTWindow = Window & {
  YT?: { Player: new (id: string, options: object) => YTPlayer };
  onYouTubeIframeAPIReady?: () => void;
};

function loadYouTubeApi(onReady: () => void) {
  const w = window as YTWindow;
  if (w.YT?.Player) return onReady();
  const previous = w.onYouTubeIframeAPIReady;
  w.onYouTubeIframeAPIReady = () => {
    previous?.();
    onReady();
  };
  if (!document.getElementById("yt-iframe-api")) {
    const s = document.createElement("script");
    s.id = "yt-iframe-api";
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  }
}

function usePlayer(mode: PlayerMode, ytId: string | null, mountId: string, onTime: (t: number) => void) {
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ytRef = useRef<YTPlayer | null>(null);
  // The iframe ignores seekTo until it is ready, so a seek before then waits here.
  const ytReadyRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const clockRef = useRef(0);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  // YouTube: create the embed, then read its time 4× a second while it plays.
  useEffect(() => {
    if (mode !== "youtube" || !ytId) return;
    let cancelled = false;
    let timer = 0;
    loadYouTubeApi(() => {
      const YT = (window as YTWindow).YT;
      if (cancelled || !YT || !document.getElementById(mountId)) return;
      ytRef.current = new YT.Player(mountId, {
        videoId: ytId,
        playerVars: { rel: 0, playsinline: 1, modestbranding: 1 },
        events: {
          onReady: () => {
            ytReadyRef.current = true;
            setDuration(ytRef.current?.getDuration() || null);
            const s = pendingSeekRef.current;
            pendingSeekRef.current = null;
            if (s != null) {
              ytRef.current?.seekTo(s, true);
              ytRef.current?.playVideo();
            }
          },
          onStateChange: (e: { data: number }) => setPlaying(e.data === 1),
        },
      });
      timer = window.setInterval(() => {
        const p = ytRef.current;
        if (p?.getPlayerState?.() === 1) onTimeRef.current(p.getCurrentTime());
      }, 250);
    });
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      ytRef.current?.destroy();
      ytRef.current = null;
      ytReadyRef.current = false;
      pendingSeekRef.current = null;
    };
  }, [mode, ytId, mountId]);

  // Clock: advance a fake playhead while "playing".
  useEffect(() => {
    if (mode !== "clock" || !playing) return;
    const timer = window.setInterval(() => {
      clockRef.current += 0.25;
      onTimeRef.current(clockRef.current);
    }, 250);
    return () => window.clearInterval(timer);
  }, [mode, playing]);

  const controls = useMemo(
    () => ({
      play() {
        if (mode === "youtube") ytRef.current?.playVideo();
        else if (mode === "file") void videoRef.current?.play();
        else setPlaying(true);
      },
      pause() {
        if (mode === "youtube") ytRef.current?.pauseVideo();
        else if (mode === "file") videoRef.current?.pause();
        else setPlaying(false);
      },
      /** Jump to `s` seconds and play from there. */
      seek(s: number) {
        onTimeRef.current(s);
        if (mode === "youtube") {
          if (!ytReadyRef.current) {
            pendingSeekRef.current = s;
            return;
          }
          ytRef.current?.seekTo(s, true);
          ytRef.current?.playVideo();
        } else if (mode === "file" && videoRef.current) {
          videoRef.current.currentTime = s;
          void videoRef.current.play();
        } else {
          clockRef.current = s;
          setPlaying(true);
        }
      },
    }),
    [mode],
  );

  /** Props for the <video> element in "file" mode. */
  const videoProps = {
    ref: videoRef,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onTimeUpdate: (e: SyntheticEvent<HTMLVideoElement>) => onTimeRef.current(e.currentTarget.currentTime),
    onLoadedMetadata: (e: SyntheticEvent<HTMLVideoElement>) => {
      const d = e.currentTarget.duration;
      if (Number.isFinite(d)) setDuration(d);
    },
  };

  return { playing, duration, videoProps, ...controls };
}

// ───────────────────────── review screen ─────────────────────────

type FeedbackStep = { kind: "overview" } | { kind: "note"; note: Note } | { kind: "summary" } | { kind: "next" } | { kind: "tips" };

function ReviewScreen({ review, onBack, onRetry }: { review: Review; onBack: () => void; onRetry: () => void }) {
  const fb = review.feedback;
  const notes = useMemo(() => (fb ? buildNotes(fb) : []), [fb]);

  // The feedback, one screen each: grade, every note in time order, then the summary pieces.
  const steps = useMemo<FeedbackStep[]>(() => {
    if (!fb) return [];
    const out: FeedbackStep[] = [{ kind: "overview" }, ...notes.map((note) => ({ kind: "note" as const, note }))];
    if (fb.coachSummary?.body || fb.scoreSummary) out.push({ kind: "summary" });
    if (fb.coachSummary?.improvements.length) out.push({ kind: "next" });
    if (fb.sections.some((s) => s.speakingTips)) out.push({ kind: "tips" });
    return out;
  }, [fb, notes]);

  // What each step is, for the clickable segments' tooltips and screen readers.
  const stepLabels = steps.map((s) =>
    s.kind === "overview"
      ? "Overview"
      : s.kind === "note"
        ? `Note ${s.note.key + 1} of ${notes.length} (${s.note.time}, ${s.note.good ? "strength" : "improvement"})`
        : s.kind === "summary"
          ? "Summary"
          : s.kind === "next"
            ? "Next time"
            : "Speaking tips",
  );
  /** The first step after the notes (summary, next time or tips), or -1 if there is none. */
  const wrapUpIdx = steps.findIndex((s) => s.kind !== "overview" && s.kind !== "note");

  const ytId = youTubeId(review.videoUrl);
  const fileUrl = ytId ? null : directMediaUrl(review);
  const mode: PlayerMode = ytId ? "youtube" : fileUrl ? "file" : "clock";
  const mountId = `vr-yt-${review.id}`;

  const [curTime, setCurTime] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);
  // What the feedback panel shows: the one-at-a-time steps, every note by section, or the transcript.
  const [panel, setPanel] = useState<"steps" | "notes" | "transcript">("steps");
  const [pauseAtNotes, setPauseAtNotes] = useState(true);
  const [showCaptions, setShowCaptions] = useState(true);

  // Captions come from the transcript stored on the review, so they exist as
  // soon as the speech is transcribed, with or without feedback.
  const cues = useMemo(() => buildCues(review.transcript ?? []), [review.transcript]);
  const cue = showCaptions ? cues.find((c) => curTime >= c.start && curTime < c.end) : undefined;
  const [gateKey, setGateKey] = useState<number | null>(null);

  // "Pause at notes": each note stops the video once as the playhead reaches it.
  const firedRef = useRef(new Set<number>());
  const lastTRef = useRef<number | null>(null);
  const gateOpenRef = useRef(false);
  const pauseRef = useRef(pauseAtNotes);
  pauseRef.current = pauseAtNotes;

  function handleTime(t: number) {
    setCurTime(t);
    if (mode === "clock" && t >= duration) player.pause(); // a clock has no natural end
    if (gateOpenRef.current || !notes.length) return;
    // Scrubbing backwards re-arms the notes ahead of the new position.
    if (lastTRef.current != null && t < lastTRef.current - 1.2) {
      for (const n of notes) if (n.start != null && n.start > t + 0.25) firedRef.current.delete(n.key);
    }
    lastTRef.current = t;
    if (!pauseRef.current) return;
    for (const n of notes) {
      if (n.start == null || firedRef.current.has(n.key)) continue;
      if (t > n.start + 2.5) {
        firedRef.current.add(n.key); // jumped past it
        continue;
      }
      if (t >= n.start - 0.15) {
        gateOpenRef.current = true;
        firedRef.current.add(n.key);
        player.pause();
        setGateKey(n.key);
        setStepIdx(stepOfNote(n.key));
        setPanel("steps");
      }
      break; // notes are time-ordered: nothing later is due yet
    }
  }

  const player = usePlayer(mode, ytId, mountId, handleTime);

  function seek(s: number) {
    gateOpenRef.current = false;
    setGateKey(null);
    // A deliberate jump must not instantly stop on the note jumped to.
    for (const n of notes) if (n.start != null && n.start >= s - 0.25 && n.start < s + 2.5) firedRef.current.add(n.key);
    lastTRef.current = s;
    player.seek(s);
  }

  function resume() {
    gateOpenRef.current = false;
    setGateKey(null);
    player.play();
  }

  /** Show a note's card and play the video from just before its moment. */
  function seekToNote(note: Note) {
    setStepIdx(stepOfNote(note.key));
    setPanel("steps");
    if (note.start != null) seek(Math.max(0, note.start - LEAD_IN));
  }

  /** Show feedback item i; a note also takes the video to its moment. */
  function goTo(i: number) {
    const next = Math.max(0, Math.min(steps.length - 1, i));
    const s = steps[next];
    if (s?.kind === "note") return seekToNote(s.note);
    setStepIdx(next);
    setPanel("steps");
  }

  // While playing, the feedback follows the video to whichever note it's on.
  const nowKey = currentNoteKey(notes, curTime);
  useEffect(() => {
    if (player.playing && nowKey != null) setStepIdx(stepOfNote(nowKey));
  }, [nowKey, player.playing]);

  // ← / → step through the feedback.
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const stepIdxRef = useRef(stepIdx);
  stepIdxRef.current = stepIdx;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.altKey || e.metaKey || e.ctrlKey || el.tagName === "INPUT" || el.tagName === "TEXTAREA") return;
      if (e.key === "ArrowRight") goToRef.current(stepIdxRef.current + 1);
      if (e.key === "ArrowLeft") goToRef.current(stepIdxRef.current - 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const lastSectionEnd = fb ? parseRange(fb.sections[fb.sections.length - 1]?.range).end : null;
  const duration = review.durationSeconds ?? player.duration ?? lastSectionEnd ?? 60;
  const current = steps[Math.min(stepIdx, steps.length - 1)];
  const isLast = stepIdx >= steps.length - 1;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto lg:overflow-hidden">
      {/* header: one line */}
      <div className="flex flex-shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-3">
          <button type="button" onClick={onBack} className={backLink}>
            <ArrowLeft className="h-3.5 w-3.5" /> All reviews
          </button>
          <h2 className="min-w-0 truncate text-[18px] font-bold text-[#1f2430]">{review.title}</h2>
          <span className="hidden flex-shrink-0 text-[12.5px] text-[#6b7280] sm:inline">
            {[review.studentName, review.format, fmtClock(duration)].filter(Boolean).join(" · ")}
          </span>
        </div>
        {fb && (
          <button
            type="button"
            onClick={() => void downloadNotesPdf(review, fb)}
            className="inline-flex items-center gap-1.5 rounded-[3px] border border-[#e0e0e0] bg-white px-3 py-1.5 text-[12.5px] font-semibold text-[#1f2430]"
          >
            <Download className="h-3.5 w-3.5" /> Download notes
          </button>
        )}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
        {/* left: the player, its timeline, the sections */}
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px]" style={{ background: C.dark }}>
            <div className="relative aspect-video w-full lg:aspect-auto lg:min-h-0 lg:flex-1">
              {mode === "youtube" && <div id={mountId} className="absolute inset-0 h-full w-full" />}
              {mode === "file" && fileUrl && (
                <video {...player.videoProps} src={fileUrl} controls playsInline preload="metadata" className="absolute inset-0 h-full w-full bg-black" />
              )}
              {mode === "clock" && (
                <div
                  className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center"
                  style={{ backgroundImage: "repeating-linear-gradient(135deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 11px)" }}
                >
                  <button
                    type="button"
                    onClick={player.playing ? player.pause : player.play}
                    aria-label={player.playing ? "Pause" : "Play"}
                    className="grid h-[68px] w-[68px] place-items-center rounded-full"
                    style={{ background: C.accentBright }}
                  >
                    {player.playing ? <Pause className="h-7 w-7" /> : <Play className="ml-1 h-7 w-7" fill={C.ink} />}
                  </button>
                  <p className="px-6 text-[12px]" style={{ color: C.darkMuted }}>
                    This video can&apos;t play here, so the notes play against a clock.{" "}
                    {review.videoUrl && (
                      <a href={review.videoUrl} target="_blank" rel="noopener noreferrer" className="font-bold underline" style={{ color: C.accentBright }}>
                        Open the video
                      </a>
                    )}
                  </p>
                </div>
              )}
              {/* Above the player's own controls, and never in the way of a click. */}
              {cue && (
                <div className="pointer-events-none absolute inset-x-0 bottom-14 z-10 flex justify-center px-4">
                  <p className="max-w-[min(90%,640px)] rounded-[4px] bg-black/75 px-3 py-1.5 text-center text-[15px] font-medium leading-snug text-white">
                    {cue.text}
                  </p>
                </div>
              )}
            </div>

            <Timeline notes={notes} duration={duration} curTime={curTime} onSeek={seek} onPickNote={seekToNote} />

            <div className="flex flex-shrink-0 items-center gap-3 px-4 pb-3 pt-1">
              <button
                type="button"
                onClick={player.playing ? player.pause : player.play}
                aria-label={player.playing ? "Pause" : "Play"}
                className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-full"
                style={{ background: C.accentBright }}
              >
                {player.playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" fill={C.ink} />}
              </button>
              <span className="text-[13px] font-semibold tabular-nums" style={{ color: C.darkInk }}>
                {fmtClock(curTime)} / {fmtClock(duration)}
              </span>
              <div className="ml-auto flex items-center gap-2">
              {cues.length > 0 && (
                <button
                  type="button"
                  aria-pressed={showCaptions}
                  aria-label="Captions"
                  title={showCaptions ? "Hide captions" : "Show captions"}
                  onClick={() => setShowCaptions(!showCaptions)}
                  className="rounded-full px-3 py-1.5 text-[12px] font-bold"
                  style={
                    showCaptions
                      ? { background: C.accentBright, color: C.ink }
                      : { background: C.darkSoft, color: C.darkMuted, border: `1px solid ${C.darkLine}` }
                  }
                >
                  CC
                </button>
              )}
              {fb && (
                <button
                  type="button"
                  aria-pressed={pauseAtNotes}
                  onClick={() => {
                    setPauseAtNotes(!pauseAtNotes);
                    if (pauseAtNotes && gateOpenRef.current) resume(); // turning it off mid-stop carries on
                  }}
                  className="rounded-full px-3 py-1.5 text-[12px] font-bold"
                  style={
                    pauseAtNotes
                      ? { background: C.accentBright, color: C.ink }
                      : { background: C.darkSoft, color: C.darkMuted, border: `1px solid ${C.darkLine}` }
                  }
                >
                  Pause at notes
                </button>
              )}
              </div>
            </div>
          </div>

          {fb && (
            <div className="flex flex-shrink-0 gap-2 overflow-x-auto">
              <button
                type="button"
                onClick={() => goTo(0)}
                className={`min-w-[96px] flex-none rounded-[3px] border px-3 py-1.5 text-left transition-colors ${
                  current?.kind === "overview" ? "border-[#fde68a] border-b-2 border-b-[#facc15] bg-[#fefce8]" : "border-[#e0e0e0] bg-white"
                }`}
              >
                <div className="truncate text-[13px] font-bold text-[#1f2430]">Overview</div>
                <div className="truncate text-[11.5px] tabular-nums text-[#6b7280]">
                  <span className="font-semibold text-[#ca8a04]">{letterGrade(fb.score)}</span> · {fb.score.toFixed(1)}/10
                </div>
              </button>
              {fb.sections.map((sec, i) => {
                const count = sec.strengths.length + sec.improvements.length;
                const first = notes.find((n) => n.section === i && n.start != null);
                const active = current?.kind === "note" && current.note.section === i;
                return (
                  <button
                    key={sec.title + i}
                    type="button"
                    onClick={() => (first ? goTo(stepOfNote(first.key)) : seek(parseRange(sec.range).start ?? 0))}
                    className={`min-w-[120px] flex-1 rounded-[3px] border px-3 py-1.5 text-left transition-colors ${
                      active ? "border-[#fde68a] border-b-2 border-b-[#facc15] bg-[#fefce8]" : "border-[#e0e0e0] bg-white"
                    }`}
                  >
                    <div className="truncate text-[13px] font-bold text-[#1f2430]">{sec.title}</div>
                    <div className="truncate text-[11.5px] tabular-nums text-[#6b7280]">
                      {sec.range} · <span className="font-semibold text-[#ca8a04]">{count === 1 ? "1 note" : `${count} notes`}</span>
                    </div>
                  </button>
                );
              })}
              {wrapUpIdx >= 0 && (
                <button
                  type="button"
                  onClick={() => goTo(wrapUpIdx)}
                  className={`min-w-[96px] flex-none rounded-[3px] border px-3 py-1.5 text-left transition-colors ${
                    stepIdx >= wrapUpIdx ? "border-[#fde68a] border-b-2 border-b-[#facc15] bg-[#fefce8]" : "border-[#e0e0e0] bg-white"
                  }`}
                >
                  <div className="truncate text-[13px] font-bold text-[#1f2430]">Summary</div>
                  <div className="truncate text-[11.5px] text-[#6b7280]">
                    {steps.length - wrapUpIdx === 1 ? "Wrap-up" : `${steps.length - wrapUpIdx} parts`}
                  </div>
                </button>
              )}
            </div>
          )}
        </div>

        {/* right: the feedback one item at a time, or the analysis status */}
        {fb ? (
          <section aria-label="Feedback" className="flex min-h-[380px] min-w-0 flex-col overflow-hidden rounded-[3px] border border-[#e0e0e0] bg-white lg:min-h-0">
            <header className="flex flex-shrink-0 items-center gap-3 border-b border-[#e0e0e0] px-4 py-3">
              <Segments total={steps.length} index={stepIdx} onPick={goTo} labels={stepLabels} />
              <span className="flex-shrink-0 text-[12.5px] font-semibold tabular-nums text-[#6b7280]">
                {stepIdx + 1} of {steps.length}
              </span>
              {(
                [
                  ["notes", "Notes", <List className="h-3.5 w-3.5" />],
                  ["transcript", "Transcript", <FileText className="h-3.5 w-3.5" />],
                ] as const
              ).map(([value, label, icon]) => {
                const on = panel === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setPanel(on ? "steps" : value)}
                    className={`inline-flex flex-shrink-0 items-center gap-1 rounded-[3px] border px-2 py-1 text-[11.5px] font-semibold ${
                      on ? "border-[#ca8a04] bg-[#fefce8] text-[#ca8a04]" : "border-[#e0e0e0] text-[#6b7280]"
                    }`}
                  >
                    {on ? <X className="h-3.5 w-3.5" /> : icon} {label}
                  </button>
                );
              })}
            </header>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5">
              {panel === "transcript" ? (
                <Transcript review={review} curTime={curTime} onSeek={seek} />
              ) : panel === "notes" ? (
                <AllNotes feedback={fb} notes={notes} currentKey={nowKey} onPick={seekToNote} />
              ) : (
                <div className="my-auto">
                  {current?.kind === "overview" && <Overview feedback={fb} notes={notes} />}
                  {current?.kind === "note" && (
                    <NoteCard
                      note={current.note}
                      total={notes.length}
                      section={fb.sections[current.note.section]?.title}
                      paused={gateKey === current.note.key}
                      onReplay={() => seekToNote(current.note)}
                    />
                  )}
                  {current?.kind === "summary" && <Summary feedback={fb} />}
                  {current?.kind === "next" && (
                    <Listed title="Next time" items={fb.coachSummary?.improvements ?? []} />
                  )}
                  {current?.kind === "tips" && (
                    <Listed title="Speaking tips" items={fb.sections.flatMap((s) => (s.speakingTips ? [`${s.title}: ${s.speakingTips}`] : []))} />
                  )}
                </div>
              )}
            </div>

            <footer className="flex flex-shrink-0 items-center justify-between gap-2 border-t border-[#e0e0e0] px-4 py-3">
              <button type="button" onClick={() => goTo(stepIdx - 1)} disabled={stepIdx === 0} className={ghostBtn}>
                <ChevronLeft className="h-4 w-4" /> Previous
              </button>
              {gateKey != null ? (
                // Stopped at a note: carrying on is the main move; skipping ahead is still one press.
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => goTo(stepIdx + 1)} disabled={isLast} className={ghostBtn}>
                    Next <ChevronRight className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={resume} autoFocus className={primaryBtn}>
                    <Play className="h-4 w-4" fill="currentColor" /> Resume
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => (isLast ? onBack() : goTo(stepIdx + 1))} className={`${primaryBtn} min-w-[132px]`}>
                  {isLast ? "Done" : stepIdx === 0 && notes.length ? "First note" : "Next"} <ChevronRight className="h-4 w-4" />
                </button>
              )}
            </footer>
          </section>
        ) : (
          <StatusPanel review={review} onRetry={onRetry} />
        )}
      </div>
    </div>
  );
}

/** Shown instead of the feedback until it exists: processing, or failed with the reason. */
function StatusPanel({ review, onRetry }: { review: Review; onRetry: () => void }) {
  const failed = review.status === "FAILED";
  const pct = review.progress == null ? null : Math.round(review.progress * 100);
  return (
    <div className="flex flex-col gap-3 self-start rounded-[3px] border border-[#e0e0e0] bg-white p-5">
      <div className="text-[11px] font-extrabold uppercase tracking-widest text-[#ca8a04]">AI analysis</div>
      {failed ? (
        <>
          <div role="alert" className="rounded-[3px] border border-red-200 bg-red-50 px-3 py-2.5">
            <p className="text-[14px] font-semibold text-red-800">The analysis didn&apos;t work.</p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-red-700">{review.error || "No reason was given."}</p>
          </div>
          {review.isOwn ? (
            <button type="button" onClick={onRetry} className={primaryBtn}>
              <RotateCcw className="h-4 w-4" /> Retry analysis
            </button>
          ) : (
            <p className="text-[13px] text-[#6b7280]">The student can retry it.</p>
          )}
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-[16px] font-semibold text-[#1f2430]">
            <Loader2 className="h-4 w-4 animate-spin text-[#ca8a04]" />
            {review.stage || (review.status === "QUEUED" ? "Waiting to start" : "Analyzing the speech")}…
          </p>
          {pct != null && <ProgressBar pct={pct} />}
          <p className="text-[13px] text-[#6b7280]">This can take a few minutes. You can leave this page; the review keeps going.</p>
        </>
      )}
    </div>
  );
}

// ───────────────────────── feedback screens ─────────────────────────

function Overview({ feedback, notes }: { feedback: VideoFeedback; notes: Note[] }) {
  const strengths = notes.filter((n) => n.good).length;
  const improvements = notes.length - strengths;
  const m = feedback.metrics;
  const metrics: [number, string][] = [];
  if (m?.wordsPerMinute != null) metrics.push([m.wordsPerMinute, "words / min"]);
  if (m?.fillerWords != null) metrics.push([m.fillerWords, "filler words"]);
  if (m?.longPauses != null) metrics.push([m.longPauses, "long pauses"]);
  return (
    <div className="space-y-4">
      <div className="rounded-[10px] p-5" style={{ background: C.dark }}>
        <div className="text-[10.5px] font-extrabold uppercase tracking-widest" style={{ color: C.darkMuted }}>
          Overall grade
        </div>
        <div className="mt-1.5 flex items-baseline gap-3">
          <span className="text-[52px] font-extrabold leading-none" style={{ color: C.accentBright }}>
            {letterGrade(feedback.score)}
          </span>
          <span className="text-[12.5px] font-semibold tabular-nums" style={{ color: C.darkMuted }}>
            {feedback.score.toFixed(1)}/10
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3 border-t pt-4" style={{ borderColor: C.darkLine }}>
          {feedback.scoreBreakdown.map((c) => (
            <div key={c.name} className="flex min-w-0 items-baseline justify-between gap-2">
              <dt className="truncate text-[12.5px]" style={{ color: C.darkMuted }}>
                {c.name}
              </dt>
              <dd className="text-[16px] font-extrabold" style={{ color: C.darkInk }} title={c.value === null ? undefined : `${c.value.toFixed(1)}/10`}>
                {c.value === null ? "Not scored" : letterGrade(c.value)}
              </dd>
            </div>
          ))}
        </dl>
        {metrics.length > 0 && (
          <dl className="mt-4 grid grid-cols-3 gap-2 border-t pt-4" style={{ borderColor: C.darkLine }}>
            {metrics.map(([value, label]) => (
              <div key={label} className="rounded-[6px] px-2.5 py-2" style={{ background: C.darkSoft, border: `1px solid ${C.darkLine}` }}>
                <dd className="text-[20px] font-extrabold leading-none tabular-nums" style={{ color: C.darkInk }}>
                  {Math.round(value)}
                </dd>
                <dt className="mt-1 text-[11px]" style={{ color: C.darkMuted }}>
                  {label}
                </dt>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div>
        {(feedback.coachSummary?.headline || feedback.scoreLabel) && (
          <p className="text-[17px] font-semibold leading-snug text-[#1f2430]">{feedback.coachSummary?.headline || feedback.scoreLabel}</p>
        )}
        <p className="mt-1 text-[13px] text-[#6b7280]">
          {notes.length
            ? `${strengths} ${strengths === 1 ? "strength" : "strengths"} · ${improvements} to work on. Step through them next.`
            : "No timestamped notes on this round."}
        </p>
      </div>
    </div>
  );
}

function NoteCard({ note, total, section, paused, onReplay }: { note: Note; total: number; section?: string; paused: boolean; onReplay: () => void }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          className="rounded-[2px] px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-[#1f2430]"
          style={{ background: note.good ? "#86efac" : "#fcd34d" }}
        >
          {note.good ? "Strength" : "Improvement"}
        </span>
        <span className="text-[12.5px] font-bold tabular-nums text-[#ca8a04]">{note.time}</span>
        {section && <span className="truncate text-[12px] text-[#6b7280]">{section}</span>}
      </div>
      <p className="border-l-[3px] pl-3 text-[18px] font-medium leading-snug text-[#1f2430]" style={{ borderColor: note.good ? C.good : C.warn }}>
        {note.text}
      </p>
      <div className="flex items-center justify-between gap-3 text-[12px] text-[#6b7280]">
        <span>{paused ? "Paused here." : `Note ${note.key + 1} of ${total}`}</span>
        {note.start != null && (
          <button type="button" onClick={onReplay} className="inline-flex items-center gap-1 font-semibold text-[#ca8a04] hover:text-[#1f2430]">
            <RotateCcw className="h-3.5 w-3.5" /> Watch from {note.time}
          </button>
        )}
      </div>
    </div>
  );
}

function Summary({ feedback }: { feedback: VideoFeedback }) {
  const cs = feedback.coachSummary;
  return (
    <div className="space-y-3">
      <div className="text-[11px] font-extrabold uppercase tracking-widest text-[#6b7280]">Summary</div>
      <p className="text-[14.5px] leading-relaxed text-[#1f2430]">{cs?.body || feedback.scoreSummary}</p>
      {cs && (
        <div className="flex items-center gap-2.5 border-t border-[#e0e0e0] pt-3">
          <span className="grid h-7 w-7 place-items-center rounded-full border border-[#e0e0e0] bg-[#f5f4f0] text-[11px] font-extrabold text-[#1f2430]">
            {cs.initials}
          </span>
          <span className="text-[12.5px] text-[#6b7280]">
            {cs.author} · {cs.date}
          </span>
        </div>
      )}
    </div>
  );
}

function Listed({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="space-y-3">
      <div className="text-[11px] font-extrabold uppercase tracking-widest text-[#ca8a04]">{title}</div>
      <ol className="space-y-2.5">
        {items.map((text, i) => (
          <li key={i} className="flex items-start gap-2.5">
            <span className="mt-[1px] grid h-5 w-5 flex-shrink-0 place-items-center rounded-full border border-[#fde68a] bg-[#fefce8] text-[11px] font-extrabold text-[#ca8a04]">
              {i + 1}
            </span>
            <span className="text-[14px] leading-snug text-[#1f2430]">{text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The track under the player: a tick per note (green strength, yellow improvement) and the playhead. */
function Timeline({
  notes,
  duration,
  curTime,
  onSeek,
  onPickNote,
}: {
  notes: Note[];
  duration: number;
  curTime: number;
  onSeek: (s: number) => void;
  onPickNote: (note: Note) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const span = Math.max(duration, 1);
  const pct = (s: number) => Math.max(0, Math.min(100, (s / span) * 100));
  const timeAt = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span;
  };
  return (
    <div className="flex-shrink-0 px-4 pt-3">
      <div
        ref={trackRef}
        onClick={(e) => onSeek(timeAt(e.clientX))}
        className="relative h-[30px] cursor-pointer rounded-[4px]"
        style={{ background: C.darkSoft, border: `1px solid ${C.darkLine}` }}
      >
        {/* A range note's span, behind the ticks. */}
        {notes.map(
          (n) =>
            n.start != null &&
            n.end != null &&
            n.end > n.start && (
              <div
                key={`span-${n.key}`}
                className="pointer-events-none absolute bottom-[5px] top-[5px] rounded-[2px] opacity-30"
                style={{ left: `${pct(n.start)}%`, width: `${pct(n.end) - pct(n.start)}%`, background: n.good ? C.good : C.warn }}
              />
            ),
        )}
        {notes.map(
          (n) =>
            n.start != null && (
              <button
                key={n.key}
                type="button"
                aria-label={`${n.time} ${n.good ? "strength" : "improvement"}`}
                title={`${n.time} · ${n.good ? "Strength" : "Improvement"}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onPickNote(n);
                }}
                className="absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-[1px]"
                style={{ left: `${Math.max(1, Math.min(99, (n.start / span) * 100))}%`, background: n.good ? C.good : C.warn }}
              />
            ),
        )}
        <div
          className="pointer-events-none absolute bottom-0 top-0 w-[2px] -translate-x-1/2"
          style={{ left: `${Math.min(1, curTime / span) * 100}%`, background: C.accentBright }}
        />
      </div>
    </div>
  );
}

/** Every section with all its strengths and improvements. Picking a note plays the video from it. */
function AllNotes({
  feedback,
  notes,
  currentKey,
  onPick,
}: {
  feedback: VideoFeedback;
  notes: Note[];
  currentKey: number | null;
  onPick: (note: Note) => void;
}) {
  return (
    <div className="space-y-6">
      {feedback.sections.map((sec, i) => {
        const mine = notes.filter((n) => n.section === i);
        const groups = [
          { title: "Strengths", good: true, items: mine.filter((n) => n.good) },
          { title: "Improvements", good: false, items: mine.filter((n) => !n.good) },
        ].filter((g) => g.items.length > 0);
        return (
          <section key={sec.title + i} aria-label={sec.title} className="space-y-3">
            <div className="flex items-baseline justify-between gap-2 border-b border-[#e0e0e0] pb-1.5">
              <h3 className="truncate text-[14px] font-bold text-[#1f2430]">{sec.title}</h3>
              <span className="flex-shrink-0 text-[11.5px] tabular-nums text-[#6b7280]">{sec.range}</span>
            </div>
            {groups.map((g) => (
              <div key={g.title} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span
                    className="rounded-[2px] px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-[#1f2430]"
                    style={{ background: g.good ? "#86efac" : "#fcd34d" }}
                  >
                    {g.title}
                  </span>
                </div>
                <ul className="space-y-0.5">
                  {g.items.map((n) => (
                    <li key={n.key}>
                      <button
                        type="button"
                        onClick={() => onPick(n)}
                        disabled={n.start == null}
                        aria-current={n.key === currentKey ? "true" : undefined}
                        className={`flex w-full items-start gap-2.5 rounded-[3px] border-l-[3px] px-2 py-1.5 text-left transition-colors hover:bg-[#fefce8] disabled:cursor-default ${
                          n.key === currentKey ? "bg-[#fefce8]" : ""
                        }`}
                        style={{ borderColor: g.good ? C.good : C.warn }}
                      >
                        <span className="min-w-[42px] flex-shrink-0 text-[11.5px] font-bold tabular-nums text-[#ca8a04]">{n.time}</span>
                        <span className="min-w-0 flex-1 text-[13px] leading-snug text-[#1f2430]">{n.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {sec.speakingTips && (
              <p className="text-[12.5px] leading-snug text-[#6b7280]">
                <span className="font-semibold text-[#1f2430]">Speaking tips: </span>
                {sec.speakingTips}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Transcript({ review, curTime, onSeek }: { review: Review; curTime: number; onSeek: (s: number) => void }) {
  const lines = review.transcript ?? [];
  const [query, setQuery] = useState("");
  const hits = useMemo(() => searchTranscript(lines, query), [lines, query]);
  if (!lines.length) return <p className="my-auto text-center text-[13px] text-[#6b7280]">No transcript on this round.</p>;
  const searching = query.trim().length > 0;
  return (
    <div className="space-y-1.5">
      <div className="sticky -top-5 z-10 -mx-1 -mt-5 bg-white px-1 pb-2 pt-5">
        <label className="flex items-center gap-2 rounded-[3px] border border-[#e0e0e0] px-2.5 py-1.5 focus-within:border-[#ca8a04]">
          <Search className="h-3.5 w-3.5 flex-shrink-0 text-[#6b7280]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search what was said"
            aria-label="Search the transcript"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[#1f2430] outline-none placeholder:text-[#9ca3af]"
          />
          {searching && (
            <span role="status" className="flex-shrink-0 text-[11.5px] tabular-nums text-[#6b7280]">
              {hits.length === 0 ? "No matches" : hits.length === 1 ? "1 match" : `${hits.length} matches`}
            </span>
          )}
        </label>
      </div>
      {searching &&
        hits.map((h, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onSeek(h.time)}
            className="flex w-full items-start gap-2.5 rounded-[3px] px-1 text-left transition-colors hover:bg-[#fefce8]"
          >
            <span className="min-w-[42px] flex-shrink-0 text-[11.5px] font-bold tabular-nums text-[#ca8a04]">{fmtClock(h.time)}</span>
            <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[#1f2430]">
              {h.before}
              <mark className="rounded-[2px] bg-[#fde68a] px-0.5 text-[#1f2430]">{h.match}</mark>
              {h.after}
            </span>
          </button>
        ))}
      {!searching && lines.map((l, i) => {
        const now = curTime >= l.start && curTime < l.end;
        return (
          <div key={i} className={`flex items-start gap-2.5 rounded-[3px] px-1 ${now ? "bg-[#fefce8]" : ""}`}>
            <button type="button" onClick={() => onSeek(l.start)} className="min-w-[42px] flex-shrink-0 text-left text-[11.5px] font-bold tabular-nums text-[#ca8a04]">
              {fmtClock(l.start)}
            </button>
            <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[#1f2430]">{l.text}</span>
          </div>
        );
      })}
    </div>
  );
}


// ═══════════════════════════ 4. APP ═══════════════════════════
// The page to run: just Video Review, with a Student / Teacher switch at the
// top so you can see both views. Swap `mockApi` for `createHttpApi(...)` once
// the real backend exists (see README.md).


/**
 * Set VITE_API_BASE_URL (see web/.env.example) to talk to our server. Until the
 * host app's sign-in exists, the X-Dev-User header stands in for the session
 * and follows the Student / Teacher switch.
 *
 * The in-memory mock invents feedback, so it is used only when asked for with
 * VITE_USE_MOCK=true, and never in a production build. Without either setting
 * the app says it isn't connected rather than showing made-up feedback.
 */
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim();
const USE_MOCK = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK === "true";

export default function App() {
  const [role, setRole] = useState<Role>("student");
  // Mock only: the fake backend needs to know who's looking. The real API
  // knows from the session.
  if (USE_MOCK) setMockViewer(role);
  const api = useMemo<VideoReviewApi | null>(
    () =>
      USE_MOCK
        ? mockApi
        : API_BASE_URL
          ? createHttpApi({
              baseUrl: API_BASE_URL,
              getHeaders: async () => ({ "X-Dev-User": role === "teacher" ? "teacher-1" : "student-1" }),
            })
          : null,
    [role],
  );

  return (
    <div className="flex h-screen flex-col bg-[#f5f4f0] text-[#1f2430]">
      <header className="flex items-center justify-between border-b border-[#e0e0e0] bg-white px-6 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold">
          Video Review
          {USE_MOCK && (
            <span
              title="VITE_USE_MOCK is on: reviews and feedback are made up in the browser."
              className="rounded-[3px] border border-[#fde68a] bg-[#fefce8] px-1.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-wide text-[#a16207]"
            >
              Mock data
            </span>
          )}
        </span>
        <div role="radiogroup" aria-label="View as" className="flex rounded-[4px] border border-[#e0e0e0] p-0.5">
          {(["student", "teacher"] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={role === r}
              onClick={() => setRole(r)}
              className={`rounded-[3px] px-3 py-1 text-xs font-semibold capitalize transition-colors ${
                role === r ? "bg-[#facc15] text-[#1f2430]" : "text-[#6b7280] hover:text-[#1f2430]"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </header>

      {/* `key` resets the tool when switching views. */}
      <main className="min-h-0 flex-1 p-6">
        {api ? (
          <VideoReviewTool key={role} api={api} role={role} />
        ) : (
          <div role="alert" className="mx-auto mt-16 max-w-[460px] rounded-[3px] border border-red-200 bg-red-50 px-5 py-4">
            <p className="text-[15px] font-semibold text-red-800">This app isn&apos;t connected to its server.</p>
            <p className="mt-1 text-[13px] leading-snug text-red-700">
              Set VITE_API_BASE_URL in web/.env.local (or VITE_USE_MOCK=true for demo data while developing), then restart the dev
              server.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
