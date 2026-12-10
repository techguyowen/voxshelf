import { GoogleGenAI, Modality } from "@google/genai";

export const LIVE_PCM_SAMPLE_RATE = 16000;

export interface LiveTranscribeController {
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;
}

export interface LiveTranscribeOptions {
  token: string;
  model: string;
  apiVersion?: string;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onStatus?: (connected: boolean) => void;
}

/**
 * Downsample Float32 [-1, 1] PCM frames from an AudioContext rate to
 * 16-bit signed little-endian mono PCM bytes at `outputRate` (default 16 kHz).
 */
export function downsampleFloatToPcm16(
  input: Float32Array,
  inputRate: number,
  outputRate = LIVE_PCM_SAMPLE_RATE,
): Uint8Array {
  if (input.length === 0 || !Number.isFinite(inputRate) || inputRate <= 0) {
    return new Uint8Array(0);
  }
  const ratio = inputRate / outputRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const buf = new ArrayBuffer(outLength * 2);
  const view = new DataView(buf);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = count > 0 ? sum / count : input[Math.min(start, input.length - 1)];
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Connect to Gemini Live API (`gemini-transcribe-live-1`) using a server-minted
 * ephemeral token and stream 16 kHz mono PCM microphone audio in real time.
 */
export async function startLiveGeminiTranscription(
  stream: MediaStream,
  opts: LiveTranscribeOptions,
): Promise<LiveTranscribeController> {
  const ai = new GoogleGenAI({
    apiKey: opts.token,
    httpOptions: { apiVersion: opts.apiVersion || "v1alpha" },
  });

  let paused = false;
  let closed = false;

  const session = await ai.live.connect({
    model: opts.model,
    config: {
      responseModalities: [Modality.TEXT],
      inputAudioTranscription: {},
    },
    callbacks: {
      onopen: () => {
        opts.onStatus?.(true);
      },
      onmessage: (msg) => {
        const content = msg.serverContent as
          | {
              interimInputTranscription?: { text?: string };
              inputTranscription?: { text?: string };
              modelTurn?: { parts?: Array<{ text?: string }> };
            }
          | undefined;
        if (!content) return;

        const interim = content.interimInputTranscription?.text?.trim();
        if (interim) opts.onInterim(interim);

        const finalText = content.inputTranscription?.text?.trim();
        if (finalText) {
          opts.onFinal(finalText);
          opts.onInterim("");
          return;
        }

        if (content.modelTurn?.parts?.length) {
          const turnText = content.modelTurn.parts
            .map((p) => p.text ?? "")
            .join("")
            .trim();
          if (turnText) opts.onInterim(turnText);
        }
      },
      onerror: (e) => {
        if (!closed) {
          opts.onError?.(e.message || "Live transcription socket error.");
        }
      },
      onclose: () => {
        opts.onStatus?.(false);
      },
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  processor.onaudioprocess = (ev) => {
    if (paused || closed) return;
    const channelData = ev.inputBuffer.getChannelData(0);
    const pcm = downsampleFloatToPcm16(channelData, ctx.sampleRate, LIVE_PCM_SAMPLE_RATE);
    if (pcm.length === 0) return;
    try {
      session.sendRealtimeInput({
        audio: {
          data: bytesToBase64(pcm),
          mimeType: `audio/pcm;rate=${LIVE_PCM_SAMPLE_RATE}`,
        },
      });
    } catch {
      // Ignore send errors once session closes.
    }
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  return {
    pause: () => {
      paused = true;
      try {
        session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // ignore
      }
    },
    resume: () => {
      paused = false;
    },
    stop: async () => {
      if (closed) return;
      closed = true;
      paused = true;
      try {
        processor.disconnect();
        source.disconnect();
      } catch {
        // ignore
      }
      try {
        await ctx.close();
      } catch {
        // ignore
      }
      try {
        session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // ignore
      }
      try {
        session.close();
      } catch {
        // ignore
      }
      opts.onStatus?.(false);
    },
  };
}
