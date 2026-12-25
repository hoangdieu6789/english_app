import { SILENT_RMS, boostQuiet, hasSpeech, trimSilence } from "@/lib/audio-gain";
import { resample } from "@/lib/audio-resample";
import { getLang, translate } from "@/lib/i18n";
import { setUpOrRelease, settleWithin } from "@/lib/mic-stream";

const TARGET_SAMPLE_RATE = 16000;

// Ask the browser for its voice processing by name: defaults differ between browsers (and
// Safari/iOS), and noise suppression is what keeps a noisy room recognisable. These are
// "ideal" values, so a mic that cannot do one of them still opens.
const MIC_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

// A recording counts as silent when hasSpeech (audio-gain.ts) finds no speech: nothing at or
// above SILENT_RMS (a silent mic measured ~0.0015) and nothing clearly louder than the room.
// Quiet speech is boosted in stop() instead of rejected. Sending a silent recording to Azure
// only wastes free quota and returns "InitialSilenceTimeout".
export { SILENT_RMS };

// After the mic opens, browsers (Chrome/Brave on a Mac measured) send ~0.2 s of digital silence
// while the voice processing starts. start() waits for the first real sound (at most this long)
// so "recording" shows only when the first word will be heard.
const MIC_LIVE_TIMEOUT_MS = 1000;

export class SilentRecordingError extends Error {
  constructor() {
    super(translate(getLang(), "practice.silentRecording"));
    this.name = "SilentRecordingError";
  }
}

/** The audio of the page did not start: AudioContext.resume() did not finish in time (some
 * browsers only allow it in a click) or the context stays suspended. The mic is off again. */
export class AudioStartError extends Error {
  constructor() {
    super(translate(getLang(), "practice.audioBlocked"));
    this.name = "AudioStartError";
  }
}

// AudioContext.resume() takes a few ms when it is allowed; when it is not, it may never settle.
export const RESUME_TIMEOUT_MS = 3000;

export type StartOptions = {
  /** A context already created and resumed in a click (see unlockAudioContext); it is reused
   * and stays open after stop(). Without it, start() makes its own and stop() closes it. */
  context?: AudioContext | null;
  /** Abort while the mic opens (skip, leave the page): start() rejects and the mic turns off. */
  signal?: AbortSignal;
  resumeTimeoutMs?: number;
  /** Called with the RMS (0-1) and length in seconds of every audio block (~85 ms) once the mic
   * is live, while it records (the live examiner's end-of-turn detection, lib/turn-taking.ts).
   * Runs inside the audio callback: keep it short, and do not call stop() from inside it. */
  onBlock?: (rms: number, seconds: number) => void;
};

/**
 * Creates an AudioContext and resumes it. Call it from a click handler: in browsers that only
 * start audio in a click, later recordings (started by a timer) can then reuse it. null when
 * the browser has no Web Audio.
 */
export function unlockAudioContext(): AudioContext | null {
  try {
    const ctx = new AudioContext();
    if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    return null;
  }
}

/**
 * Records microphone audio as 16-bit PCM mono WAV at 16kHz — the exact
 * format Azure Pronunciation Assessment expects. MediaRecorder can't produce
 * WAV directly across browsers, so this captures raw PCM via Web Audio API
 * and encodes the WAV container by hand.
 */
export class WavRecorder {
  private audioContext: AudioContext | null = null;
  private ownsContext = true;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = TARGET_SAMPLE_RATE;
  private lastRms = 0;
  private maxRms = 0;
  // RMS of every block since the mic went live: hasSpeech() decides on these.
  private blockRms: number[] = [];
  // Any audio block arrived since start (even all zeros).
  private heardAnyBlock = false;

  /** RMS (0–1) of the latest audio block, for a level meter. */
  get level(): number {
    return this.lastRms;
  }

  /** Loudest block RMS (0–1) since start. */
  get maxLevel(): number {
    return this.maxRms;
  }

  /** Whether the recording so far holds speech (the same rule stop() uses). */
  get heardSpeech(): boolean {
    return hasSpeech(this.blockRms);
  }

  /** Call from a click handler (or pass a context unlocked in one, see StartOptions): the
   * AudioContext is created before the first await, so Safari still counts it as started by the
   * user and does not leave it suspended. When the context cannot run (resume() does not finish
   * within resumeTimeoutMs), the mic is turned off again and AudioStartError is thrown. */
  async start(opts: StartOptions = {}): Promise<void> {
    const shared = opts.context && opts.context.state !== "closed" ? opts.context : null;
    const ctx = shared ?? new AudioContext();
    this.ownsContext = !shared;
    this.audioContext = ctx;
    const resumed = ctx.state !== "running" ? ctx.resume() : Promise.resolve();
    resumed.catch(() => undefined); // awaited below; never an unhandled rejection
    const closeOwn = () => {
      if (this.ownsContext) void ctx.close().catch(() => undefined);
    };
    const { signal } = opts;
    const timeout = opts.resumeTimeoutMs ?? RESUME_TIMEOUT_MS;
    let stream: MediaStream;
    try {
      if (signal?.aborted) throw signal.reason;
      stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
    } catch (err) {
      closeOwn();
      this.audioContext = null;
      throw err;
    }
    this.stream = stream;
    // The mic is on from here: if anything below fails, stop it again (setUpOrRelease).
    await setUpOrRelease(
      stream,
      async () => {
        if (signal?.aborted) throw signal.reason;
        const fail = () => new AudioStartError();
        await settleWithin(resumed, timeout, fail, signal);
        if ((ctx.state as string) !== "running") await settleWithin(ctx.resume(), timeout, fail, signal);
        if ((ctx.state as string) !== "running") throw fail();
        this.sampleRate = ctx.sampleRate;
        this.source = ctx.createMediaStreamSource(stream);
        this.processor = ctx.createScriptProcessor(4096, 1, 1);
        this.chunks = [];
        this.blockRms = [];
        this.heardAnyBlock = false;
        this.lastRms = this.maxRms = 0;
        let markLive: () => void = () => undefined;
        const live = new Promise<void>((resolve) => (markLive = resolve));

        this.processor.onaudioprocess = (e) => {
          const input = e.inputBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
          const blockRms = Math.sqrt(sum / input.length);
          this.heardAnyBlock = true;
          // Skip the digital silence of a mic that is still starting (nothing to keep there).
          if (this.chunks.length === 0 && blockRms === 0) return;
          markLive();
          this.chunks.push(new Float32Array(input));
          this.blockRms.push(blockRms);
          this.lastRms = blockRms;
          this.maxRms = Math.max(this.maxRms, blockRms);
          opts.onBlock?.(blockRms, input.length / ctx.sampleRate);
        };

        this.source.connect(this.processor);
        this.processor.connect(ctx.destination);
        // Resolve when the mic sends real sound, so the caller shows "recording" only then. A
        // mic that stays digitally silent is not an error here: stop() reports it as silent.
        await settleWithin(live, MIC_LIVE_TIMEOUT_MS, () => new Error("mic not live"), signal).catch((err) => {
          if (signal?.aborted) throw err;
        });
      },
      () => {
        this.processor?.disconnect();
        this.source?.disconnect();
        closeOwn();
        this.processor = this.source = this.stream = this.audioContext = null;
      },
    );
  }

  stop(): Blob {
    if (this.processor) this.processor.onaudioprocess = null;
    this.processor?.disconnect();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    const originalRate = this.audioContext?.sampleRate ?? this.sampleRate;
    // A shared context (StartOptions.context) belongs to the caller and stays open.
    if (this.ownsContext) void this.audioContext?.close().catch(() => undefined);
    this.processor = this.source = this.stream = this.audioContext = null;

    if (this.chunks.length === 0) {
      // The mic sent blocks, but only digital silence (muted mic, wrong input device): that is
      // a silent recording (its message says to check the selected mic). No blocks at all means
      // the audio never reached the page.
      if (this.heardAnyBlock) throw new SilentRecordingError();
      throw new Error(translate(getLang(), "practice.noMicAudio"));
    }
    if (!hasSpeech(this.blockRms)) {
      throw new SilentRecordingError();
    }

    const merged = mergeFloat32(this.chunks);
    // Trim before boosting: see trimSilence (audio-gain.ts).
    const speech = trimSilence(resample(merged, originalRate, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE);
    return encodeWav(boostQuiet(speech, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE);
  }
}

function mergeFloat32(chunks: Float32Array[]): Float32Array {
  const length = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
