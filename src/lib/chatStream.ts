import { getAccessToken, handleUnauthorized } from "./auth";

const baseURL = import.meta.env.VITE_API_URL || "http://localhost:4000/api/v1";

export const PROGRESS_ACTIVITY_LABELS: Record<string, string> = {
  reviewing_context: "Reviewing context…",
  updating_context: "Updating context…",
  planning_check_in: "Planning a check-in…",
};

export function formatProgressActivity(activity: string): string {
  const key = activity.trim();
  if (!key) return "";
  if (PROGRESS_ACTIVITY_LABELS[key]) {
    return PROGRESS_ACTIVITY_LABELS[key];
  }
  const readable = key.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return `${readable.charAt(0).toUpperCase()}${readable.slice(1)}…`;
}

export interface ChatProgressEvent {
  activity: string;
  phase?: string;
  label?: string;
}

export interface PostChatStreamOptions {
  onProgress?: (label: string, raw: ChatProgressEvent) => void;
  timeoutMs?: number;
}

function createApiError(
  message: string,
  status?: number,
  data?: any
): Error & { response?: { status?: number; data?: any } } {
  const err: any = new Error(message);
  if (status !== undefined || data !== undefined) {
    err.response = { status, data };
  }
  return err;
}

function parseSseFrame(rawFrame: string): { event: string; data: string } | null {
  const lines = rawFrame.split(/\r?\n/);
  let event = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") {
      event = value.trim() || "message";
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

function logChatResponseTime(statusCode: number | undefined, durationMs: number, success: boolean, errorType?: string) {
  import("./firebase")
    .then(({ logAnalyticsEvent }) => {
      logAnalyticsEvent("api_response_time", {
        endpoint: "/threads/chat",
        method: "post",
        status_code: statusCode,
        duration_ms: durationMs,
        success,
        ...(errorType ? { error_type: errorType } : {}),
      });
    })
    .catch(() => {});
}

export async function postChatStream(
  payload: Record<string, any>,
  options: PostChatStreamOptions = {}
): Promise<any> {
  const startTime = Date.now();
  const timeoutMs = options.timeoutMs ?? 300000;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  const token = getAccessToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const browserTimezone =
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : undefined;

  const requestBody = {
    ...payload,
    client: {
      platform: "web",
      ...(browserTimezone ? { timezone: browserTimezone } : {}),
      ...(payload.client || {}),
    },
  };

  try {
    const response = await fetch(`${baseURL}/threads/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    const contentType = (response.headers.get("content-type") || "").toLowerCase();

    // Non-SSE response (e.g. V1/V2 thread, 429 limit reached, 401, or HTTP error)
    if (!contentType.includes("text/event-stream")) {
      const json = await response.json().catch(() => null);
      const durationMs = Date.now() - startTime;
      const bodyCode = json?.code;

      if (!response.ok || (bodyCode && bodyCode !== 200)) {
        const status = bodyCode && bodyCode !== 200 ? bodyCode : response.status;
        const message =
          json?.message || json?.error?.message || response.statusText || "Request failed";
        logChatResponseTime(status, durationMs, false, message);
        if (status === 401) {
          handleUnauthorized();
        }
        throw createApiError(message, status, json);
      }

      logChatResponseTime(bodyCode || 200, durationMs, true);
      return json?.data;
    }

    if (!response.body) {
      throw createApiError("Streaming response body is unavailable", response.status);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalEnvelope: any = null;
    let streamErrorEnvelope: any = null;
    let lastShownActivity: string | null = null;

    const handleFrame = (rawFrame: string) => {
      const parsed = parseSseFrame(rawFrame);
      if (!parsed) return;

      let jsonData: any = null;
      try {
        jsonData = JSON.parse(parsed.data);
      } catch {
        jsonData = null;
      }

      if (parsed.event === "progress" && jsonData && typeof jsonData.activity === "string") {
        const phase = jsonData.phase;
        if (!phase || phase === "started" || lastShownActivity !== jsonData.activity) {
          const label =
            typeof jsonData.label === "string" && jsonData.label.trim()
              ? jsonData.label.trim()
              : formatProgressActivity(jsonData.activity);
          if (label) {
            lastShownActivity = jsonData.activity;
            options.onProgress?.(label, jsonData);
          }
        }
        return;
      }

      if (parsed.event === "final" && jsonData) {
        finalEnvelope = jsonData;
        return;
      }

      if (parsed.event === "error" && jsonData) {
        streamErrorEnvelope = jsonData;
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        handleFrame(frame);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      handleFrame(buffer);
    }

    const durationMs = Date.now() - startTime;

    if (streamErrorEnvelope) {
      const status = streamErrorEnvelope.code || 500;
      const message = streamErrorEnvelope.message || "Request failed";
      logChatResponseTime(status, durationMs, false, message);
      if (status === 401) {
        handleUnauthorized();
      }
      throw createApiError(message, status, streamErrorEnvelope);
    }

    if (!finalEnvelope) {
      logChatResponseTime(504, durationMs, false, "Stream ended without final response");
      throw createApiError("Stream ended before receiving a final response", 504);
    }

    if (finalEnvelope.code && finalEnvelope.code !== 200) {
      const message = finalEnvelope.message || "Request failed";
      logChatResponseTime(finalEnvelope.code, durationMs, false, message);
      if (finalEnvelope.code === 401) {
        handleUnauthorized();
      }
      throw createApiError(message, finalEnvelope.code, finalEnvelope);
    }

    logChatResponseTime(200, durationMs, true);
    return finalEnvelope.data;
  } catch (err: any) {
    if (err?.name === "AbortError") {
      const durationMs = Date.now() - startTime;
      logChatResponseTime(504, durationMs, false, "timeout");
      throw createApiError("Request timeout exceeded", 504);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

