import { GoogleGenAI, Modality } from "@google/genai";
import { getTextModel, getTtsModel, resolveApiKey } from "./settings";
import { discoverBestLocalLlmModel, localLlmGenerate, parseLlmJson, parseModelId } from "./localAi";
import { isLocalTtsAvailable, listLocalVoices, mapCloudVoiceToLocal, parseLocalVoiceId } from "./localTts";
import { analyzeDialogueNlp, chatWithDocNlp, cleanupDictationNlp, cleanupTextNlp, explainSelectionNlp, generateNotesFromTranscriptNlp, generatePodcastScriptNlp, generateQuizNlp, summarizeTextNlp } from "./voxshelfLocalNlp";
export { resolveApiKey };
import type {
  AudioNoteMode,
  AudioTranscribeAndNoteResult,
  CharacterVoiceAssignment,
  DialogueAnalysisResult,
  SentenceDialogueTag,
  VoiceInfo,
} from "./types";
import { DEFAULT_VOICE, VOICE_NAMES } from "./voices";

export class GeminiError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
  }
}

export function ttsModels(): string[] {
  return [
    ...new Set([
      getTtsModel(),
      "gemini-3.1-flash-tts-preview",
      "gemini-3.8-flash-tts-preview",
      "gemini-2.5-flash-preview-tts",
    ]),
  ];
}

export function textModels(): string[] {
  return [
    ...new Set([
      getTextModel(),
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.8-pro",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ]),
  ];
}

export const TRANSCRIBE_MODEL = "gemini-transcribe-1";
export const LIVE_TRANSCRIBE_MODEL = "gemini-transcribe-live-1";

export function transcribeModels(): string[] {
  return [
    TRANSCRIBE_MODEL,
    "gemini-3.8-flash",
  ];
}

export function liveTranscribeModels(): string[] {
  return [LIVE_TRANSCRIBE_MODEL];
}

/** Mint a single-use ephemeral token scoped to live streaming speech-to-text. */
export async function createLiveTranscribeSessionToken(opts?: {
  key?: string | null;
  model?: string;
  languageCodes?: string[];
}): Promise<{ token: string; model: string; apiVersion: "v1alpha" }> {
  const apiKey = requireKey(opts?.key);
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1alpha" } });
  const now = Date.now();
  const candidates = opts?.model
    ? [opts.model, ...liveTranscribeModels().filter((m) => m !== opts.model)]
    : liveTranscribeModels();

  let lastError: unknown;
  for (const model of candidates) {
    try {
      const tokenRes = await ai.authTokens.create({
        config: {
          uses: 1,
          newSessionExpireTime: new Date(now + 60_000).toISOString(),
          expireTime: new Date(now + 30 * 60_000).toISOString(),
          liveConnectConstraints: {
            model,
            config: {
              responseModalities: [Modality.TEXT],
              inputAudioTranscription: opts?.languageCodes?.length
                ? { languageCodes: opts.languageCodes }
                : {},
            },
          },
        },
      });
      if (!tokenRes.name) {
        throw new GeminiError("Failed to mint live transcription ephemeral token.");
      }
      return { token: tokenRes.name, model, apiVersion: "v1alpha" };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new GeminiError("Failed to initialize live transcription session.");
}

export function requireKey(explicit?: string | null): string {
  const key = resolveApiKey(explicit);
  if (!key) {
    throw new GeminiError(
      "Gemini API key is not configured. Add one in Settings or set GEMINI_API_KEY.",
      401,
    );
  }
  return key;
}

async function geminiText(prompt: string, explicitKey?: string | null): Promise<string> {
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });
  return tryEach(textModels(), async (model) => {
    const response = await ai.models.generateContent({ model, contents: prompt });
    const text = partsText(response);
    if (!text) throw new GeminiError(`Model ${model} returned empty text.`);
    return text;
  });
}

async function callText(prompt: string, explicitKey: string | null | undefined, nlp: () => string, opts: { json?: boolean } = {}): Promise<string> {
  const configured = getTextModel();
  const parsed = parseModelId(configured);
  if (parsed.kind === "builtin") return nlp();
  if (parsed.kind === "ollama" || parsed.kind === "local") {
    try {
      return await localLlmGenerate(configured, prompt, opts);
    } catch (err) {
      console.warn("Local LLM failed, falling back to builtin NLP:", err instanceof Error ? err.message : err);
      return nlp();
    }
  }
  if (resolveApiKey(explicitKey)) return geminiText(prompt, explicitKey);
  const discovered = await discoverBestLocalLlmModel().catch(() => null);
  if (discovered) {
    try {
      return await localLlmGenerate(discovered, prompt, opts);
    } catch (err) {
      console.warn("Local LLM failed, falling back to builtin NLP:", err instanceof Error ? err.message : err);
      return nlp();
    }
  }
  return nlp();
}

function nlpFallbackForPrompt(prompt: string): string {
  const idx = prompt.lastIndexOf("---");
  const doc = idx >= 0 ? prompt.slice(idx + 3).trim() : prompt;
  return summarizeTextNlp("Document", doc || prompt, "short");
}


function partsText(response: { text?: string | null }): string {
  return (response.text ?? "").trim();
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const body = (fenced ? fenced[1] : trimmed).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object found in model response.");
  return body.slice(start, end + 1);
}

function extractJsonArray(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const body = (fenced ? fenced[1] : trimmed).trim();
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("No JSON array found in model response.");
  return body.slice(start, end + 1);
}

async function tryEach<T>(
  models: string[],
  attempt: (model: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown = null;
  for (const model of models) {
    try {
      return await attempt(model);
    } catch (err) {
      lastError = err;
      // Don't fall through on auth errors — every model would fail the same way.
      const msg = err instanceof Error ? err.message : String(err);
      if (/api key|unauthenticated|permission denied|403|401/i.test(msg)) break;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Gemini request failed");
}

export interface SynthesizedSpeech {
  pcm: Buffer;
  mimeType: string;
}

/**
 * Synthesize speech with Gemini TTS. Returns raw PCM16 bytes (see mimeType for
 * the sample rate, e.g. "audio/L16;codec=pcm;rate=24000").
 */
export async function synthesizeSpeech(
  text: string,
  voice: string,
  stylePrompt: string | undefined,
  explicitKey?: string | null,
): Promise<SynthesizedSpeech> {
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });
  const params = (model: string) => ({
    model,
    contents: text,
    config: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
      },
      ...(stylePrompt?.trim()
        ? {
            systemInstruction:
              `You are a professional audiobook narrator. Narrate with this style: ${stylePrompt.trim()}. ` +
              "Read only the provided text aloud; never add commentary, introductions, or explanations.",
          }
        : {}),
    },
  });
  // Cast shields us from SDK enum-shape drift across @google/genai versions.
  return tryEach(ttsModels(), async (model) => {
    const response = await ai.models.generateContent(
      params(model) as never,
    );
    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const inline = parts.map((p) => p.inlineData).find((d) => d?.data);
    if (!inline?.data) {
      throw new GeminiError(
        `Model ${model} returned no audio. Try another voice or check your API key.`,
      );
    }
    return {
      pcm: Buffer.from(inline.data, "base64"),
      mimeType: inline.mimeType ?? "audio/L16;codec=pcm;rate=24000",
    };
  });
}

export async function generateText(
  prompt: string,
  explicitKey?: string | null,
): Promise<string> {
  return callText(prompt, explicitKey, () => nlpFallbackForPrompt(prompt));
}

/** Transcribe recorded speech audio with Gemini's audio understanding. */
export async function transcribeAudio(
  audioBase64: string,
  mimeType: string,
  explicitKey?: string | null,
): Promise<string> {
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });
  const prompt =
    "Transcribe the speech in this audio recording exactly as spoken, in the speaker's language. " +
    "Return only the transcription text with basic sentence punctuation. " +
    "If there is no intelligible speech, reply with an empty string.";
  return tryEach(transcribeModels(), async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: [
        { text: prompt },
        { inlineData: { mimeType, data: audioBase64 } },
      ],
    });
    return partsText(response);
  });
}

function normalizeAudioNotes(parsed: unknown): AudioTranscribeAndNoteResult {
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid audio transcription JSON response.");
  }
  const obj = parsed as Record<string, unknown>;
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim().slice(0, 300)
      : "Audio Recording";
  const transcript = typeof obj.transcript === "string" ? obj.transcript.trim() : "";
  const summary = typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : null;
  const notes = typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim() : null;
  const actionItems = Array.isArray(obj.actionItems)
    ? obj.actionItems
        .map((item) => String(item).trim())
        .filter(Boolean)
        .slice(0, 30)
    : [];
  const keyPoints = Array.isArray(obj.keyPoints)
    ? obj.keyPoints
        .map((item) => String(item).trim())
        .filter(Boolean)
        .slice(0, 30)
    : [];

  return {
    title,
    transcript,
    summary,
    notes,
    actionItems,
    keyPoints,
  };
}

/** Transcribe audio and generate structured notes, summary, action items and key points using Gemini. */
export async function transcribeAndNoteAudio(
  audioBase64: string,
  mimeType: string,
  mode: AudioNoteMode = "notes",
  explicitKey?: string | null,
): Promise<AudioTranscribeAndNoteResult> {
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });

  let modeInstruction = "Analyze this audio recording and generate structured notes.";
  if (mode === "meeting") {
    modeInstruction =
      "Analyze this audio recording as a meeting or discussion. Focus on:\n" +
      "1) Full verbatim or clean transcription of spoken content;\n" +
      "2) Executive summary of the meeting;\n" +
      "3) Structured meeting notes with topics, discussions, and decisions made (formatted with clean Markdown headings and bullet points);\n" +
      "4) Action items with clear owners/tasks if mentioned;\n" +
      "5) Key points and takeaways.";
  } else if (mode === "lecture") {
    modeInstruction =
      "Analyze this audio recording as an educational lecture, presentation, or study session. Focus on:\n" +
      "1) Full accurate transcription of the lecture;\n" +
      "2) High-level summary of the lecture;\n" +
      "3) Detailed structured study notes covering concepts, definitions, explanations, and structure (formatted with clean Markdown);\n" +
      "4) Suggested study/action items or review questions;\n" +
      "5) Key points and core takeaways.";
  } else if (mode === "transcript-only") {
    modeInstruction =
      "Transcribe this audio recording completely and accurately. Focus on:\n" +
      "1) Full accurate transcription of all speech in the recording;\n" +
      "2) A concise, descriptive title;\n" +
      "3) A brief 1-2 sentence overview in summary;\n" +
      "4) Core key points if applicable.";
  } else {
    // "notes" mode
    modeInstruction =
      "Analyze this audio recording or voice memo. Focus on:\n" +
      "1) Full accurate transcription of the recording;\n" +
      "2) A descriptive title;\n" +
      "3) A concise summary;\n" +
      "4) Comprehensive, well-structured notes (formatted with clean Markdown);\n" +
      "5) Action items or follow-ups mentioned;\n" +
      "6) Key bullet takeaways.";
  }

  const prompt =
    `${modeInstruction}\n\n` +
    "Return a valid JSON object matching the requested schema with properties:\n" +
    '- "title": concise, descriptive title for this recording (string)\n' +
    '- "transcript": full transcription of all speech in the recording (string)\n' +
    '- "summary": concise summary paragraph (string)\n' +
    '- "notes": comprehensive structured notes with markdown formatting (string)\n' +
    '- "actionItems": array of specific action items or tasks (string[])\n' +
    '- "keyPoints": array of main takeaways and key points (string[])\n\n' +
    "If no speech is audible, provide an empty transcript and explain that in the summary.";

  const schema = {
    type: "object",
    properties: {
      title: { type: "string" },
      transcript: { type: "string" },
      summary: { type: "string" },
      notes: { type: "string" },
      actionItems: {
        type: "array",
        items: { type: "string" },
      },
      keyPoints: {
        type: "array",
        items: { type: "string" },
      },
    },
    required: ["title", "transcript", "summary", "notes", "actionItems", "keyPoints"],
  };

  if (mode === "transcript-only") {
    const transcript = await transcribeAudio(audioBase64, mimeType, explicitKey);
    const structured = await generateNotesFromTranscript(transcript, "transcript-only", explicitKey);
    return {
      ...structured,
      transcript: structured.transcript || transcript,
    };
  }

  const models = ["gemini-3.8-flash", TRANSCRIBE_MODEL, "gemini-3.7-flash"];

  return tryEach(models, async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: [
        { text: prompt },
        { inlineData: { mimeType, data: audioBase64 } },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: schema,
      },
    } as never);

    const raw = partsText(response);
    if (!raw) throw new GeminiError(`Model ${model} returned empty response.`);
    const parsed = JSON.parse(extractJsonObject(raw));
    return normalizeAudioNotes(parsed);
  });
}

/** Generate structured notes directly from an existing transcript without re-uploading audio. */
export async function generateNotesFromTranscript(
  transcript: string,
  mode: AudioNoteMode = "notes",
  explicitKey?: string | null,
): Promise<AudioTranscribeAndNoteResult> {
  const configuredNotes = parseModelId(getTextModel());
  if (configuredNotes.kind === "builtin") return generateNotesFromTranscriptNlp(transcript, mode);
  if (configuredNotes.kind === "ollama" || configuredNotes.kind === "local" || !resolveApiKey(explicitKey)) {
    try {
      const raw = await callText(`Return ONLY valid JSON with title, transcript, summary, notes, actionItems, keyPoints for this transcript (mode: ${mode}):\n\n${transcript.slice(0, 12000)}`, explicitKey, () => JSON.stringify(generateNotesFromTranscriptNlp(transcript, mode)), { json: true });
      const parsed = parseLlmJson<Record<string, unknown>>(raw, "object");
      return normalizeAudioNotes({ ...parsed, transcript: typeof parsed.transcript === "string" && parsed.transcript ? parsed.transcript : transcript });
    } catch {
      return generateNotesFromTranscriptNlp(transcript, mode);
    }
  }
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });

  let modeInstruction = "Analyze this spoken transcript and generate structured notes.";
  if (mode === "meeting") {
    modeInstruction =
      "Analyze this transcript as a meeting. Generate an executive summary, structured discussion notes with headings, action items with owners, and key takeaways.";
  } else if (mode === "lecture") {
    modeInstruction =
      "Analyze this transcript as an educational lecture. Generate a summary, structured study notes with concepts and definitions, action items, and key takeaways.";
  } else {
    modeInstruction =
      "Analyze this spoken transcript. Generate a concise title, a summary, structured notes with markdown formatting, action items, and key points.";
  }

  const prompt =
    `${modeInstruction}\n\nTranscript:\n${transcript}\n\n` +
    "Return a valid JSON object matching the requested schema with properties: title, transcript, summary, notes, actionItems, keyPoints.";

  const schema = {
    type: "object",
    properties: {
      title: { type: "string" },
      transcript: { type: "string" },
      summary: { type: "string" },
      notes: { type: "string" },
      actionItems: { type: "array", items: { type: "string" } },
      keyPoints: { type: "array", items: { type: "string" } },
    },
    required: ["title", "summary", "notes", "actionItems", "keyPoints"],
  };

  return tryEach(textModels(), async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: schema,
      },
    } as never);

    const raw = partsText(response);
    if (!raw) throw new GeminiError(`Model ${model} returned empty response.`);
    const parsed = JSON.parse(extractJsonObject(raw));
    parsed.transcript = parsed.transcript || transcript;
    return normalizeAudioNotes(parsed);
  });
}

/** OCR / transcription of an image with Gemini's vision understanding. */
export async function transcribeImage(
  imageBase64: string,
  mimeType: string,
  explicitKey?: string | null,
): Promise<string> {
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });
  const prompt =
    "Transcribe all readable text in this image exactly as it appears. " +
    "Preserve paragraph breaks and reading order. " +
    "Fix obvious scan artifacts (broken words across lines) but do not summarize, translate, or add commentary. " +
    "If there is no readable text, reply with an empty string.";
  return tryEach(textModels(), async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: [
        { text: prompt },
        { inlineData: { mimeType, data: imageBase64 } },
      ],
    });
    return partsText(response);
  });
}

function splitForCleanup(text: string, maxChars = 12000): string[] {
  if (text.length <= maxChars) return [text];
  const paras = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";
  for (const p of paras) {
    if ((current + "\n\n" + p).length <= maxChars) {
      current = current ? `${current}\n\n${p}` : p;
    } else {
      if (current) chunks.push(current);
      current = p.length > maxChars ? p.slice(0, maxChars) : p;
      if (p.length > maxChars) {
        chunks.push(current);
        current = "";
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** AI cleanup for OCR / extraction artifacts: joins hyphenated words, fixes spacing. */
export async function cleanupText(
  text: string,
  explicitKey?: string | null,
): Promise<string> {
  if (parseModelId(getTextModel()).kind === "builtin") return cleanupTextNlp(text);
  const chunks = splitForCleanup(text);
  const cleaned: string[] = [];
  for (const chunk of chunks) {
    const prompt =
      "Clean up the following extracted text for text-to-speech reading. " +
      "Join words broken across line breaks, remove OCR junk characters, normalize whitespace, " +
      "and fix obvious punctuation spacing. Do not summarize, translate, reorder, or add any commentary. " +
      "Return only the cleaned text.\n\n---\n" +
      chunk;
    const out = await callText(prompt, explicitKey, () => cleanupTextNlp(chunk));
    cleaned.push(out || chunk);
  }
  return cleaned.join("\n\n").trim();
}

export async function summarizeDocument(
  title: string,
  text: string,
  length: "short" | "detailed" = "short",
  explicitKey?: string | null,
): Promise<string> {
  if (parseModelId(getTextModel()).kind === "builtin") return summarizeTextNlp(title, text, length);
  const ask = async (prompt: string): Promise<string> =>
    callText(prompt, explicitKey, () => summarizeTextNlp(title, text, length));

  // Map-reduce for long documents.
  if (text.length > 16000) {
    const chunks = splitForCleanup(text, 14000);
    const partials: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      partials.push(
        await ask(
          `Summarize part ${i + 1} of ${chunks.length} of the document "${title}" in a few sentences. Return only the summary.\n\n---\n${chunks[i]}`,
        ),
      );
    }
    return ask(
      `Combine these part-summaries of "${title}" into one coherent ${length === "short" ? "concise (~150 words)" : "detailed (~400 words)"} summary with the key points. Use plain paragraphs${length === "detailed" ? ", and short bullet lists where helpful" : ""}.\n\n---\n${partials.join("\n\n")}`,
    );
  }
  return ask(
    `Summarize the document "${title}" in a ${length === "short" ? "concise (~150 words)" : "detailed (~400 words, bullets welcome)"} summary capturing the key points. Use plain paragraphs, no preamble.\n\n---\n${text}`,
  );
}

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

/** Answer a question strictly grounded in the provided document content. */
export async function chatWithDocument(
  title: string,
  text: string,
  history: ChatHistoryMessage[],
  question: string,
  explicitKey?: string | null,
): Promise<string> {
  if (parseModelId(getTextModel()).kind === "builtin") return chatWithDocNlp(title, text, history, question);
  const docExcerpt = text.length > 24000 ? `${text.slice(0, 24000)}\n\n[…document truncated…]` : text;
  const historyBlock = history
    .slice(-12)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 2000)}`)
    .join("\n");
  const prompt =
    `You are a helpful reading assistant inside the VoxShelf app. Answer the user's question STRICTLY using only the document content below. ` +
    `If the answer is not in the document, say so clearly and do not invent facts. ` +
    `Keep answers concise (2-6 sentences) unless the user asks for more detail. Use plain text, no preamble headers.\n\n` +
    `Document title: "${title}"\n\n--- DOCUMENT ---\n${docExcerpt}\n--- END ---\n\n` +
    (historyBlock ? `Conversation so far:\n${historyBlock}\n\n` : "") +
    `User question: ${question}\n\nAnswer:`;
  return callText(prompt, explicitKey, () => chatWithDocNlp(title, text, history, question));
}

export interface GeneratedQuizQuestion {
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}

export interface GeneratedFlashcard {
  front: string;
  back: string;
}

export interface GeneratedQuiz {
  questions: GeneratedQuizQuestion[];
  flashcards: GeneratedFlashcard[];
}

function normalizeQuiz(parsed: unknown): GeneratedQuiz {
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid quiz JSON.");
  const obj = parsed as { questions?: unknown; flashcards?: unknown };
  if (!Array.isArray(obj.questions) || !Array.isArray(obj.flashcards)) {
    throw new Error("Quiz JSON is missing questions or flashcards.");
  }
  const questions: GeneratedQuizQuestion[] = obj.questions.slice(0, 5).map((q: unknown, i: number) => {
    const r = (q ?? {}) as { question?: unknown; options?: unknown; answerIndex?: unknown; correctIndex?: unknown; explanation?: unknown };
    const options = Array.isArray(r.options) ? r.options.map((o) => String(o)).slice(0, 4) : [];
    while (options.length < 4) options.push(`Option ${options.length + 1}`);
    const rawIdx = typeof r.answerIndex === "number" ? r.answerIndex : typeof r.correctIndex === "number" ? r.correctIndex : 0;
    return {
      question: typeof r.question === "string" && r.question.trim() ? r.question.trim() : `Question ${i + 1}`,
      options,
      answerIndex: Math.min(3, Math.max(0, Math.floor(rawIdx))),
      explanation: typeof r.explanation === "string" ? r.explanation.trim() : "",
    };
  });
  const flashcards: GeneratedFlashcard[] = obj.flashcards.slice(0, 5).map((c: unknown, i: number) => {
    const r = (c ?? {}) as { front?: unknown; back?: unknown; concept?: unknown; explanation?: unknown };
    const front = typeof r.front === "string" ? r.front : typeof r.concept === "string" ? r.concept : "";
    const back = typeof r.back === "string" ? r.back : typeof r.explanation === "string" ? r.explanation : "";
    return {
      front: front.trim() || `Concept ${i + 1}`,
      back: back.trim() || "See document.",
    };
  });
  if (questions.length === 0) throw new Error("Model returned no quiz questions.");
  return { questions, flashcards };
}

/** Generate 5 multiple-choice questions + 5 flashcards with JSON structured output. */
export async function generateQuiz(
  title: string,
  text: string,
  explicitKey?: string | null,
): Promise<GeneratedQuiz> {
  if (parseModelId(getTextModel()).kind === "builtin") return generateQuizNlp(title, text) as GeneratedQuiz;
  const docExcerpt = text.length > 20000 ? `${text.slice(0, 20000)}\n\n[…document truncated…]` : text;
  const prompt =
    `You are a study coach. Based ONLY on the document below, create a JSON object with exactly 5 multiple-choice questions ("questions", each with "question", "options" (exactly 4 strings), "answerIndex" (0-3), "explanation") ` +
    `and exactly 5 flashcards ("flashcards", each with "front" (concept) and "back" (concise explanation)). ` +
    `Questions should test key takeaways, arguments, and important details. Return ONLY valid JSON, no markdown.\n\n` +
    `Document title: "${title}"\n\n--- DOCUMENT ---\n${docExcerpt}\n--- END ---`;
  const schema = {
    type: "object",
    properties: {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            question: { type: "string" },
            options: { type: "array", items: { type: "string" } },
            answerIndex: { type: "integer" },
            explanation: { type: "string" },
          },
          required: ["question", "options", "answerIndex", "explanation"],
        },
      },
      flashcards: {
        type: "array",
        items: {
          type: "object",
          properties: { front: { type: "string" }, back: { type: "string" } },
          required: ["front", "back"],
        },
      },
    },
    required: ["questions", "flashcards"],
  };
  void schema;
  if (resolveApiKey(explicitKey) && parseModelId(getTextModel()).kind === "gemini") {
    const apiKey = requireKey(explicitKey);
    const ai = new GoogleGenAI({ apiKey });
    return tryEach(textModels(), async (model) => {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: "application/json", responseSchema: schema },
      } as never);
      const raw = partsText(response);
      if (!raw) throw new GeminiError(`Model ${model} returned empty text.`);
      return normalizeQuiz(JSON.parse(extractJsonObject(raw)) as unknown);
    });
  }
  const raw = await callText(prompt, explicitKey, () => JSON.stringify(generateQuizNlp(title, text)), { json: true });
  try { return normalizeQuiz(parseLlmJson<unknown>(raw, "object")); } catch { return generateQuizNlp(title, text) as GeneratedQuiz; }
}

export interface PodcastLine {
  speaker: "Alex" | "Sam";
  voice: "Kore" | "Puck";
  text: string;
}

export interface PodcastScript {
  title: string;
  lines: PodcastLine[];
}

/** Generate an engaging 2-host conversational podcast script from a document. */
export async function generatePodcastScript(
  title: string,
  text: string,
  explicitKey?: string | null,
): Promise<PodcastScript> {
  if (parseModelId(getTextModel()).kind === "builtin") return generatePodcastScriptNlp(title, text) as PodcastScript;
  const docExcerpt = text.length > 18000 ? `${text.slice(0, 18000)}\n\n[…document truncated…]` : text;
  const prompt =
    `You are a podcast scriptwriter. Turn the document below into a fun, engaging 2-host conversational podcast script ` +
    `between Alex (knowledgeable, warm) and Sam (curious, witty). 10-16 short dialogue lines, alternating hosts, ` +
    `opening with a hook, covering the key ideas with banter, ending with a sign-off. Each line must be speakable narration ` +
    `(no stage directions, no markdown). Return ONLY valid JSON: {"title": "episode title", "lines": [{"speaker": "Alex"|"Sam", "text": "..."}]}.\n\n` +
    `Document title: "${title}"\n\n--- DOCUMENT ---\n${docExcerpt}\n--- END ---`;
  const parseScript = (raw: string): PodcastScript => {
    const parsed = parseLlmJson<{ title?: unknown; lines?: Array<{ speaker?: unknown; text?: unknown }> }>(raw, "object");
    if (!parsed || !Array.isArray(parsed.lines) || parsed.lines.length === 0) {
      throw new Error("Model returned an empty podcast script.");
    }
    const lines: PodcastLine[] = parsed.lines.slice(0, 24).map((l, i) => {
      const speaker: "Alex" | "Sam" = l.speaker === "Sam" ? "Sam" : l.speaker === "Alex" ? "Alex" : i % 2 === 0 ? "Alex" : "Sam";
      return {
        speaker,
        voice: (speaker === "Alex" ? "Kore" : "Puck") as "Kore" | "Puck",
        text: typeof l.text === "string" ? l.text.trim().slice(0, 950) : "",
      };
    }).filter((l) => l.text.length > 0);
    if (lines.length === 0) throw new Error("Model returned an empty podcast script.");
    return {
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim().slice(0, 160) : `Podcast: ${title}`.slice(0, 160),
      lines,
    };
  };
  if (resolveApiKey(explicitKey) && parseModelId(getTextModel()).kind === "gemini") {
    const apiKey = requireKey(explicitKey);
    const ai = new GoogleGenAI({ apiKey });
    return tryEach(textModels(), async (model) => {
      const response = await ai.models.generateContent({ model, contents: prompt, config: { responseMimeType: "application/json" } } as never);
      const raw = partsText(response);
      if (!raw) throw new GeminiError(`Model ${model} returned empty text.`);
      return parseScript(raw);
    });
  }
  const raw = await callText(prompt, explicitKey, () => JSON.stringify(generatePodcastScriptNlp(title, text)), { json: true });
  try { return parseScript(raw); } catch { return generatePodcastScriptNlp(title, text) as PodcastScript; }
}

/** Cleanup for voice-dictated text: punctuation, capitalization, filler words. */
export async function cleanupDictation(
  text: string,
  explicitKey?: string | null,
): Promise<string> {
  if (parseModelId(getTextModel()).kind === "builtin") return cleanupDictationNlp(text);
  const prompt =
    "Clean up the following voice-dictated text for reading and text-to-speech. " +
    "Fix punctuation and capitalization, split run-on sentences, remove filler words (um, uh, like, you know, basically, actually) " +
    "where they add no meaning, but preserve the speaker's words and meaning. " +
    "Do not summarize, reorder, or add commentary. Return only the cleaned text.\n\n---\n" +
    text.slice(0, 12000);
  return callText(prompt, explicitKey, () => cleanupDictationNlp(text));
}

/** Translate a batch of sentences, returning an idx -> translation map. */
export async function translateSentencesBatch(
  sentences: { idx: number; text: string }[],
  targetLanguage: string,
  overrideKey?: string,
): Promise<Record<number, string>> {
  const out: Record<number, string> = {};
  if (sentences.length === 0) return out;
  const configuredModel = getTextModel();
  const parsedModel = parseModelId(configuredModel);
  const translatePrompt =
    `Translate each sentence below into ${targetLanguage} accurately and naturally, preserving meaning, tone, and punctuation. ` +
    `Return ONLY a valid JSON array of objects with this exact shape: [{"idx": number, "translation": string}]. ` +
    `Include every input idx exactly once, with no extra commentary.\n\n` +
    sentences.map((s) => `[${s.idx}] ${s.text}`).join("\n");
  let localModelId: string | null = null;
  if (parsedModel.kind === "ollama" || parsedModel.kind === "local") localModelId = configuredModel;
  else if (parsedModel.kind === "builtin" || !resolveApiKey(overrideKey)) {
    localModelId = await discoverBestLocalLlmModel().catch(() => null);
    if (!localModelId) {
      throw new GeminiError("Translation requires an Ollama local LLM or a Gemini API key. Start Ollama (or a local OpenAI server), choose an ollama:/local: model in Settings, or add a Gemini API key.", 400);
    }
  }
  if (localModelId) {
    const raw = await localLlmGenerate(localModelId, translatePrompt, { json: true });
    const parsedArr = parseLlmJson<unknown>(raw, "array");
    if (Array.isArray(parsedArr)) {
      for (const entry of parsedArr) {
        const r = (entry ?? {}) as { idx?: unknown; translation?: unknown };
        if (typeof r.idx === "number" && typeof r.translation === "string") out[r.idx] = r.translation;
      }
    }
    return out;
  }
  const apiKey = requireKey(overrideKey);
  const ai = new GoogleGenAI({ apiKey });
  const prompt =
    `Translate each sentence below into ${targetLanguage} accurately and naturally, preserving meaning, tone, and punctuation. ` +
    `Return ONLY a valid JSON array of objects with this exact shape: [{"idx": number, "translation": string}]. ` +
    `Include every input idx exactly once, with no extra commentary.\n\n` +
    sentences.map((s) => `[${s.idx}] ${s.text}`).join("\n");
  const parsed = await tryEach(textModels(), async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: "application/json" },
    } as never);
    const raw = partsText(response);
    if (!raw) throw new GeminiError(`Model ${model} returned empty text.`);
    return JSON.parse(extractJsonArray(raw)) as unknown;
  });
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const r = (entry ?? {}) as { idx?: unknown; translation?: unknown };
      if (typeof r.idx === "number" && typeof r.translation === "string") {
        out[r.idx] = r.translation;
      }
    }
  }
  return out;
}

export async function explainSelection(
  selection: string,
  context: string,
  explicitKey?: string | null,
): Promise<string> {
  const prompt =
    "You are a friendly vocabulary tutor inside a reading app. " +
    "Explain the selected word or phrase clearly and briefly (2-5 sentences): what it means in this context, " +
    "plus a simple definition. If it is a name or term, give one line of background. No preamble, no headers.\n\n" +
    `Selected: "${selection}"\n` +
    (context ? `Surrounding text: "${context.slice(0, 1200)}"` : "");
  if (parseModelId(getTextModel()).kind === "builtin") return explainSelectionNlp(selection, context);
  return callText(prompt, explicitKey, () => explainSelectionNlp(selection, context));
}

const FEMALE_VOICES = [
  "Aoede",
  "Leda",
  "Callirrhoe",
  "Despina",
  "Erinome",
  "Autonoe",
  "Laomedeia",
  "Vindemiatrix",
  "Pulcherrima",
];

const MALE_VOICES = [
  "Puck",
  "Fenrir",
  "Charon",
  "Orus",
  "Iapetus",
  "Algenib",
  "Rasalgethi",
  "Gacrux",
  "Algieba",
  "Enceladus",
];

const NEUTRAL_VOICES = [
  "Zephyr",
  "Kore",
  "Achernar",
  "Schedar",
  "Sadaltager",
  "Sulafat",
];

/**
 * Analyze document dialogue with Gemini to detect characters and map
 * every sentence to its speaker with complementary distinct prebuilt voices.
 */
export async function analyzeDocumentDialogue(
  title: string,
  sentences: { idx: number; text: string }[],
  defaultVoice: string,
  explicitKey?: string | null,
): Promise<DialogueAnalysisResult> {
  const validDefaultVoice = VOICE_NAMES.includes(defaultVoice)
    ? defaultVoice
    : DEFAULT_VOICE;

  if (sentences.length === 0) {
    return {
      characters: [
        { character: "Narrator", voice: validDefaultVoice, gender: "neutral" },
      ],
      tags: [],
      enabled: true,
    };
  }

  const configuredDialogue = parseModelId(getTextModel());
  const ttsModel = getTtsModel();
  const localAvailable = await isLocalTtsAvailable().catch(() => false);
  const wantsLocalVoices =
    localAvailable &&
    (defaultVoice.startsWith("local:") ||
      ttsModel.startsWith("local:") ||
      !resolveApiKey(explicitKey));
  if (configuredDialogue.kind !== "gemini" || !resolveApiKey(explicitKey)) {
    if (configuredDialogue.kind === "ollama" || configuredDialogue.kind === "local") {
      try {
        await localLlmGenerate(getTextModel(), `Identify speakers in "${title}" and return JSON.`, { json: true });
      } catch (err) {
        console.warn("Local LLM dialogue analysis failed, falling back to builtin NLP:", err instanceof Error ? err.message : err);
      }
    }
    let localCandidates: Array<{ id: string; gender?: "male" | "female" | "neutral"; lang?: string }> | undefined;
    let narrator = validDefaultVoice;
    if (wantsLocalVoices) {
      const prefEngine = ttsModel.startsWith("local:")
        ? parseLocalVoiceId(ttsModel)?.engine
        : undefined;
      const voices = await listLocalVoices();
      const concrete = voices.filter((v): v is VoiceInfo & { id: string } => Boolean(v.id && v.id !== "local:auto"));
      const byEngine =
        prefEngine && prefEngine !== "auto"
          ? concrete.filter((v) => v.engine === prefEngine)
          : [];
      const usable = byEngine.length > 0 ? byEngine : concrete;
      localCandidates = usable.map((v) => ({ id: v.id, gender: v.gender, lang: v.lang }));
      narrator = defaultVoice.startsWith("local:") && usable.some((v) => v.id === defaultVoice)
        ? defaultVoice
        : await mapCloudVoiceToLocal(validDefaultVoice, prefEngine).catch(() => validDefaultVoice);
    }
    return analyzeDialogueNlp(title, sentences, narrator, wantsLocalVoices, localCandidates);
  }
  const apiKey = requireKey(explicitKey);
  const ai = new GoogleGenAI({ apiKey });

  // Prioritize gemini-3.8-flash for structured dialogue analysis
  const models = [
    "gemini-3.8-flash",
    ...textModels().filter((m) => m !== "gemini-3.8-flash"),
  ];

  // Chunk sentences to prevent exceeding output token limits on long texts
  const CHUNK_SIZE = 150;
  const chunks: Array<{ idx: number; text: string }[]> = [];
  for (let i = 0; i < sentences.length; i += CHUNK_SIZE) {
    chunks.push(sentences.slice(i, i + CHUNK_SIZE));
  }

  const rawCharactersMap = new Map<
    string,
    { gender?: "male" | "female" | "neutral"; suggestedVoice?: string }
  >();
  rawCharactersMap.set("Narrator", {
    gender: "neutral",
    suggestedVoice: validDefaultVoice,
  });

  const rawTags: Array<{
    sentenceIdx: number;
    character: string;
    isDialogue: boolean;
  }> = [];

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const existingKnownChars = Array.from(rawCharactersMap.keys()).join(", ");
    const prompt =
      `You are an expert dramatic audio director analyzing a story/document for multi-character text-to-speech voice acting.\n` +
      `Identify the characters and map each sentence index [idx] to its speaker.\n\n` +
      `Guidelines:\n` +
      `1. There is ALWAYS a "Narrator" who speaks narration, descriptive prose, exposition, and dialogue attribution tags (e.g. "he said").\n` +
      `2. For direct dialogue (sentences with spoken quotes or lines delivered in dialogue), identify the character speaking (e.g. "Alice", "Sherlock Holmes", "Dr. Watson"). If uncertain, use a concise role title (e.g. "Guard", "Shopkeeper") or "Narrator".\n` +
      `3. For each character, infer their likely gender ("male", "female", or "neutral").\n` +
      `4. Map each sentence by index [idx] to { "sentenceIdx": number, "character": string, "isDialogue": boolean }.\n` +
      (existingKnownChars
        ? `Previously identified characters in this document: ${existingKnownChars}\n`
        : "") +
      `Document Title: "${title}"\n\n` +
      `Sentences:\n` +
      chunk.map((s) => `[${s.idx}] ${s.text}`).join("\n") +
      `\n\nReturn ONLY a valid JSON object matching this schema:\n` +
      `{\n` +
      `  "characters": [{ "character": "Alice", "gender": "female" }],\n` +
      `  "tags": [{ "sentenceIdx": 0, "character": "Narrator", "isDialogue": false }]\n` +
      `}`;

    const chunkResult = await tryEach(models, async (model) => {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: "application/json" },
      } as never);
      const raw = partsText(response);
      if (!raw) {
        throw new GeminiError(
          `Model ${model} returned empty dialogue analysis.`,
        );
      }
      return JSON.parse(extractJsonObject(raw)) as {
        characters?: Array<{
          character?: string;
          gender?: string;
          voice?: string;
        }>;
        tags?: Array<{
          sentenceIdx?: number;
          character?: string;
          isDialogue?: boolean;
        }>;
      };
    });

    if (chunkResult.characters && Array.isArray(chunkResult.characters)) {
      for (const ch of chunkResult.characters) {
        if (!ch || typeof ch.character !== "string") continue;
        const name = ch.character.trim();
        if (!name) continue;
        const normName =
          name.toLowerCase() === "narrator" ? "Narrator" : name;
        const gender =
          ch.gender === "female" || ch.gender === "male" || ch.gender === "neutral"
            ? ch.gender
            : "neutral";
        const suggestedVoice =
          typeof ch.voice === "string" && VOICE_NAMES.includes(ch.voice)
            ? ch.voice
            : undefined;
        if (!rawCharactersMap.has(normName)) {
          rawCharactersMap.set(normName, { gender, suggestedVoice });
        }
      }
    }

    if (chunkResult.tags && Array.isArray(chunkResult.tags)) {
      for (const t of chunkResult.tags) {
        if (!t || typeof t.sentenceIdx !== "number") continue;
        const rawName =
          typeof t.character === "string" && t.character.trim()
            ? t.character.trim()
            : "Narrator";
        const charName =
          rawName.toLowerCase() === "narrator" ? "Narrator" : rawName;
        rawTags.push({
          sentenceIdx: t.sentenceIdx,
          character: charName,
          isDialogue: Boolean(t.isDialogue),
        });
        if (!rawCharactersMap.has(charName)) {
          rawCharactersMap.set(charName, { gender: "neutral" });
        }
      }
    }
  }

  // Voice allocation: assign distinct complementary Gemini prebuilt voices
  const usedVoices = new Set<string>();
  usedVoices.add(validDefaultVoice);

  let femaleIdx = 0;
  let maleIdx = 0;
  let neutralIdx = 0;
  let allVoiceIdx = 0;

  const characters: CharacterVoiceAssignment[] = [];
  const charVoiceMap = new Map<string, string>();

  // Ensure Narrator is first with the default voice
  characters.push({
    character: "Narrator",
    voice: validDefaultVoice,
    gender: "neutral",
  });
  charVoiceMap.set("Narrator", validDefaultVoice);

  for (const [charName, meta] of rawCharactersMap.entries()) {
    if (charName === "Narrator") continue;
    let assignedVoice: string | undefined;

    if (meta.suggestedVoice && !usedVoices.has(meta.suggestedVoice)) {
      assignedVoice = meta.suggestedVoice;
    }

    if (!assignedVoice) {
      if (meta.gender === "female") {
        while (femaleIdx < FEMALE_VOICES.length) {
          const v = FEMALE_VOICES[femaleIdx++];
          if (!usedVoices.has(v)) {
            assignedVoice = v;
            break;
          }
        }
      } else if (meta.gender === "male") {
        while (maleIdx < MALE_VOICES.length) {
          const v = MALE_VOICES[maleIdx++];
          if (!usedVoices.has(v)) {
            assignedVoice = v;
            break;
          }
        }
      } else {
        while (neutralIdx < NEUTRAL_VOICES.length) {
          const v = NEUTRAL_VOICES[neutralIdx++];
          if (!usedVoices.has(v)) {
            assignedVoice = v;
            break;
          }
        }
      }
    }

    // Fallback: pick any unused Gemini prebuilt voice
    if (!assignedVoice) {
      while (allVoiceIdx < VOICE_NAMES.length) {
        const v = VOICE_NAMES[allVoiceIdx++];
        if (!usedVoices.has(v)) {
          assignedVoice = v;
          break;
        }
      }
    }

    // Final fallback
    if (!assignedVoice) {
      assignedVoice =
        meta.gender === "female"
          ? "Aoede"
          : meta.gender === "male"
            ? "Puck"
            : "Zephyr";
    }

    usedVoices.add(assignedVoice);
    charVoiceMap.set(charName, assignedVoice);
    characters.push({
      character: charName,
      voice: assignedVoice,
      gender: meta.gender ?? "neutral",
    });
  }

  // Create lookup for tagged sentences and backfill any missing ones
  const tagMap = new Map<number, { character: string; isDialogue: boolean }>();
  for (const t of rawTags) {
    tagMap.set(t.sentenceIdx, {
      character: t.character,
      isDialogue: t.isDialogue,
    });
  }

  const tags: SentenceDialogueTag[] = sentences.map((s) => {
    const found = tagMap.get(s.idx);
    const character = found ? found.character : "Narrator";
    const isDialogue = found ? found.isDialogue : false;
    const voice = charVoiceMap.get(character) || validDefaultVoice;
    return {
      sentenceIdx: s.idx,
      character,
      voice,
      isDialogue,
    };
  });

  if (wantsLocalVoices) {
    const mapped = new Map<string, string>();
    for (const c of characters) {
      mapped.set(c.character, c.voice.startsWith("local:") ? c.voice : await mapCloudVoiceToLocal(c.voice).catch(() => c.voice));
    }
    return {
      characters: characters.map((c) => ({ ...c, voice: mapped.get(c.character) ?? c.voice })),
      tags: tags.map((t) => ({ ...t, voice: mapped.get(t.character) ?? t.voice })),
      enabled: true,
    };
  }
  return {
    characters,
    tags,
    enabled: true,
  };
}

