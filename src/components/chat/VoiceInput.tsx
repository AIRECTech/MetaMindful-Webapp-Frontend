import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, SendHorizontal } from "lucide-react";
import { toast } from "react-hot-toast";

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as
    | (new () => SpeechRecognitionLike)
    | null;
}

const IDLE_LEVELS = [0.35, 0.55, 0.3, 0.45, 0.35];

export function useVoiceInput({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
}) {
  const [isRecording, setIsRecording] = useState(false);
  const [audioLevels, setAudioLevels] = useState<number[]>(IDLE_LEVELS);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const baseTextRef = useRef<string>("");
  const finalTranscriptRef = useRef<string>("");
  const isRecordingRef = useRef<boolean>(false);
  const valueRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);

  valueRef.current = value;
  onChangeRef.current = onChange;

  const cleanupMedia = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => undefined);
      audioContextRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setAudioLevels(IDLE_LEVELS);
  }, []);

  const stopRecording = useCallback(() => {
    isRecordingRef.current = false;
    setIsRecording(false);
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped recognition
      }
      recognitionRef.current = null;
    }
    cleanupMedia();
  }, [cleanupMedia]);

  useEffect(() => {
    return () => {
      isRecordingRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore
        }
        recognitionRef.current = null;
      }
      cleanupMedia();
    };
  }, [cleanupMedia]);

  useEffect(() => {
    if (disabled && isRecordingRef.current) {
      stopRecording();
    }
  }, [disabled, stopRecording]);

  const startRecording = useCallback(async () => {
    if (disabled || isRecordingRef.current) return;

    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      toast.error("Voice input is not supported in this browser. Please use Chrome or Edge.");
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("Microphone access is not available in this browser.");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const msg =
        err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError"
          ? "Microphone permission denied. Please allow mic access in Chrome."
          : "Could not access microphone.";
      toast.error(msg);
      return;
    }

    mediaStreamRef.current = stream;

    // Set up Web Audio analyser for live 5-bar waveform levels
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioContextRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const sampleBins = [2, 5, 9, 13, 18];

      const tick = () => {
        if (!isRecordingRef.current) return;
        analyser.getByteFrequencyData(freqData);
        const nextLevels = sampleBins.map((bin, idx) => {
          const raw = (freqData[bin] ?? 0) / 255;
          // Keep a subtle baseline pulse so bars look alive even in quiet pauses
          const floor = idx % 2 === 0 ? 0.25 : 0.35;
          return Math.min(1, Math.max(floor, raw * 1.35));
        });
        setAudioLevels(nextLevels);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Fallback without analyser if AudioContext fails
    }

    baseTextRef.current = valueRef.current.trim();
    finalTranscriptRef.current = "";

    const recognition = new SpeechCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let interim = "";
      let finals = finalTranscriptRef.current;

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript || "";
        if (result?.isFinal) {
          finals = `${finals} ${transcript}`.trim();
        } else {
          interim = `${interim} ${transcript}`.trim();
        }
      }

      finalTranscriptRef.current = finals;
      const spoken = `${finals} ${interim}`.trim();
      const combined = baseTextRef.current
        ? spoken
          ? `${baseTextRef.current} ${spoken}`
          : baseTextRef.current
        : spoken;
      onChangeRef.current(combined);
    };

    recognition.onerror = (event: { error?: string }) => {
      if (event?.error === "not-allowed" || event?.error === "service-not-allowed") {
        toast.error("Microphone permission denied.");
        stopRecording();
      } else if (event?.error && event.error !== "aborted" && event.error !== "no-speech") {
        toast.error(`Voice recording error: ${event.error}`);
        stopRecording();
      }
    };

    recognition.onend = () => {
      if (isRecordingRef.current) {
        // Restart seamlessly if user hasn't clicked Stop yet
        try {
          recognition.start();
        } catch {
          stopRecording();
        }
      }
    };

    try {
      isRecordingRef.current = true;
      setIsRecording(true);
      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      toast.error("Could not start voice recording.");
      stopRecording();
    }
  }, [disabled, stopRecording]);

  return {
    isRecording,
    audioLevels,
    startRecording,
    stopRecording,
  };
}

export function VoiceMicOrWaveform({
  isRecording,
  audioLevels,
  onStart,
  disabled = false,
}: {
  isRecording: boolean;
  audioLevels: number[];
  onStart: () => void;
  disabled?: boolean;
}) {
  if (isRecording) {
    return (
      <div
        className="flex items-center justify-center gap-[3px] h-9 px-1.5"
        aria-label="Recording audio"
      >
        {audioLevels.map((level, idx) => {
          const heightPx = Math.round(6 + level * 14);
          return (
            <span
              key={idx}
              className="w-[3px] rounded-full bg-[#222222] transition-all duration-75"
              style={{ height: `${heightPx}px` }}
            />
          );
        })}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onStart}
      disabled={disabled}
      className="p-2 text-gray-700 hover:text-gray-900 hover:bg-gray-200/60 rounded-full disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center justify-center h-9 w-9"
      title="Record voice input"
      aria-label="Record voice input"
    >
      <Mic className="h-4.5 w-4.5" />
    </button>
  );
}

export function SendOrStopButton({
  isRecording,
  onStop,
  onSend,
  canSend,
}: {
  isRecording: boolean;
  onStop: () => void;
  onSend: () => void;
  canSend: boolean;
}) {
  if (isRecording) {
    return (
      <button
        type="button"
        onClick={onStop}
        className="bg-[#FACC15] hover:bg-[#EAB308] p-2 rounded-full transition flex-shrink-0 flex items-center justify-center h-9 w-9 shadow-sm"
        title="Stop recording"
        aria-label="Stop recording"
      >
        <span className="w-3.5 h-3.5 rounded-[3px] bg-black block" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onSend}
      disabled={!canSend}
      className="bg-[#F4DF8B] hover:bg-[#F0D468] p-2 rounded-full disabled:opacity-50 disabled:cursor-not-allowed transition flex-shrink-0 flex items-center justify-center h-9 w-9"
      aria-label="Send message"
    >
      <SendHorizontal className="h-4.5 w-4.5 text-[#5C4E22]" />
    </button>
  );
}

