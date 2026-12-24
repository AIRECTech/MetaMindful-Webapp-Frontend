import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate, Link, useLocation } from "react-router-dom";
import { toast } from "react-hot-toast";
import { X, RefreshCw, ThumbsUp, ThumbsDown, ListTodo, BellRing } from "lucide-react";
import {
  SendOrStopButton,
  useVoiceInput,
  VoiceMicOrWaveform,
} from "../../components/chat/VoiceInput";
import { api } from "../../lib/api";
import { postChatStream } from "../../lib/chatStream";
import { extractErrorMessage } from "../../lib/errors";
import { logAnalyticsEvent } from "../../lib/firebase";
import { useTimeOnScreen } from "../../hooks/useTimeOnScreen";
import { ensureToken, isGuestUser, getDeviceId, getAccessToken, setTokens } from "../../lib/auth";
import { LoginPopup } from "../../components/LoginPopup";
import { SignupPopup } from "../../components/SignupPopup";
import { useMessageLimit } from "../../hooks/useMessageLimit";
import {
  Gate3OptionsModal,
  GuestGate1Card,
  MessageLimitCountdownCard,
  MessageLimitRing,
  NearLimitBanner,
  SignedInGate1Modal,
} from "../../components/chat/MessageLimitUI";
import { useChatToast } from "../../contexts/ChatToastContext";
import { MessageFormatter } from "../../components/chat/MessageFormatter";
import { InlineThreadCard } from "../../components/chat/InlineThreadCard";
import { ReminderCard } from "../../components/chat/ReminderCard";
import { AppDownloadCard } from "../../components/chat/AppDownloadCard";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  isError?: boolean;
  originalUserMessage?: string; // Store the original user message for retry
  retry?: boolean; // Show retry button when backend signals ui_element.retry = true
  replies?: string[];
  feedback?: any[]; // To track if feedback was given
  requiresSignup?: boolean;
  reminders?: any[]; // Reminders associated with this message
  showAppCard?: boolean;
  scheduledCheckin?: {
    notification_id?: string;
    when?: string;
    timezone?: string;
    due_at_utc?: string;
    message?: string;
    display_text?: string;
  } | null;
}

interface Thread {
  id: string;
  threadId: string; // externalThreadId (UUID)
  title: string;
  desc?: string;
  messages: Message[];
  chatCount?: number;
  chatLimit?: number;
}

function formatScheduledCheckinSubtitle(checkin: NonNullable<Message["scheduledCheckin"]>): string {
  const formatParts = (year: string, month: string, day: string, hour24: number, minute: string) => {
    const period = hour24 >= 12 ? "PM" : "AM";
    const hour12 = hour24 % 12 || 12;
    return `${year}-${month}-${day} · ${hour12}:${minute} ${period}`;
  };

  if (checkin.due_at_utc) {
    const date = new Date(checkin.due_at_utc);
    if (!Number.isNaN(date.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZone: checkin.timezone || undefined,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).formatToParts(date);
        const map: Record<string, string> = {};
        for (const p of parts) map[p.type] = p.value;
        if (map.year && map.month && map.day && map.hour && map.minute) {
          const h = parseInt(map.hour, 10) % 24;
          return formatParts(map.year, map.month, map.day, h, map.minute);
        }
      } catch {
        // Fallback to when / display_text below
      }
    }
  }

  if (checkin.when) {
    const match = checkin.when.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
    if (match) {
      return formatParts(match[1], match[2], match[3], parseInt(match[4], 10), match[5]);
    }
    return checkin.when;
  }

  return (checkin.display_text || "")
    .replace(/^🔔\s*/u, "")
    .replace(/^Check-in scheduled for\s*/i, "")
    .replace(/\.$/, "");
}

export function ChatPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const [message, setMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const voiceInput = useVoiceInput({
    value: message,
    onChange: setMessage,
    disabled: isSending,
  });
  const [expandedReminders, setExpandedReminders] = useState<Record<string, boolean>>({});
  const isSendingRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  // Check if user is guest by auth status OR by route path (/guest/:id)
  const isGuestRoute = location.pathname.startsWith("/guest");
  const isGuest = isGuestUser() || isGuestRoute;
  const hasAutoSentRef = useRef(false);

  useTimeOnScreen("chat", "ChatPage", { thread_id: id });

  useEffect(() => {
    logAnalyticsEvent("chat_screen_view", { thread_id: id });
    setShowThreadCard(false);
    
    if (id) {
      const saved = localStorage.getItem(`toast_thread_card_${id}`);
      setThreadCardDetails(saved ? JSON.parse(saved) : []);
    } else {
      setThreadCardDetails([]);
    }
  }, [id]);

  const {
    setToastData,
    resetToasts,
    setOnOpenThreadCard,
    setOnOpenSignupPopup
  } = useChatToast();

  // For guest users, manage messages in local state instead of fetching thread
  const [guestMessages, setGuestMessages] = useState<Message[]>([]);
  const [guestThreadTitle, setGuestThreadTitle] = useState<string>("New Chat");

  const [guestChatLimit, setGuestChatLimit] = useState<number | null>(null);
  const [lastPopupCount, setLastPopupCount] = useState<number>(0); // Track count when popup was last shown
  const [showGuestAuthPrompt, setShowGuestAuthPrompt] = useState(false);
  const [showLoginPopup, setShowLoginPopup] = useState(false);
  const [showSignupPopup, setShowSignupPopup] = useState(false);
  const [isAuthGate, setIsAuthGate] = useState(false);
  const [showGate1Modal, setShowGate1Modal] = useState(false);
  const [showGate3Modal, setShowGate3Modal] = useState(false);

  const {
    limitState,
    limitConfig,
    performAction: performLimitAction,
    isPerformingAction: isPerformingLimitAction,
    updateFromLimitState,
    refresh: refreshMessageLimit,
  } = useMessageLimit(true);
  const [showThreadCard, setShowThreadCard] = useState(false);
  const [hasExercise, setHasExercise] = useState(() => {
    if (!id) return false;
    return localStorage.getItem(`toast_has_exercise_${id}`) === 'true';
  });
  const [hasExerciseCompleted, setHasExerciseCompleted] = useState(() => {
    if (!id) return false;
    return localStorage.getItem(`toast_exercise_completed_${id}`) === 'true';
  });
  const [hasAction, setHasAction] = useState(() => {
    if (!id) return false;
    return localStorage.getItem(`toast_has_action_${id}`) === 'true';
  });
  const [hasActionCompleted, setHasActionCompleted] = useState(() => {
    if (!id) return false;
    return localStorage.getItem(`toast_action_completed_${id}`) === 'true';
  });
  const [threadCardDetails, setThreadCardDetails] = useState<{ label: string; value: string }[]>(() => {
    if (!id) return [];
    const saved = localStorage.getItem(`toast_thread_card_${id}`);
    return saved ? JSON.parse(saved) : [];
  });
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null); // Store last failed message for retry
  // Only show disclaimer for guest users
  const [showDisclaimer, setShowDisclaimer] = useState(() => {
    // Only show for new guest users on initial load
    return isGuestUser() && !document.cookie.includes("mm_has_chat=1");
  });
  const [suggestionUsed, setSuggestionUsed] = useState(false);

  // Restore guest auth prompt state on reload
  useEffect(() => {
    if (isGuest && id) {
      const shouldShow = localStorage.getItem(`guest_auth_prompt_${id}`);
      if (shouldShow === 'true') {
        setShowGuestAuthPrompt(true);
      }
    }
  }, [id, isGuest]);

  const state = (location.state || {}) as {
    bootstrapThread?: Thread;
    autoSendText?: string;
  };

  // Check if we have bootstrap data from navigation state
  // Only trust bootstrap data if it's NOT a reload
  const hasBootstrapData = !!(state.bootstrapThread && (state.bootstrapThread.threadId === id || state.bootstrapThread.id === id));
  // After window.location.href (full page reload), router state is lost and React Query cache is cleared
  // So hasBootstrapData is always false and cache is empty, which means we always fetch
  // Only skip fetching if we have bootstrap data (from router state, not cache)
  // After signup/login with window.location.href, there's no bootstrap data, so we always fetch

  const {
    data: thread,
    isLoading,
    isFetching
  } = useQuery({
    queryKey: ["thread", id],
    queryFn: async () => {
      // Ensure token before fetching thread
      await ensureToken();
      const res = await api.get(`/threads/${id}`);
      const data = res.data.data;
      const fetchedThread = data as Thread;
      
      // Attach reminders from ui_element to their respective messages on reload
      if (fetchedThread.messages && data.ui_element?.reminders) {
        const reminders = data.ui_element.reminders;
        fetchedThread.messages = fetchedThread.messages.map(msg => {
          const msgReminders = reminders.filter((r: any) => r.messageId === msg.id);
          return {
            ...msg,
            reminders: msgReminders.length > 0 ? msgReminders : msg.reminders
          };
        });
      }

      // Preserve any optimistic in-flight temp user messages if a refetch completes while sending
      const cachedThread = queryClient.getQueryData<Thread>(["thread", id]);
      const inFlightTempMsgs = (cachedThread?.messages || []).filter(m => m.id?.startsWith("temp-"));
      if (inFlightTempMsgs.length > 0 && isSendingRef.current) {
        fetchedThread.messages = [
          ...(fetchedThread.messages || []),
          ...inFlightTempMsgs,
        ];
      }

      logAnalyticsEvent("thread_opened", {
        thread_id: id,
        message_count: fetchedThread.messages?.length || 0
      });
      return fetchedThread;
    },
    initialData: () => {
      // Only use bootstrap data if available (from router state)
      // Don't use cache here - let the query always fetch fresh data after signup/login (window.location.href)
      if (!id) return undefined;
      if (hasBootstrapData && state.bootstrapThread) {
        return state.bootstrapThread;
      }
      // After window.location.href, no bootstrap data, so return undefined to trigger fetch
      return undefined;
    },
    // Fetch if:
    // 1. We have an id
    // 2. We don't have bootstrap data (from router state) - always false after window.location.href
    // Note: After signup/login with window.location.href, router state is lost, cache is cleared, so we always fetch
    // If we have bootstrap data, we still want to fetch in the background to get 
    // any messages that might be in the database but not in the bootstrap data (like the initial greeting)
    // or to get the latest chat counts/limits.
    enabled: !!id,
    refetchInterval: (query) => {
      const data = query.state.data as Thread | undefined;
      const msgs = data?.messages || [];
      const lastMsg = msgs[msgs.length - 1];
      const dueStr = lastMsg?.scheduledCheckin?.due_at_utc;
      if (!dueStr) return false;
      const dueMs = new Date(dueStr).getTime();
      if (Number.isNaN(dueMs)) return false;
      // Poll every 10s starting 60s before due_at_utc until the wake-up reply arrives
      return Date.now() >= dueMs - 60_000 ? 10_000 : false;
    },
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    staleTime: 0, // Always refetch on mount to ensure fresh data
    gcTime: Infinity,
  });

  // Use guest messages for guest users, thread messages for authenticated users
  const displayMessages = isGuest ? guestMessages : (thread?.messages || []);

  // Sync with ChatToastContext
  useEffect(() => {
    setToastData({
      hasExercise,
      hasExerciseCompleted,
      hasAction,
      hasActionCompleted,
      hasThreadCard: threadCardDetails.length > 0,
      userMessageCount: displayMessages.filter(m => m.role === 'user').length
    });
  }, [hasExercise, hasExerciseCompleted, hasAction, hasActionCompleted, threadCardDetails, displayMessages, setToastData]);

  // Set modal trigger callbacks
  useEffect(() => {
    setOnOpenThreadCard(() => setShowThreadCard(true));
    setOnOpenSignupPopup(() => setShowSignupPopup(true));

    return () => {
      setOnOpenThreadCard(null);
      setOnOpenSignupPopup(null);
    };
  }, [setOnOpenThreadCard, setOnOpenSignupPopup]);

  // Reset toasts on unmount
  useEffect(() => {
    return () => {
      resetToasts();
    };
  }, [resetToasts]);

  // If we navigated here from NewChatPage, we can prefill the cache and avoid /threads/:id
  useEffect(() => {
    if (!id || !state.bootstrapThread || state.bootstrapThread.threadId !== id) return;

    queryClient.setQueryData(["thread", id], state.bootstrapThread);

    if (isGuest) {
      setGuestMessages((prev) => prev.length === 0 ? (state.bootstrapThread!.messages || []) : prev);
      setGuestThreadTitle(state.bootstrapThread.title || "New Chat");

      if (state.bootstrapThread.chatCount !== undefined) {
        setLastPopupCount((prev) => prev === 0 ? state.bootstrapThread!.chatCount! : prev);
      }
      if (state.bootstrapThread.chatLimit !== undefined) {
        setGuestChatLimit(state.bootstrapThread.chatLimit);
      }
    }
  }, [id, isGuest, queryClient, state.bootstrapThread]);



  // Diagnostic logs
  console.log("[ChatPage Render Log]", {
    id,
    isGuest,
    hasThread: !!thread,
    isLoading,
    isFetching,
    hasBootstrapData,
    displayMessagesLength: displayMessages.length,
    locationState: location.state,
  });

  // When thread data is loaded (from API or cache), update guest state if needed
  useEffect(() => {
    if (!id) return;
    if (!isGuest) return;
    if (!thread) return;

    // Sync guest messages if they are empty (page reload) OR 
    // if the thread has more messages than local state (background sync)
    if (thread.messages && thread.messages.length > 0) {
      if (guestMessages.length === 0) {
        setGuestMessages(thread.messages);
      } else if (thread.messages.length !== guestMessages.length) {
        // Sync if counts differ and we don't have active temp messages that are about to be replaced
        const hasTempMessages = guestMessages.some(m => m.id?.startsWith("temp-"));
        if (!hasTempMessages) {
          setGuestMessages(thread.messages);
        }
      }

      if (thread.title && thread.title !== guestThreadTitle) {
        setGuestThreadTitle(thread.title);
      }
    }

    // Update chat count and limit from thread data
    if (thread.chatCount !== undefined) {
      const count = thread.chatCount;
      // Initialize lastPopupCount if not already set
      if (lastPopupCount === 0 && count > 0) {
        setLastPopupCount(count);
      }
    }
    if (thread.chatLimit !== undefined) {
      setGuestChatLimit(thread.chatLimit);
    }
  }, [id, isGuest, thread, guestMessages.length]);

  // Sync threadCardDetails when thread data is loaded/updated
  useEffect(() => {
    if (!thread) return;
    const threadCardData = (thread as any).thread_card;
    const threadCard = threadCardData?.thread_card;
    if (threadCard && threadCardData?.show_thread_card) {
      const details = [
        { label: "Thread name", value: threadCardData.title_name || thread.title || "" },
        { label: "What’s the sign?", value: threadCard.trigger || threadCard.primary_trigger || "" },
        { label: "What to do differently?", value: threadCard.move_that_helped || threadCard.primary_move || "" },
      ].filter(item => item.value !== "");

      if (details.length > 0) {
        setThreadCardDetails(details);
        if (id) {
          localStorage.setItem(`toast_thread_card_${id}`, JSON.stringify(details));
        }
      }
    }
  }, [thread, id]);

  const sendMessage = useMutation({
    mutationFn: async (text: string) => {
      // Ensure user has a token (generate guest token if needed)
      await ensureToken();
      setLiveStatus(null);

      return postChatStream(
        {
          threadId: id,
          message: text,
        },
        {
          timeoutMs: 300000, // 5 minute timeout for AI response
          onProgress: (label) => {
            setLiveStatus(label);
          },
        }
      );
    },
    onSuccess: (data, variables) => {
      setLiveStatus(null);
      setIsSending(false);
      isSendingRef.current = false;

      if (data?.messageLimit) {
        updateFromLimitState(data.messageLimit);
      }

      logAnalyticsEvent("chat_message_sent", {
        thread_id: id,
        message_length: variables.length
      });
      // Update thread data from chat API response instead of refetching
      // Update thread data from chat API response instead of refetching
      if (data) {
        const assistantMsgId = data.message?.id || `local-assistant-${Date.now()}`;
        if (data.message?.suggested_replies && data.message.suggested_replies.length > 0) {
          localStorage.setItem(
            `suggested_replies_${id}_${assistantMsgId}`,
            JSON.stringify(data.message.suggested_replies)
          );
        }

        const shouldRetry = data.ui_element?.retry === true;

        const assistantMsg: Message = {
          id: assistantMsgId,
          role: "assistant" as const,
          content: data.message?.assistantMessage,
          replies: data.message?.suggested_replies || [],
          requiresSignup: data.message?.auth_gate?.should_show || false,
          createdAt: new Date().toISOString(),
          // Reminders are bound to the message the backend assigned them to
          reminders: (data.ui_element?.reminders || []).filter(
            (r: any) => String(r.messageId) === String(assistantMsgId)
          ),
          showAppCard: data.ui_element?.show_app_card || false,
          scheduledCheckin: data.scheduled_checkin || null,
          ...(shouldRetry ? { retry: true, originalUserMessage: variables } : {}),
        };

        const userMsg: Message = {
          id: `local-user-${Date.now()}-confirmed`,
          role: "user" as const,
          content: variables,
          createdAt: new Date().toISOString(),
        };

        const stripTempAndTrailingDupUser = (msgs: Message[]) => {
          // 1. Remove any retry assistant messages and their preceding user message
          const withoutRetry: Message[] = [];
          for (let i = 0; i < msgs.length; i++) {
            const m = msgs[i];
            const next = msgs[i + 1];
            if (m.role === "user" && next && next.role === "assistant" && next.retry) {
              i++; // skip both the failed user message and its retry assistant bubble
              continue;
            }
            if (m.role === "assistant" && m.retry) {
              continue;
            }
            withoutRetry.push(m);
          }

          // 2. Remove temp messages
          const withoutTemp = withoutRetry.filter(m => !m.id?.startsWith("temp-"));

          // 3. Remove trailing duplicate user message with identical content
          const last = withoutTemp[withoutTemp.length - 1];
          if (last && last.role === "user" && last.content === variables) {
            return withoutTemp.slice(0, -1);
          }
          return withoutTemp;
        };

        if (isGuest) {
          // Update query cache for guests too, so it's ready on reload
          queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
            if (!old) return old;
            const updated = { ...old };
            updated.messages = [
              ...stripTempAndTrailingDupUser(old.messages),
              userMsg,
              assistantMsg,
            ];
            if (data.thread_card?.title_name) updated.title = data.thread_card.title_name;
            if (data.chatCount !== undefined) updated.chatCount = data.chatCount;
            if (data.chatLimit !== undefined) updated.chatLimit = data.chatLimit;
            return updated;
          });

          // For guest users, update local state
          if (data.message?.assistantMessage || data.message?.assistantMessage === "" || shouldRetry) {
            setGuestMessages((prev) => {
              console.log("BEFORE:", prev);
              const newMessages: Message[] = [
                ...stripTempAndTrailingDupUser(prev),
                userMsg,
                assistantMsg,
              ];
              console.log("AFTER:", newMessages);
              logAnalyticsEvent("chat_message_received", {
                thread_id: id,
                response_length: data.message.assistantMessage?.length || 0
              });
              return newMessages;
            });
          }

          // Update title if changed
          if (data.thread_card?.title_name && data.thread_card.title_name !== guestThreadTitle) {
            setGuestThreadTitle(data.thread_card.title_name);
          }

          if (isGuest) {
            let isExerciseCompleted = localStorage.getItem(`exercise_completed_for_${id}`) === 'true';
            if (data.ui_element?.user_wants_to_skip_exercise || data.ui_element?.exercise_completed) {
              isExerciseCompleted = true;
              localStorage.setItem(`exercise_completed_for_${id}`, 'true');
            }

            if (isExerciseCompleted) {
              const dismissedAt = localStorage.getItem(`guest_auth_prompt_dismissed_at_${id}`);
              const currentChatCount = data.chatCount || displayMessages.filter(m => m.role === 'user').length + 1;

              if (!dismissedAt) {
                setShowGuestAuthPrompt(true);
                localStorage.setItem(`guest_auth_prompt_${id}`, 'true');
              } else {
                const dismissedAtCount = parseInt(dismissedAt, 10);
                if (currentChatCount - dismissedAtCount >= 2) {
                  setShowGuestAuthPrompt(true);
                  localStorage.removeItem(`guest_auth_prompt_dismissed_at_${id}`);
                  localStorage.setItem(`guest_auth_prompt_${id}`, 'true');
                }
              }
            } else {
              // Normal guestChatLimit logic
              if (data.chatCount !== undefined) {
                // Check if we should show popup after count update
                if (guestChatLimit !== null && guestChatLimit > 0) {
                  const messagesSinceLastPopup = data.chatCount - lastPopupCount;
                  if (messagesSinceLastPopup >= guestChatLimit) {
                    setShowGuestAuthPrompt(true);
                    localStorage.setItem(`guest_auth_prompt_${id}`, 'true');
                    setLastPopupCount(data.chatCount);
                  }
                }
              }
            }
          }
          if (data.chatLimit !== undefined) {
            setGuestChatLimit(data.chatLimit);
          }

          // Update URL to /guest/:threadId if this is the first message and we're on /guest
          if (isGuest && data.threadId && window.location.pathname === "/guest") {
            navigate(`/guest/${data.threadId}`, { replace: true });
          }
        }

        // Handle Conditional Toasts (Detect created vs completed)
        if (data.ui_element?.show_reminder_card) {
          setHasAction(true);
          setHasActionCompleted(false);
          if (id) {
            localStorage.setItem(`toast_has_action_${id}`, 'true');
            localStorage.removeItem(`toast_action_completed_${id}`);
          }
        } else {
          setHasAction(false);
          if (id) {
            localStorage.removeItem(`toast_has_action_${id}`);
          }
        }
        const isActionCompleted = !!data.ui_element?.action?.completed_at;
        if (data.ui_element?.action && isActionCompleted) {
          setHasAction(false);
          setHasActionCompleted(true);
          if (id) {
            localStorage.removeItem(`toast_has_action_${id}`);
            localStorage.setItem(`toast_action_completed_${id}`, 'true');
          }
        } else {
          setHasActionCompleted(false);
          if (id) {
            localStorage.removeItem(`toast_action_completed_${id}`);
          }
        }

        if (data.ui_element?.show_exercise_card) {
          setHasExercise(true);
          setHasExerciseCompleted(false);
          if (id) {
            localStorage.setItem(`toast_has_exercise_${id}`, 'true');
            localStorage.removeItem(`toast_exercise_completed_${id}`);
          }
        } else {
          setHasExercise(false);
          if (id) {
            localStorage.removeItem(`toast_has_exercise_${id}`);
          }
        }
        if (data.ui_element?.exercise_completed === true) {
          setHasExercise(false);
          setHasExerciseCompleted(true);
          if (id) {
            localStorage.removeItem(`toast_has_exercise_${id}`);
            localStorage.setItem(`toast_exercise_completed_${id}`, 'true');
          }
        } else if (data.ui_element?.exercise_completed === false) {
          setHasExerciseCompleted(false);
          if (id) {
            localStorage.removeItem(`toast_exercise_completed_${id}`);
          }
        }

        // Handle Thread Card Data
        const threadCard = data.thread_card?.thread_card;
        if (threadCard && data.ui_element?.show_thread_card) {
          const details = [
            { label: "Thread name", value: data.thread_card.title_name || thread?.title || "" },
            { label: "What’s the sign?", value: threadCard.trigger || threadCard.primary_trigger || "" },
            { label: "What to do differently?", value: threadCard.move_that_helped || threadCard.primary_move || "" },
          ].filter(item => item.value !== "");

          if (details.length > 0) {
            setThreadCardDetails(details);
            if (id) localStorage.setItem(`toast_thread_card_${id}`, JSON.stringify(details));
          }
        }

        if (!isGuest) {
          // For authenticated users, update query cache
          if (thread) {
            // Update thread detail cache (title and/or messages)
            queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
              if (!old) return old;

              const updated = { ...old };

              // Update title if changed
              if (data.thread_card?.title_name && data.thread_card.title_name !== thread.title) {
                updated.title = data.thread_card.title_name;
              }

              // Add confirmed user message and assistant message
              const newMessages = [
                ...stripTempAndTrailingDupUser(old.messages),
                userMsg,
              ];

              // Add assistant message if available
              if (data.message?.assistantMessage || data.message?.assistantMessage === "" || shouldRetry) {
                newMessages.push({
                  id: data.message.id || `local-assistant-${Date.now()}`,
                  role: "assistant",
                  content: data.message.assistantMessage,
                  replies: data.message.suggested_replies || [],
                  requiresSignup: data.message.auth_gate?.should_show || false,
                  createdAt: new Date().toISOString(),
                  showAppCard: data.ui_element?.show_app_card || false,
                  scheduledCheckin: data.scheduled_checkin || null,
                  ...(shouldRetry ? { retry: true, originalUserMessage: variables } : {}),
                });
                logAnalyticsEvent("chat_message_received", {
                  thread_id: id,
                  response_length: data.message.assistantMessage?.length || 0
                });
              }

              // Properly map reminders to their respective messages
              if (data.ui_element?.reminders) {
                const reminders = data.ui_element.reminders;
                for (let i = 0; i < newMessages.length; i++) {
                  const msgReminders = reminders.filter((r: any) => r.messageId === newMessages[i].id);
                  if (msgReminders.length > 0) {
                    newMessages[i] = { ...newMessages[i], reminders: msgReminders };
                  }
                }
              }

              updated.messages = newMessages;
              return updated;
            });

            // If title changed, invalidate threads list to ensure sidebar updates
            if (data.thread_card?.title_name && data.thread_card.title_name !== thread.title) {
              queryClient.invalidateQueries({ queryKey: ["threads"] });
            }
          }
        }
      }

      // Only invalidate threads list (for sidebar) if user is not a guest
      // Guest users don't have a sidebar, so no need to refetch threads
      if (!isGuestUser()) {
        queryClient.invalidateQueries({ queryKey: ["threads"] });
      }
      // Refocus input after sending
      setTimeout(() => {
        if (window.innerWidth > 768) {
          messageInputRef.current?.focus();
        }
      }, 0);
      setIsSending(false);
      isSendingRef.current = false;
    },
    onSettled: () => {
      setLiveStatus(null);
      setIsSending(false);
      isSendingRef.current = false;
    },
    onError: (error: any, variables: string) => {
      setLiveStatus(null);
      setIsSending(false);
      isSendingRef.current = false;

      const statusCode = error.response?.status || error.response?.data?.code;
      if (statusCode === 429) {
        const latestLimit = error.response?.data?.data?.messageLimit;
        if (latestLimit) {
          updateFromLimitState(latestLimit);
          if (!latestLimit.isWaitingForReset && !latestLimit.isHardLocked) {
            if (!isGuest && latestLimit.nextExpansion === "gate_1") {
              setShowGate1Modal(true);
            } else if (latestLimit.nextExpansion === "gate_3") {
              setShowGate3Modal(true);
            }
          }
        } else {
          refreshMessageLimit();
        }
        if (isGuest) {
          setGuestMessages((prev) => prev.filter((m) => !m.id?.startsWith("temp-user-")));
        } else {
          queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
            if (!old) return old;
            return { ...old, messages: old.messages.filter((m) => !m.id?.startsWith("temp-user-")) };
          });
        }
        return;
      }

      const isRetryable = statusCode === 502;
      const isInternalError = statusCode === 500;

      let errorMessage = extractErrorMessage(error, "Failed to send message");
      if (isInternalError) {
        errorMessage = "Service currently not working. Please check again after sometime.";
      }

      // Store the failed message for retry (use the message that was sent)
      const failedMessage = variables || lastFailedMessage || message.trim();
      setLastFailedMessage(failedMessage);

      logAnalyticsEvent("chat_messsagefailedToSend", {
        thread_id: id,
        error: errorMessage
      });

      const errorPayload: any = {
        id: `error-${Date.now()}`,
        role: "assistant" as const,
        content: errorMessage,
        createdAt: new Date().toISOString(),
        isError: true,
      };

      // Only add originalUserMessage if it's retryable (502)
      if (isRetryable) {
        errorPayload.originalUserMessage = failedMessage;
      }

      if (isGuest) {
        // For guest users, add error message instead of removing user message
        setGuestMessages((prev) => {
          // Remove the last temp user message
          const filtered = prev.filter((msg, index) => {
            if (index === prev.length - 1 && msg.id?.startsWith("temp-user-")) {
              return false;
            }
            return true;
          });

          // Add error message
          return [
            ...filtered,
            errorPayload,
          ];
        });
      } else {
        // For authenticated users, add error message to thread
        queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
          if (!old) return old;

          // Remove the last temp user message
          const filteredMessages = old.messages.filter((msg, index) => {
            if (index === old.messages.length - 1 && msg.id?.startsWith("temp-user-")) {
              return false;
            }
            return true;
          });

          // Add error message
          return { ...old, messages: [...filteredMessages, errorPayload] };
        });
      }

      // Refocus input after error
      setTimeout(() => {
        if (window.innerWidth > 768) {
          messageInputRef.current?.focus();
        }
      }, 0);

      // Check if it's a 401 error (handled by interceptor, but show message)
      if (error.response?.status === 401 || error.response?.data?.code === 401) {
        // Redirect is handled by interceptor, just show message
        toast.error("Session expired. Please log in again.");
      } else {
        // More descriptive error messaging
        const isTimeout = error.code === 'ECONNABORTED' || errorMessage.toLowerCase().includes('timeout');
        if (isTimeout) {
          toast.error("Message is taking longer than expected. It might still be processing. Please wait or refresh the page.");
        } else if (errorMessage.includes("502") || errorMessage.includes("504")) {
          toast.error("The server is taking too long to respond. Your message might still be sent.");
        } else {
          toast.error(errorMessage || "Message failed to send");
        }
      }
      setIsSending(false);
      isSendingRef.current = false;
    },
  });

  const socialSignup = useMutation({
    mutationFn: async ({ provider, providerToken, name }: { provider: "google" | "apple"; providerToken: string; name?: string }) => {
      const deviceId = getDeviceId();
      await ensureToken();
      const token = getAccessToken();

      const payload: any = {
        provider,
        providerToken,
        name,
        deviceId,
      };
      if (id) {
        payload.currentThreadId = id;
      }
      const res = await api.post(
        "/auth/social",
        payload,
        {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }
      );
      return res.data;
    },
    onSuccess: (data) => {
      const responseData = data.data || data;
      if (!responseData.accessToken) {
        toast.error("Signup failed: No access token received");
        return;
      }
      setTokens(responseData.accessToken, responseData.refreshToken, false);
      toast.success("Welcome!");
      // Store pending auto-send message to send after reload
      sessionStorage.setItem("pending_auto_send_message", "I have signed up");
      // Force reload to current thread as authenticated user with a small delay
      // to ensure database migrations fully commit and the toast is visible
      setTimeout(() => {
        window.location.href = `/user/chat/${id}`;
      }, 800);
    },
    onError: (error) => {
      const message = extractErrorMessage(error, "Social signup failed");
      toast.error(message);
    },
  });

  const handleGoogleSignup = () => {
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
    if (!clientId) {
      toast.error("Google Client ID not configured.");
      return;
    }

    const redirectUri = `${window.location.origin}/auth/google/callback`;
    const scope = 'openid email profile';
    const nonce = Math.random().toString(36).substring(2, 15);
    const state = Math.random().toString(36).substring(2, 15);

    sessionStorage.setItem('google_oauth_state', state);
    sessionStorage.setItem('google_oauth_nonce', nonce);
    if (id) {
      sessionStorage.setItem('google_oauth_threadId', id);
    }

    const width = 500;
    const height = 600;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;

    const googleAuthUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&response_type=id_token&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}&nonce=${encodeURIComponent(nonce)}&state=${encodeURIComponent(state)}`;

    const popup = window.open(googleAuthUrl, 'Google Sign Up', `width=${width},height=${height},left=${left},top=${top}`);

    if (!popup) {
      toast.error("Popup blocked. Please allow popups.");
      return;
    }

    const messageListener = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;

      if (event.data.type === 'GOOGLE_OAUTH_SUCCESS' && event.data.id_token) {
        window.removeEventListener('message', messageListener);
        popup?.close();

        const storedState = sessionStorage.getItem('google_oauth_state');
        if (event.data.state !== storedState) {
          toast.error("Security error: Invalid state");
          return;
        }

        socialSignup.mutate({
          provider: "google",
          providerToken: event.data.id_token,
        });

        sessionStorage.removeItem('google_oauth_state');
        sessionStorage.removeItem('google_oauth_nonce');
        sessionStorage.removeItem('google_oauth_threadId');
      } else if (event.data.type === 'GOOGLE_OAUTH_ERROR') {
        window.removeEventListener('message', messageListener);
        popup?.close();
        toast.error("Google signup failed");
      }
    };

    window.addEventListener('message', messageListener);
  };

  const handleAppleSignup = () => {
    const clientId = import.meta.env.VITE_APPLE_CLIENT_ID || '';
    if (!clientId) {
      toast.error("Apple Client ID not configured.");
      return;
    }

    const scriptId = 'apple-signin-script';
    const existingScript = document.getElementById(scriptId);

    if (!existingScript) {
      const script = document.createElement('script');
      script.id = scriptId;
      script.src = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
      script.async = true;
      script.onload = () => {
        setTimeout(() => initAppleSignIn(), 100);
      };
      document.head.appendChild(script);
    } else {
      setTimeout(() => initAppleSignIn(), 100);
    }

    function initAppleSignIn() {
      if (typeof window !== 'undefined' && (window as any).AppleID && (window as any).AppleID.auth) {
        try {
          (window as any).AppleID.auth.init({
            clientId: clientId,
            scope: 'name email',
            redirectURI: `${window.location.origin}/auth/apple/callback`,
            usePopup: true,
          });

          (window as any).AppleID.auth.signIn().then((response: any) => {
            const idToken = response.id_token || response.authorization?.id_token;
            if (idToken) {
              let name: string | undefined;
              const userObject = response.user || response.authorization?.user;
              if (userObject?.name) {
                const firstName = userObject.name.firstName || '';
                const lastName = userObject.name.lastName || '';
                name = `${firstName} ${lastName}`.trim() || undefined;
              }
              socialSignup.mutate({ provider: "apple", providerToken: idToken, name });
            }
          }).catch((error: any) => {
            if (error?.error !== 'popup_closed_by_user' && error?.error !== 'user_cancelled_authorize') {
              toast.error(error?.message || "Apple signup failed");
            }
          });
        } catch (error) {
          toast.error("Apple Sign In failed");
        }
      }
    }
  };


  // Auto-focus input when sending finishes
  useEffect(() => {
    if (!isSending) {
      setTimeout(() => {
        const input = messageInputRef.current;
        if (input && document.activeElement !== input && window.innerWidth > 768) {
          input.focus();
        }
      }, 100);
    }
  }, [isSending]);

  // Auto-resize textarea
  useEffect(() => {
    const textarea = messageInputRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`; // Max height of 200px
    }
  }, [message]);

  // Auto-scroll to bottom of chat
  useEffect(() => {
    const scrollToBottom = () => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTo({
          top: scrollContainerRef.current.scrollHeight,
          behavior: "smooth"
        });
      }
    };

    scrollToBottom();
    const timer = setTimeout(scrollToBottom, 100);
    return () => clearTimeout(timer);
  }, [displayMessages, isSending]);

  const sendText = (text: string) => {
    const trimmedMessage = text.trim();
    if (!trimmedMessage || isSending || isSendingRef.current) {
      return;
    }

    // Mark suggestions as used for the last assistant message
    const lastAssistant = [...displayMessages]
      .reverse()
      .find(m => m.role === "assistant" && !m.isError);
    if (lastAssistant && id) {
      localStorage.setItem(`suggestion_used_${id}_${lastAssistant.id}`, "true");
    }
    setSuggestionUsed(true);

    setIsSending(true);
    isSendingRef.current = true;

    // Store message for potential retry
    setLastFailedMessage(trimmedMessage);

    const cleanFailedAndErrorMessages = (msgs: Message[]): Message[] => {
      const cleaned: Message[] = [];
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        const next = msgs[i + 1];
        if (m.isError) continue;
        if (m.role === "user" && next && next.role === "assistant" && next.retry) {
          i++; // skip failed user message and its retry assistant placeholder
          continue;
        }
        if (m.role === "assistant" && m.retry) continue;
        cleaned.push({
          ...m,
          replies: undefined,
        });
      }
      return cleaned;
    };

    if (isGuest) {
      const tempUserMsg: Message = {
        id: `temp-user-${Date.now()}`,
        role: "user" as const,
        content: trimmedMessage,
        createdAt: new Date().toISOString(),
      };

      setGuestMessages((prev) => [...cleanFailedAndErrorMessages(prev), tempUserMsg]);

      // Keep queryClient thread cache in sync for guest so useEffect doesn't overwrite guestMessages
      queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
        if (!old) return old;
        return {
          ...old,
          messages: [...cleanFailedAndErrorMessages(old.messages || []), tempUserMsg],
        };
      });
    } else {
      // Cancel any outgoing refetches (so they don't overwrite our optimistic update)
      // Only cancel if we actually have data in the cache, otherwise we cancel the initial load request
      if (queryClient.getQueryData(["thread", id])) {
        queryClient.cancelQueries({ queryKey: ["thread", id] });
      }

      // Remove any previous error / retry messages and append temp user message
      queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
        if (!old) {
          console.warn("[ChatPage] sendText: no thread data in cache");
          return old;
        }
        const filteredMessages = cleanFailedAndErrorMessages(old.messages);
        const newMessages: Message[] = [
          ...filteredMessages,
          {
            id: `temp-user-${Date.now()}`,
            role: "user",
            content: trimmedMessage,
            createdAt: new Date().toISOString(),
          },
        ];
        return { ...old, messages: newMessages };
      });
    }

    sendMessage.mutate(trimmedMessage);
  };

  const handleSend = () => {
    const trimmedMessage = message.trim();
    if (!trimmedMessage) return;
    setMessage("");
    sendText(trimmedMessage);
    // Reset textarea height
    if (messageInputRef.current) {
      messageInputRef.current.style.height = "auto";
    }
  };

  const handleFeedback = async (messageId: string, stars: number) => {
    if (!messageId || messageId.startsWith("temp-")) {
      toast.error("Cannot give feedback on this message yet");
      return;
    }

    try {
      await api.post("/feedback", {
        type: "message",
        messageId,
        stars,
        comment: stars === 5 ? "Liked" : "Disliked"
      });

      if (stars === 5) {
        toast.success("Thanks for your feedback.");
      } else {
        toast.success("Thanks for the feedback, we’ll improve this.");
      }

      // Update local state to show feedback was given (optional UI feedback)
      const updateMsg = (msgs: Message[]) =>
        msgs.map(m => m.id === messageId ? { ...m, feedback: [{ stars }] } : m);

      if (isGuest) {
        setGuestMessages(prev => updateMsg(prev));
      } else {
        queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
          if (!old) return old;
          return { ...old, messages: updateMsg(old.messages) };
        });
      }
    } catch (error) {
      console.error("[ChatPage] Error submitting feedback:", error);
      toast.error("Failed to submit feedback");
    }
  };

  useEffect(() => {
    const sessionKey = `has_sent_auto_message_${id}`;
    const alreadySentInSession = !!id && sessionStorage.getItem(sessionKey) === 'true';

    // Check if there is a pending auto-send message from signup/login
    const pendingAutoSendText = sessionStorage.getItem("pending_auto_send_message");
    const autoSendTextToUse = state.autoSendText || pendingAutoSendText;

    // DIAGNOSTIC LOGS - useful for debugging auto-send issues
    console.log("[ChatPage] Auto-send check:", {
      id,
      autoSendText: autoSendTextToUse,
      hasAutoSent: hasAutoSentRef.current,
      alreadySentInSession,
      isGuest,
      hasBootstrapData,
      isSending
    });

    if (alreadySentInSession) {
      hasAutoSentRef.current = true;
      if (pendingAutoSendText) {
        sessionStorage.removeItem("pending_auto_send_message");
      }
      return;
    }

    if (!autoSendTextToUse || hasAutoSentRef.current) return;

    // As long as we have an ID and we're not currently sending, we should trigger the auto-send
    // This is more resilient than waiting for bootstrap data or cache synchronization
    /*
    if (id && !isSending) {
      console.log("[ChatPage] Conditions met, triggering auto-send");
      hasAutoSentRef.current = true;
      sessionStorage.setItem(sessionKey, 'true');
      if (pendingAutoSendText) {
        sessionStorage.removeItem("pending_auto_send_message");
      }
      sendText(autoSendTextToUse);
    }
    */
  }, [id, state.autoSendText, hasBootstrapData, isGuest, queryClient, isSending]);

  // Hide disclaimer after 2 user messages are sent
  useEffect(() => {
    if (displayMessages.length > 0) {
      // Count user messages
      const userMessageCount = displayMessages.filter(msg => msg.role === "user").length;
      // Hide disclaimer after 2 user messages
      if (userMessageCount >= 2 && showDisclaimer) {
        setShowDisclaimer(false);
      }
    }
  }, [displayMessages, showDisclaimer]);

  // Reset/Load suggestionUsed when a new assistant message arrives or displays
  useEffect(() => {
    const lastAssistantMessage = [...displayMessages]
      .reverse()
      .find(m => m.role === "assistant" && !m.isError);

    if (lastAssistantMessage && id) {
      const key = `suggestion_used_${id}_${lastAssistantMessage.id}`;
      const isUsed = localStorage.getItem(key) === "true";
      setSuggestionUsed(isUsed);
    } else {
      setSuggestionUsed(false);
    }
  }, [id, displayMessages.filter(m => m.role === "assistant").length]);

  // Show loading indicator while fetching thread data
  // Use isFetching (not just isLoading) so we cover the full network request duration.
  // After signup via window.location.href, isLoading can briefly be false before the
  // query transitions to pending — isFetching stays true the whole time.
  if ((isLoading || isFetching) && !hasBootstrapData && displayMessages.length === 0) {
    return (
      <div className="flex flex-col h-full relative bg-white">
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <div className="flex items-center justify-center gap-2 mb-4">
              <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "0ms" }}></div>
              <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "150ms" }}></div>
              <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "300ms" }}></div>
            </div>
            <p className="text-gray-500 dark:text-gray-400">Loading your chat...</p>
          </div>
        </div>
      </div>
    );
  }

  // Show error state for authenticated users if thread not found.
  // Guard against isFetching too — avoids a false "Thread not found" while the
  // request is still in flight (e.g. immediately after signup redirect).
  if (!isGuest && !thread && !isLoading && !isFetching && !hasBootstrapData) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <p className="text-gray-500 mb-4">Thread not found</p>
          <button
            onClick={() => navigate("/user/threads")}
            className="text-blue-600 hover:underline"
          >
            Back to threads
          </button>
        </div>
      </div>
    );
  }

  const chatContent = (
    <div className="flex flex-col h-full relative bg-white">
      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto">
        <div className="max-w-4xl mx-auto px-4 pt-6 pb-24 space-y-6">
          {(displayMessages.length === 0 && (isLoading || isSending || (state.autoSendText && !hasAutoSentRef.current))) ? (
            <div className="text-center py-12">
              {/* Show different spinner for different states */}
              <div className="flex items-center justify-center gap-2 mb-4">
                <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "0ms" }}></div>
                <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "150ms" }}></div>
                <div className="w-2 h-2 bg-gray-400 dark:bg-gray-500 rounded-full animate-bounce" style={{ animationDelay: "300ms" }}></div>
              </div>
              <p className="text-gray-500 dark:text-gray-400">
                {(state.autoSendText && !hasAutoSentRef.current) || isSending ? "Setting up your chat..." : "Loading messages..."}
              </p>
            </div>
          ) : displayMessages.length === 0 ? (
            <div className="text-center text-gray-500 dark:text-gray-400 py-12">
              <p>Start a conversation by sending a message below.</p>
            </div>
          ) : (
            <>
              {displayMessages.filter((msg, index, array) => {
                const isAssistantEmpty = (m: Message, mIndex: number) => {
                  if (m.role !== "assistant") return false;
                  if (m.isError) return false;
                  const isLast = mIndex === array.length - 1;
                  const hasContent = !!m.content;
                  const hasReminders = m.reminders && m.reminders.length > 0;
                  const hasRequiresSignup = !!m.requiresSignup;
                  // A retry placeholder has no content and only renders the "Try again" button when it is the last message
                  const hasRetry = !!m.retry && isLast;
                  const hasReplies = m.replies && m.replies.length > 0;
                  return !hasContent && !hasReminders && !hasRequiresSignup && !hasRetry && !hasReplies;
                };

                if (isAssistantEmpty(msg, index)) return false;
                
                if (msg.role === "user") {
                  const nextMsg = array[index + 1];
                  if (nextMsg && isAssistantEmpty(nextMsg, index + 1)) {
                    return false;
                  }
                }
                
                return true;
              }).map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-2xl px-4 py-3 ${msg.role === "user"
                      ? "text-gray-800 dark:text-gray-200 bg-blue-100 dark:bg-blue-900/30"
                      : msg.isError
                        ? "bg-red-50 dark:bg-red-900/30 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-800"
                        : "text-gray-600 dark:text-gray-300"
                      }`}
                  >
                    {!msg.retry && <MessageFormatter content={msg.content} />}
                    
                    {/* Render Inline Reminders if available */}
                    {msg.reminders && msg.reminders.length > 0 && (
                      <ReminderCard 
                        reminders={msg.reminders} 
                        onClick={!isGuest ? () => {
                          setExpandedReminders(prev => ({
                            ...prev,
                            [msg.id]: !prev[msg.id]
                          }));
                        } : undefined}
                      />
                    )}

                    {/* Render V3 inline scheduled check-in card (only after backend persistence succeeds) */}
                    {msg.scheduledCheckin && (msg.scheduledCheckin.due_at_utc || msg.scheduledCheckin.when || msg.scheduledCheckin.display_text) && (
                      <div className="mt-3 inline-flex items-center gap-3.5 rounded-[24px] bg-[#F7F7F8] dark:bg-gray-800/80 border border-gray-200/80 dark:border-gray-700/80 pl-2.5 pr-6 py-2.5 max-w-full">
                        <div className="w-10 h-10 rounded-xl bg-white dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-700 flex items-center justify-center flex-shrink-0">
                          <BellRing className="w-5 h-5 text-gray-500 dark:text-gray-400" strokeWidth={1.75} />
                        </div>
                        <div className="flex flex-col min-w-0">
                          <span className="text-[15px] font-medium text-gray-900 dark:text-gray-100 leading-tight">
                            Check-in scheduled
                          </span>
                          <span className="text-[13.5px] text-gray-500 dark:text-gray-400 mt-0.5 leading-tight">
                            {formatScheduledCheckinSubtitle(msg.scheduledCheckin)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Render AppDownloadCard if triggered by this message */}
                    {msg.showAppCard && <AppDownloadCard />}

                    {msg.role === "assistant" && isGuest && msg.requiresSignup && (() => {
                      const isLastMessage = displayMessages[displayMessages.length - 1]?.id === msg.id;
                      if (!isLastMessage) return null;

                      return (
                        <div className="mt-6 mb-2 flex flex-col items-start gap-4 w-full">
                          <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed font-medium">
                            You're not signed in, so we can't send the reminder to you when it's time. Sign in or create an account to receive it.
                          </p>

                          <div className="bg-gray-50/50 dark:bg-gray-800/40 rounded-2xl border border-gray-150 dark:border-gray-805 p-5 w-full max-w-md flex flex-col gap-4 shadow-sm">
                            <div>
                              <h3 className="text-[16px] font-bold text-gray-800 dark:text-gray-100">
                                Continue anytime
                              </h3>
                              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                                Sign in or sign up to save your progress and pick up where you left off.
                              </p>
                            </div>

                            <button
                              onClick={handleGoogleSignup}
                              disabled={socialSignup.isPending}
                              className="w-full flex items-center justify-center gap-3 py-3 px-6 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-805 hover:bg-gray-50 dark:hover:bg-gray-700 transition shadow-sm disabled:opacity-50 text-sm font-semibold text-gray-700 dark:text-gray-200"
                            >
                              <svg className="h-5 w-5 flex-shrink-0" viewBox="0 0 24 24">
                               <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                               <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                               <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                               <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                              </svg>
                              Continue with Google
                            </button>

                            <button
                              onClick={handleAppleSignup}
                              disabled={socialSignup.isPending}
                              className="w-full flex items-center justify-center gap-3 py-3 px-6 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-855 hover:bg-gray-50 dark:hover:bg-gray-700 transition shadow-sm disabled:opacity-50 text-sm font-semibold text-gray-700 dark:text-gray-200"
                            >
                              <svg className="h-5 w-5 flex-shrink-0 dark:fill-white" viewBox="0 0 24 24" fill="#000000">
                               <path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.48-3.24 0-1.44.62-2.2.44-3.06-.4C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
                              </svg>
                              Continue with Apple
                            </button>

                            <button
                              onClick={() => {
                                setIsAuthGate(true);
                                setShowSignupPopup(true);
                              }}
                              className="w-full flex items-center justify-center gap-3 py-3 px-6 rounded-xl bg-[#FCD34D] hover:bg-[#FBBF24] text-gray-900 transition shadow-sm disabled:opacity-50 text-sm font-semibold"
                            >
                              <svg className="h-5 w-5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                              </svg>
                              Continue with Email
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {msg.role === "assistant" && !msg.isError && !msg.retry && !msg.id.startsWith("temp-") && (
                      <div className="mt-2 flex flex-col gap-2">
                        {(() => {
                          const isLastAssistantMessage = [...displayMessages]
                            .reverse()
                            .find(m => m.role === "assistant" && !m.isError)?.id === msg.id;

                          if (!isLastAssistantMessage) return null;

                          const hasLiked = msg.feedback?.some(f => f.stars === 5);
                          const hasDisliked = msg.feedback?.some(f => f.stars === 2);

                          return (
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => handleFeedback(msg.id, 5)}
                                className={`p-1.5 rounded-lg transition ${hasLiked
                                  ? "text-blue-600 bg-blue-50 dark:bg-blue-900/40"
                                  : "text-gray-400 hover:text-blue-600 hover:bg-gray-100 dark:hover:bg-gray-800"
                                  }`}
                                title="Like"
                                disabled={hasLiked || hasDisliked}
                              >
                                <ThumbsUp className={`h-4 w-4 ${hasLiked ? "fill-current" : ""}`} />
                              </button>
                              <button
                                onClick={() => handleFeedback(msg.id, 2)}
                                className={`p-1.5 rounded-lg transition ${hasDisliked
                                  ? "text-red-600 bg-red-50 dark:bg-red-900/40"
                                  : "text-gray-400 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-gray-800"
                                  }`}
                                title="Dislike"
                                disabled={hasLiked || hasDisliked}
                              >
                                <ThumbsDown className={`h-4 w-4 ${hasDisliked ? "fill-current" : ""}`} />
                              </button>
                            </div>
                          );
                        })()}

                        {msg.reminders && msg.reminders.length > 0 && expandedReminders[msg.id] && (
                          <div className="mt-4 flex flex-col gap-3">
                            <div>
                              <div className="text-[15px] font-medium text-gray-900 dark:text-gray-100 mb-0.5">
                                Your reminder is active 🎉
                              </div>
                              <div className="text-[15px] text-gray-700 dark:text-gray-300">
                                Your <span className="font-semibold">{msg.reminders[msg.reminders.length - 1].actionDescription || "Task"}</span> reminder is now active. You'll receive a notification {msg.reminders[msg.reminders.length - 1].remindAt || msg.reminders[msg.reminders.length - 1].remind_at ? `at ${new Date(msg.reminders[msg.reminders.length - 1].remindAt || msg.reminders[msg.reminders.length - 1].remind_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}.
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {msg.isError && msg.originalUserMessage && (
                      <button
                        onClick={() => {
                          if (!msg.originalUserMessage) return;
                          // Remove error message and retry
                          if (isGuest) {
                            setGuestMessages((prev) => prev.filter((m) => m.id !== msg.id));
                          } else {
                            queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
                              if (!old) return old;
                              return { ...old, messages: old.messages.filter((m) => m.id !== msg.id) };
                            });
                          }
                          // Retry sending the message
                          logAnalyticsEvent("thread_refreshed", { thread_id: id });
                          sendText(msg.originalUserMessage);
                        }}
                        disabled={isSending}
                        className="mt-3 flex items-center gap-2 px-4 py-2 bg-red-100 dark:bg-red-900/30 hover:bg-red-200 dark:hover:bg-red-900/50 text-red-800 dark:text-red-300 rounded-lg text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed border border-red-300 dark:border-red-800"
                      >
                        <RefreshCw className="h-4 w-4" />
                        Try again
                      </button>
                    )}

                    {!msg.isError && msg.retry && msg.originalUserMessage && displayMessages[displayMessages.length - 1]?.id === msg.id && (
                      <button
                        onClick={() => {
                          if (!msg.originalUserMessage) return;
                          // Remove the assistant retry-bubble AND the preceding user message
                          const removeRetryMessages = (messages: Message[]) => {
                            const assistantIdx = messages.findIndex((m) => m.id === msg.id);
                            const filtered = messages.filter((m, i) => {
                              if (m.id === msg.id) return false; // remove assistant retry bubble
                              // remove the user message immediately before this assistant message
                              if (i === assistantIdx - 1 && m.role === "user") return false;
                              return true;
                            });
                            return filtered;
                          };
                          if (isGuest) {
                            setGuestMessages((prev) => removeRetryMessages(prev));
                          }
                          queryClient.setQueryData(["thread", id], (old: Thread | undefined) => {
                            if (!old) return old;
                            return { ...old, messages: removeRetryMessages(old.messages) };
                          });
                          logAnalyticsEvent("thread_refreshed", { thread_id: id });
                          sendText(msg.originalUserMessage);
                        }}
                        disabled={isSending}
                        className="mt-3 flex items-center gap-2 px-4 py-2 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed border border-gray-300 dark:border-gray-600"
                      >
                        <RefreshCw className="h-4 w-4" />
                        Try again
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {/* Loading indicator while waiting for response */}
              {isSending && (
                <div className="flex justify-start">
                  <div className="px-4 py-3 flex items-center gap-2.5">
                    <div className="flex items-center gap-1">
                      <div className="w-1.5 h-1.5 bg-gray-500 dark:bg-gray-400 rounded-full animate-dot-wave" style={{ animationDelay: "0ms" }}></div>
                      <div className="w-1.5 h-1.5 bg-gray-500 dark:bg-gray-400 rounded-full animate-dot-wave" style={{ animationDelay: "160ms" }}></div>
                      <div className="w-1.5 h-1.5 bg-gray-500 dark:bg-gray-400 rounded-full animate-dot-wave" style={{ animationDelay: "320ms" }}></div>
                    </div>
                    <span
                      key={liveStatus || "Thinking"}
                      className="text-sm text-gray-400 dark:text-gray-500 animate-status-fade"
                    >
                      {liveStatus || "Thinking"}
                    </span>
                  </div>
                </div>
              )}
            </>
          )}

          
          <div ref={messagesEndRef} className="h-0" />
        </div>
      </div>

      <div className="pb-10 sm:pb-4 flex-shrink-0">
        <div className="max-w-4xl mx-auto px-4 w-full">

          {/* Terms and Privacy Disclaimer - Above input field */}
          {!isGuest && showDisclaimer && (
            <div className="relative bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 px-4 py-3 pr-8 flex items-center">
              <button
                onClick={() => setShowDisclaimer(false)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
                aria-label="Close disclaimer"
              >
                <X className="h-4 w-4" />
              </button>
              <p className="text-xs text-gray-600 dark:text-gray-400 leading-relaxed pr-6 text-center w-full">
                By messaging MetaMindful, you confirm you are 16+ and agree to our{" "}
                <Link
                  to="/terms"
                  target="_blank"
                  className="font-semibold underline hover:text-gray-700 dark:hover:text-gray-300"
                >
                  terms
                </Link>{" "}
                and have read our{" "}
                <Link
                  to="/privacy-policy"
                  target="_blank"
                  className="font-semibold underline hover:text-gray-700 dark:hover:text-gray-300"
                >
                  privacy policy
                </Link>
              </p>
            </div>
          )}

          {(() => {
            const isGlobalLimitReached = !!limitState && limitState.remaining <= 0;

            if (isGlobalLimitReached && !isSending) {
              if (limitState.isWaitingForReset || limitState.isHardLocked) {
                return (
                  <MessageLimitCountdownCard
                    limitState={limitState}
                    onExpired={() => refreshMessageLimit()}
                    onExpandGate3={() => setShowGate3Modal(true)}
                  />
                );
              }

              if (isGuest && limitState.nextExpansion === "gate_1") {
                return (
                  <GuestGate1Card
                    additionalMessages={limitConfig?.gate1AdditionalMessages ?? 10}
                    onSignupClick={() => {
                      sessionStorage.setItem("pending_gate_1_claim", "true");
                      setIsAuthGate(true);
                      setShowSignupPopup(true);
                    }}
                    onLoginClick={() => {
                      sessionStorage.setItem("pending_gate_1_claim", "true");
                      setIsAuthGate(true);
                      setShowLoginPopup(true);
                    }}
                  />
                );
              }

              return (
                <div className="rounded-2xl border border-[#fde68a] dark:border-yellow-800 bg-[#fefce8] dark:bg-yellow-900/20 px-6 py-5 text-center shadow-sm">
                  <p className="text-[17px] font-semibold text-gray-900 dark:text-yellow-100">
                    Message Limit Reached
                  </p>
                  <p className="mt-1 text-[13.5px] text-gray-600 dark:text-yellow-200/80">
                    You’ve reached your current message limit.
                  </p>
                  {limitState.nextExpansion !== "none" && (
                    <button
                      type="button"
                      onClick={() => {
                        if (limitState.nextExpansion === "gate_1") {
                          setShowGate1Modal(true);
                        } else {
                          setShowGate3Modal(true);
                        }
                      }}
                      className="mt-4 inline-block rounded-full bg-[#FCD34D] hover:bg-[#FBBF24] px-6 py-2.5 text-[14px] font-semibold text-gray-900 transition cursor-pointer"
                    >
                      Get more messages
                    </button>
                  )}
                </div>
              );
            }

            return (
              <div className="relative">
{/* Suggested replies from the last assistant message */}
          {(() => {
            // Find the last assistant message
            const lastAssistantMessage = [...displayMessages]
              .reverse()
              .find(m => m.role === "assistant" && !m.isError);

            let replies: string[] = [];
            if (lastAssistantMessage) {
              if (lastAssistantMessage.replies && lastAssistantMessage.replies.length > 0) {
                replies = lastAssistantMessage.replies;
              } else if (id) {
                const stored = localStorage.getItem(`suggested_replies_${id}_${lastAssistantMessage.id}`);
                if (stored) {
                  try {
                    replies = JSON.parse(stored);
                  } catch (e) {
                    console.error("Failed to parse suggested replies from localStorage", e);
                  }
                }
              }
            }

            // Only show suggestions if the last message is from the assistant and hasn't been used yet
            const isLastMessageAssistant = displayMessages.length > 0 && displayMessages[displayMessages.length - 1].role === "assistant";

            const isLimitReached = !!limitState && limitState.remaining <= 0;

            const showSuggestions = replies.length > 0 && !suggestionUsed && isLastMessageAssistant && !isLimitReached;
            const lastMessage = displayMessages[displayMessages.length - 1];
            const requiresSignup = isGuest && lastMessage?.role === "assistant" && lastMessage?.requiresSignup;
            const showThreadCardTrigger = !requiresSignup && threadCardDetails && threadCardDetails.length > 0;

            if (!showSuggestions && !showThreadCardTrigger) return null;

            return (
              <div className="flex flex-col items-start gap-3 mt-2 w-full min-w-0 max-w-full">
                <div className="flex items-center gap-2 pb-6 mb-4 w-full min-w-0 overflow-x-auto overflow-y-hidden hide-scrollbar" style={{ WebkitOverflowScrolling: 'touch' }}>
                  {showThreadCardTrigger && (
                    <div className="flex-shrink-0">
                      <InlineThreadCard
                        details={threadCardDetails}
                        isOpen={showThreadCard}
                        onToggle={() => setShowThreadCard(!showThreadCard)}
                      />
                    </div>
                  )}
                  {showSuggestions && (
                    <>
                      {showThreadCardTrigger && (
                        <div className="w-[2px] h-10 bg-gradient-to-b from-transparent via-gray-200 dark:via-gray-600 to-transparent mx-2 flex-shrink-0 rounded-full"></div>
                      )}
                    {replies.map((reply, idx) => {
                      const isReflection = reply.toLowerCase().includes("reflection");
                      if (isReflection) {
                        return (
                          <button
                            key={idx}
                            onClick={async () => {
                              if (isSending) return;
                              // Toggle thread card floating panel instead of sending text
                              setShowThreadCard(!showThreadCard);
                              logAnalyticsEvent("view_reflection_clicked", {
                                thread_id: id
                              });
                            }}
                            disabled={isSending}
                            className="relative z-20 px-4 py-3 bg-[#FCD34D] active:bg-[#FBBF24] sm:hover:bg-[#FBBF24] text-gray-900 rounded-xl transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 font-semibold text-xs sm:text-sm flex-shrink-0"
                            title="View Reflection"
                          >
                            <ListTodo className="h-4 w-4" />
                            <span className="hidden sm:inline">{reply}</span>
                          </button>
                        );
                      }

                      return (
                        <button
                          key={idx}
                          onClick={async () => {
                            if (isSending) return;
                            
                            logAnalyticsEvent("suggestion_selected", {
                              thread_id: id,
                              suggestion: reply
                            });

                            // Place text in input instead of auto-sending
                            setMessage(reply);

                            // Mark as used in localStorage
                            const lastAssistant = [...displayMessages]
                              .reverse()
                              .find(m => m.role === "assistant" && !m.isError);
                            if (lastAssistant && id) {
                              localStorage.setItem(`suggestion_used_${id}_${lastAssistant.id}`, "true");
                            }
                            setSuggestionUsed(true);

                            // Focus input
                            setTimeout(() => {
                              if (window.innerWidth > 768) {
                                messageInputRef.current?.focus();
                              }
                            }, 0);

                            try {
                              await api.post("/threads/suggestion-click", {
                                suggestion: reply,
                                threadId: id,
                              });
                            } catch (error) {
                              console.error("[ChatPage] Error logging suggestion click:", error);
                            }
                          }}
                          disabled={isSending}
                          className="relative z-20 w-max max-w-[80vw] px-4 py-3 bg-[#e8f1fc] dark:bg-blue-900/30 text-[#475b75] dark:text-gray-300 rounded-[12px] active:bg-[#d8e7fa] dark:active:bg-blue-900/50 sm:hover:bg-[#d8e7fa] sm:dark:hover:bg-blue-900/50 text-[13px] leading-[1.4] font-medium transition disabled:opacity-50 disabled:cursor-not-allowed text-center whitespace-nowrap flex-shrink-0"
                        >
                          {reply}
                        </button>
                      );
                    })}
                    </>
                  )}
                </div>
              </div>
            );
          })()}

                <NearLimitBanner
                  show={Boolean(limitState?.isNearLimit && limitState.nextExpansion !== "none")}
                  onNeedMore={() => {
                    if (limitState?.nextExpansion === "gate_1") {
                      if (isGuest) {
                        sessionStorage.setItem("pending_gate_1_claim", "true");
                        setShowSignupPopup(true);
                      } else {
                        setShowGate1Modal(true);
                      }
                    } else if (limitState?.nextExpansion === "gate_3") {
                      setShowGate3Modal(true);
                    }
                  }}
                >
                <div className="relative z-10 bg-gray-100 rounded-[26px] border border-gray-200/50 flex items-end gap-2 p-1.5 pl-4 pr-1.5 shadow-sm">
                  <textarea
                    ref={messageInputRef}
                    className="flex-1 min-w-0 px-2 sm:px-3 py-2 m-0 text-gray-800 placeholder-gray-500 !outline-none !ring-0 focus:outline-none focus:ring-0 focus:border-transparent border-0 bg-transparent resize-none overflow-y-auto max-h-[120px] leading-normal"
                    placeholder="Write something"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    disabled={isSending}
                    rows={1}
                  />
                  <div className="flex items-center gap-1 flex-shrink-0 pb-0.5">
                    {limitState && (
                      <MessageLimitRing
                        usedCount={limitState.usedCount}
                        allowance={limitState.allowance}
                      />
                    )}
                    <VoiceMicOrWaveform
                      isRecording={voiceInput.isRecording}
                      audioLevels={voiceInput.audioLevels}
                      onStart={voiceInput.startRecording}
                      disabled={isSending}
                    />
                    <SendOrStopButton
                      isRecording={voiceInput.isRecording}
                      onStop={voiceInput.stopRecording}
                      onSend={handleSend}
                      canSend={Boolean(message.trim()) && !isSending}
                    />
                  </div>
                </div>
                </NearLimitBanner>
                <div className="text-center mt-3 mb-1">
                  <p className="text-[12px] text-gray-400 font-medium">Your data stays 100% private</p>
                </div>
              </div>
            );
          })()}

          {/* Guest user login/signup prompt - removed per request */}
        </div>
      </div>

      {/* Guest Auth Prompt Popup */}
      {false && showGuestAuthPrompt && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-800 rounded-xl p-8 max-w-md w-full mx-4 shadow-xl relative">
            <button
              onClick={() => {
                setShowGuestAuthPrompt(false);
                localStorage.removeItem(`guest_auth_prompt_${id}`);
                if (localStorage.getItem(`exercise_completed_for_${id}`) === 'true') {
                  const currentChatCount = thread?.chatCount ?? displayMessages.filter(m => m.role === 'user').length;
                  localStorage.setItem(`guest_auth_prompt_dismissed_at_${id}`, currentChatCount.toString());
                }
              }}
              className="absolute right-4 top-4 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
              aria-label="Close popup"
            >
              <X className="h-5 w-5" />
            </button>
            <h2 className="text-xl font-medium text-gray-800 dark:text-gray-200 mb-4 text-center mt-2">
              Sign up or Login for free
            </h2>
            <p className="text-gray-600 dark:text-gray-400 mb-8 text-center text-[15px] leading-relaxed">
              Guest chats don't stay forever. Log in or sign up to continue this thread and create more.
            </p>
            <button
              onClick={() => {
                setShowGuestAuthPrompt(false);
                setIsAuthGate(true);
                setShowSignupPopup(true);
              }}
              className="w-full rounded-full bg-[#facc15] px-5 py-3 text-[15px] font-medium text-gray-900 transition hover:bg-[#eab308]"
            >
              Sign up or Login
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {chatContent}
      <LoginPopup
        isOpen={showLoginPopup}
        onClose={() => {
          setShowLoginPopup(false);
          setShowSignupPopup(false);
          setIsAuthGate(false);
        }}
        currentThreadId={id}
        autoSend={isAuthGate}
        onSwitchToSignup={() => {
          setShowLoginPopup(false);
          setShowSignupPopup(true);
        }}
      />
      <SignupPopup
        isOpen={showSignupPopup}
        onClose={() => {
          setShowLoginPopup(false);
          setShowSignupPopup(false);
          setIsAuthGate(false);
        }}
        currentThreadId={id}
        autoSend={isAuthGate}
        guestGateAdditionalMessages={
          isGuest && limitState?.nextExpansion === "gate_1"
            ? (limitConfig?.gate1AdditionalMessages ?? 10)
            : undefined
        }
        onSwitchToLogin={() => {
          setShowSignupPopup(false);
          setShowLoginPopup(true);
        }}
      />
      <SignedInGate1Modal
        isOpen={showGate1Modal}
        additionalMessages={limitConfig?.gate1AdditionalMessages ?? 10}
        isSubmitting={isPerformingLimitAction}
        onClose={() => setShowGate1Modal(false)}
        onSelect={async () => {
          try {
            await performLimitAction({ action: "gate_1" });
            setShowGate1Modal(false);
            toast.success(
              `Added ${limitConfig?.gate1AdditionalMessages ?? 10} more messages!`
            );
          } catch (err) {
            toast.error(extractErrorMessage(err, "Please try again later"));
          }
        }}
      />
      {limitConfig && (
        <Gate3OptionsModal
          isOpen={showGate3Modal}
          config={limitConfig}
          isSubmitting={isPerformingLimitAction}
          onContinue={async (amount) => {
            try {
              await performLimitAction({ action: "gate_3", amount });
              setShowGate3Modal(false);
              toast.success(`Added ${amount} more messages!`);
            } catch (err) {
              toast.error(extractErrorMessage(err, "Please try again later"));
            }
          }}
          onNotNow={async () => {
            if (limitState && limitState.remaining <= 0) {
              try {
                await performLimitAction({ action: "wait" });
              } catch (err) {
                toast.error(extractErrorMessage(err, "Please try again later"));
              }
            }
            setShowGate3Modal(false);
          }}
        />
      )}
    </>
  );
}